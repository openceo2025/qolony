"""管理ボード（/board）のサービス。課長・部長が、仕事の進み具合と人の働き方を比べて見る画面のデータを作る。

仕事（タスク）は WBS と同じく誰でも見られるので、全件を軽い形で返し、集計は画面側で行う
（選んだものを比べるたびに往復しないため）。人の数字は見せる範囲を絞り、サーバーで週ごとに数える。
"""

from __future__ import annotations

from collections import defaultdict
from datetime import date, timedelta
from typing import Any

from app.tms_core.db.repository import TmsRepository
from app.tms_core.domain.board import add_by_week, spread_minutes, visible_scope, week_start
from app.tms_core.domain.budget import calculate_daily_budget
from app.tms_core.domain.colony import TeamNode, normalize_role
from app.tms_core.domain.metrics import calculate_speed_score
from app.tms_core.domain.rounding import seconds_to_rounded_minutes
from app.tms_core.services.core import (
    FULL_DAY_LEAVE_VALUES,
    HALF_DAY_LEAVE_VALUES,
    TERMINAL_TASK_STATUSES,
    TmsService,
    UserInputError,
    display_user_name,
)

# 過去13週 + 今週 + 先4週
PAST_WEEKS = 13
FUTURE_WEEKS = 4
WORK_FIELDS = [
    "Id", "ParentId", "Name", "AssigneeId", "Start", "End", "Assigned", "Est", "Actual", "ActualTotal",
    "Status", "Progress", "CompletedOn", "FirstWork", "Order",
]


