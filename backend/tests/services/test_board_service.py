from __future__ import annotations

from datetime import datetime, timedelta, date

import pytest

from app.tms_core.domain.board import week_start
from app.tms_core.domain.budget import calculate_daily_budget
from app.tms_core.services.board import BoardService
from app.tms_core.services.colony import ColonyService
from app.tms_core.services.core import UserInputError

from tests.services.test_rankings import _build_service, _create_task


def _board(tmp_path):
    service, repository, ids = _build_service(tmp_path)
    return BoardService(repository=repository, tms=service), ColonyService(repository=repository, tms=service), service, repository, ids


def test_work_returns_every_task_with_progress_and_completion_dates(tmp_path) -> None:
    board, _, _, repository, ids = _board(tmp_path)
    today = date.today()
    parent = _create_task(
        repository, project_id=ids["project"], parent_task_id=None, name="エリア", assignee_user_id=ids["worker"],
        creator_user_id=ids["top"], start_date=today - timedelta(days=20), end_date=today + timedelta(days=20),
        assigned_manhour=0, actual_manhour=0, completed_at=None,
    )
    done_at = datetime.combine(today - timedelta(days=3), datetime.min.time())
    _create_task(
        repository, project_id=ids["project"], parent_task_id=parent, name="済み", assignee_user_id=ids["worker"],
        creator_user_id=ids["top"], start_date=today - timedelta(days=20), end_date=today - timedelta(days=2),
        assigned_manhour=600, actual_manhour=300, completed_at=done_at,
    )
    data = board.work(ids["other"])
    rows = {row[0]: dict(zip(data["Fields"], row)) for row in data["Tasks"]}
    assert len(rows) == 2
    child = next(r for r in rows.values() if r["Name"] == "済み")
    assert child["ParentId"] == parent
    assert child["CompletedOn"] == (today - timedelta(days=3)).isoformat()
    assert child["Progress"] == 100.0
    assert rows[parent]["Est"] == 600
    assert data["Users"][ids["worker"]]

    with pytest.raises(UserInputError):
        board.work("nobody")


def test_people_counts_capacity_worked_planned_and_output_by_week(tmp_path) -> None:
    board, _, _, repository, ids = _board(tmp_path)
    today = date.today()
    last_week = week_start(today) - timedelta(days=7)
    done_at = datetime.combine(last_week + timedelta(days=2), datetime.min.time())
    _create_task(
        repository, project_id=ids["project"], parent_task_id=None, name="済み", assignee_user_id=ids["worker"],
        creator_user_id=ids["top"], start_date=last_week - timedelta(days=14), end_date=last_week + timedelta(days=4),
        assigned_manhour=600, actual_manhour=300, completed_at=done_at,
    )
    _create_task(
        repository, project_id=ids["project"], parent_task_id=None, name="途中", assignee_user_id=ids["worker"],
        creator_user_id=ids["top"], start_date=today - timedelta(days=10), end_date=today + timedelta(days=10),
        assigned_manhour=480, actual_manhour=120, completed_at=None,
    )
    data = board.people(ids["top"])
    assert data["ViewerRole"] == "president"
    now = data["Now"]
    people = {p["Id"]: p for p in data["People"]}
    assert set(people) == {ids["top"], ids["worker"], ids["mentor"], ids["other"]}
    worker = people[ids["worker"]]

    # 記録の無い実績は着手日〜完了日（未完了は今日）に均すので、合計は実績と同じ
    assert abs(sum(v for v in worker["Worked"] if v is not None) - 420) <= 3
    assert all(v is None for v in worker["Worked"][now + 1 :])
    # 割り当て済みの予定は残り（480 - 120）を今日〜期日に均す
    assert abs(sum(v for v in worker["Planned"] if v is not None) - 360) <= 3
    assert all(v is None for v in worker["Planned"][:now])
    # 成果量は完了した週に数える
    assert worker["Output"][now - 1] == 600
    assert worker["Speed"]["week"] == 200.0

    # 稼働枠: 1日の枠（定時 480 分から自由時間と教育を引いた分）× 平日
    daily = calculate_daily_budget(work_minutes=480, free_time_rate=0.2, education_rate_monthly=0.1).WorkBudgetMinutes
    assert worker["Cap"][now - 1] == daily * 5


def test_people_are_limited_to_the_viewers_rooms(tmp_path) -> None:
    board, colony, _, repository, ids = _board(tmp_path)
    room = colony.dig_room(ids["top"], parent_team_id=None, name="営業課", emblem=None)
    colony.join(ids["top"], room, ids["mentor"])
    colony.join(ids["top"], room, ids["worker"])
    colony.set_role(ids["top"], ids["mentor"], "manager")

    as_manager = board.people(ids["mentor"])
    assert {p["Id"] for p in as_manager["People"]} == {ids["mentor"], ids["worker"]}
    assert [t["Id"] for t in as_manager["Teams"]] == [room]
    assert as_manager["Teams"][0]["Members"] == sorted([ids["mentor"], ids["worker"]])

    as_member = board.people(ids["other"])
    assert [p["Id"] for p in as_member["People"]] == [ids["other"]]
    assert as_member["Teams"] == []