class BoardService:
    def __init__(self, *, repository: TmsRepository, tms: TmsService):
        self.repository = repository
        self.tms = tms

    def _viewer(self, viewer_id: str):
        user = self.repository.get_user(viewer_id)
        if user is None:
            raise UserInputError("ユーザーが見つかりません")
        return user

    def _role(self, user) -> str:
        # Top Manager は既存画面の管理者でもあるので、巣と同じく社長として扱う。
        if getattr(user, "IsTopManager", False):
            return "president"
        return normalize_role(getattr(user, "ColonyRole", "member"))

    def _is_workday(self, day: date) -> bool:
        return day.weekday() < 5 and day not in self.tms.settings.calendar.holidays

    def _holidays(self) -> list[date]:
        return sorted(self.tms.settings.calendar.holidays)

    # ---- 仕事 ----

    def work(self, viewer_id: str) -> dict[str, Any]:
        """全タスクを軽い形で返す。同期対象外は WBS 以外の画面と同じく出さない。"""
        self._viewer(viewer_id)
        project = self.tms.get_project()
        tasks = self.repository.list_tasks(project.Id)
        excluded = self.tms._iquavis_sync_excluded_task_ids(tasks)
        aggregates = self.tms._build_task_aggregates(tasks)
        first_work: dict[str, date] = {}
        for row in self.repository.list_daily_task_actuals_by_project(project.Id):
            if row.TotalMinutes > 0 and (row.TaskId not in first_work or row.WorkDate < first_work[row.TaskId]):
                first_work[row.TaskId] = row.WorkDate
        rows = []
        for task in tasks:
            if task.Id in excluded:
                continue
            agg = aggregates.get(task.Id)
            completed = self.tms._ranking_completion_date(task)
            rows.append([
                task.Id,
                task.ParentTaskId,
                (task.Name or "").replace("_x000D_", " ").replace("\n", " "),
                task.AssigneeUserId,
                task.StartDate.isoformat(),
                task.EndDate.isoformat(),
                int(task.AssignedManHour or 0),
                int(agg.AssignedTotal) if agg else int(task.AssignedManHour or 0),
                int(task.ActualManHour or 0),
                int(agg.ActualTotal) if agg else int(task.ActualManHour or 0),
                task.Status,
                round(float(agg.ProgressRate), 1) if agg else 0.0,
                completed.isoformat() if completed else None,
                first_work[task.Id].isoformat() if task.Id in first_work else None,
                getattr(task, "WbsSortOrder", None),
            ])
        users = {user.Id: display_user_name(user) for user in self.repository.list_users()}
        return {
            "Today": date.today().isoformat(),
            "Holidays": sorted(day.isoformat() for day in self.tms.settings.calendar.holidays),
            "Fields": WORK_FIELDS,
            "Tasks": rows,
            "Users": users,
        }

    # ---- 人 ----

    def _capacity_by_week(self, users: list, weeks: list[date]) -> dict[str, list[float]]:
        """1日の稼働枠（仕事に使える時間）を週ごとに足す。休み・半休・コミット率を反映する。"""
        first, last = weeks[0], weeks[-1] + timedelta(days=6)
        regular = int(self.tms.settings.app.regular_minutes_per_day)
        self.repository.ensure_member_profiles()
        rates = {profile.UserId: float(profile.DefaultCommitRate) for profile in self.repository.list_member_profiles()}
        configs = {(c.UserId, c.WorkDate): c for c in self.repository.list_member_day_configs(date_from=first, date_to=last)}
        edu_cache: dict[tuple[str, str], float] = {}
        result: dict[str, list[float]] = {}
        index = {week: i for i, week in enumerate(weeks)}
        for user in users:
            caps = [0.0] * len(weeks)
            day = first
            while day <= last:
                if self._is_workday(day):
                    rate = rates.get(user.Id, 1.0)
                    config = configs.get((user.Id, day))
                    leave = (getattr(config, "LeaveType", "") or "") if config else ""
                    if config is not None and (config.IsVacation or leave in FULL_DAY_LEAVE_VALUES):
                        rate = 0.0
                    else:
                        if config is not None and config.CommitRateOverride is not None:
                            rate = float(config.CommitRateOverride)
                        if leave in HALF_DAY_LEAVE_VALUES:
                            rate *= 0.5
                    if rate > 0:
                        ym = day.strftime("%Y-%m")
                        if (user.Id, ym) not in edu_cache:
                            edu_cache[(user.Id, ym)] = self.tms._monthly_education_rate(user.Id, ym)
                        budget = calculate_daily_budget(
                            work_minutes=regular,
                            free_time_rate=user.FreeTimeRate,
                            education_rate_monthly=edu_cache[(user.Id, ym)],
                            regular_minutes_per_day=regular,
                        )
                        caps[index[week_start(day)]] += budget.WorkBudgetMinutes * max(0.0, rate)
                day += timedelta(days=1)
            result[user.Id] = caps
        return result

    def people(self, viewer_id: str) -> dict[str, Any]:
        """人ごとの週の稼働枠・働いた時間・割り当て済みの予定・成果量と、期間ごとの業務スピード・教育時間。

        働いた時間はタイマーの日々の実績（DailyTaskActuals）をそのまま使い、記録の無い分（iQUAVIS の実績など）は
        着手日〜完了日（未完了は今日まで）の稼働日へ均す。割り当て済みの予定は、未完了の末端の仕事の
        残り（見積 − 実績）を今日〜期日へ均す。期日を過ぎた残りは今週にまとめる。
        """
        viewer = self._viewer(viewer_id)
        role = self._role(viewer)
        today = date.today()
        this_week = week_start(today)
        weeks = [this_week + timedelta(weeks=offset) for offset in range(-PAST_WEEKS, FUTURE_WEEKS + 1)]
        now_index = PAST_WEEKS
        index = {week: i for i, week in enumerate(weeks)}

        users = self.repository.list_users(active_only=True)
        teams = self.repository.list_colony_teams()
        members_by_team: dict[str, set[str]] = defaultdict(set)
        for member in self.repository.list_colony_team_members():
            members_by_team[member.TeamId].add(member.UserId)
        nodes = [TeamNode(Id=t.Id, ParentTeamId=t.ParentTeamId, LeaderUserId=t.LeaderUserId) for t in teams]
        visible_people, visible_teams = visible_scope(
            viewer_id=viewer.Id,
            role=role,
            teams=nodes,
            members_by_team=members_by_team,
            all_user_ids=[user.Id for user in users],
        )
        shown = [user for user in users if user.Id in visible_people]
        shown_ids = {user.Id for user in shown}

        project = self.tms.get_project()
        tasks = self.repository.list_tasks(project.Id)
        parent_ids = {task.ParentTaskId for task in tasks if task.ParentTaskId}

        worked: dict[str, dict[date, float]] = defaultdict(dict)
        recorded: dict[str, float] = defaultdict(float)
        for row in self.repository.list_daily_task_actuals_by_project(project.Id):
            recorded[row.TaskId] += float(row.TotalMinutes)
            if row.UserId in shown_ids and weeks[0] <= row.WorkDate < weeks[now_index] + timedelta(days=7):
                add_by_week(worked[row.UserId], {row.WorkDate: float(row.TotalMinutes)})
        planned: dict[str, dict[date, float]] = defaultdict(dict)
        holidays = self._holidays()
        past = (weeks[0], today)
        ahead = (this_week, weeks[-1] + timedelta(days=6))
        for task in tasks:
            if task.AssigneeUserId not in shown_ids:
                continue
            completed = self.tms._ranking_completion_date(task)
            # 記録の無い実績は、着手日〜完了日（未完了は今日まで）に均す
            rest = float(task.ActualManHour or 0) - recorded.get(task.Id, 0.0)
            end = min(completed or min(today, task.EndDate), today)
            if rest > 0.5 and task.Status != "Abort" and end >= weeks[0]:
                add_by_week(worked[task.AssigneeUserId], spread_minutes(rest, task.StartDate, end, holidays, past))
            # 割り当て済みの予定: 未完了の末端の仕事の残り
            if task.Id not in parent_ids and task.Status not in TERMINAL_TASK_STATUSES:
                remain = max(0.0, float(task.AssignedManHour or 0) - float(task.ActualManHour or 0))
                start = max(today, task.StartDate)
                end = max(task.EndDate, today)
                add_by_week(planned[task.AssigneeUserId], spread_minutes(remain, start, end, holidays, ahead))

        # 成果量・業務スピード・教育時間はランキングと同じ数え方（完了した仕事の見積、親子で二重に数えない）
        _, summaries = self.tms._build_ranking_task_summaries_for_bounds(
            period_start=weeks[0], period_end_exclusive=weeks[now_index]
        )
        periods = {
            "week": [now_index - 1],
            "month": list(range(now_index - 4, now_index)),
            "quarter": list(range(0, now_index)),
        }
        output = defaultdict(lambda: [0.0] * len(weeks))
        effort: dict[tuple[str, int], float] = defaultdict(float)
        teach: dict[tuple[str, int], float] = defaultdict(float)
        for summary in summaries:
            i = index.get(week_start(summary.CompletionDate))
            if i is None:
                continue
            output[summary.AssigneeUserId][i] += summary.AssignedMinutes
            effort[(summary.AssigneeUserId, i)] += summary.ActualMinutes
            for teacher_id, seconds in summary.TeachingSecondsByUser:
                teach[(teacher_id, i)] += seconds

        capacity = self._capacity_by_week(shown, weeks)
        team_of: dict[str, list[str]] = defaultdict(list)
        for team in teams:
            if team.Id in visible_teams:
                for user_id in members_by_team.get(team.Id, set()):
                    team_of[user_id].append(team.Id)

        people = []
        for user in shown:
            out = output[user.Id]
            worked_by_week = worked.get(user.Id, {})
            planned_by_week = planned.get(user.Id, {})
            speed = {}
            teaching = {}
            for key, idx in periods.items():
                o = sum(out[i] for i in idx)
                e = sum(effort[(user.Id, i)] for i in idx)
                speed[key] = round(calculate_speed_score(int(o), int(e)), 1)
                teaching[key] = seconds_to_rounded_minutes(sum(teach[(user.Id, i)] for i in idx))
            people.append({
                "Id": user.Id,
                "Name": display_user_name(user),
                "Role": self._role(user),
                "Teams": team_of.get(user.Id, []),
                "Cap": [round(v) for v in capacity[user.Id]],
                "Worked": [round(worked_by_week.get(w, 0.0)) if i <= now_index else None for i, w in enumerate(weeks)],
                "Planned": [round(planned_by_week.get(w, 0.0)) if i >= now_index else None for i, w in enumerate(weeks)],
                "Output": [round(v) for v in out],
                "Speed": speed,
                "Teach": teaching,
            })
        return {
            "Weeks": [week.isoformat() for week in weeks],
            "Now": now_index,
            "Periods": periods,
            "ViewerRole": role,
            "People": people,
            "Teams": [
                {"Id": team.Id, "Name": team.Name, "Members": sorted(members_by_team.get(team.Id, set()) & shown_ids)}
                for team in teams
                if team.Id in visible_teams
            ],
        }
