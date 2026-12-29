"""巣（組織）のサービス。役職・部屋（チーム）・所属・方針・貢献の集計をまとめる。

権限の判定は domain/colony.py の純粋関数で行い、DB への読み書きは repository に閉じる。
タスクそのものの作成・担当変更は既存の TmsService を通し、ここでは役職による許可だけを足す。
"""

from __future__ import annotations

import json
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date
from typing import Any

from app.tms_core.db.repository import TmsRepository
from app.tms_core.domain.colony import (
    EMBLEMS,
    LEADER_ROLES,
    ROLE_LABELS,
    SWEET_LABELS,
    ROLES,
    ColonyPermissionError,
    DeletionItem,
    Piece,
    Rect,
    TeamNode,
    can_assign,
    can_change_leader_or_remove,
    can_create_area,
    area_deletion_problem,
    can_delete_sweet,
    deletion_problem,
    can_dig_room,
    can_edit_team_members,
    can_manage_members,
    can_move_ant,
    can_move_sweet,
    home_of,
    TakeoverConfirmationNeeded,
    can_take_over,
    piece_movable,
    pieces_to_release,
    pieces_to_take_or_over,
    takeover_question,
    can_place_sweet,
    can_rename_team,
    can_set_role,
    can_write_policy,
    is_ancestor,
    layout_problem,
    led_subtree,
    max_sweet_size,
    normalize_role,
)
from app.tms_core.domain.achievements import (
    METRICS,
    PersonSums,
    Score,
    person_value,
    rank_of,
    score_of,
    team_value,
)
from app.tms_core.domain.metrics import calculate_speed_score
from app.tms_core.domain.ranking import RankEntry, apply_publication_rule
from app.tms_core.domain.rounding import seconds_to_rounded_minutes
from app.tms_core.services.core import TmsService, UserInputError, display_user_name

CONTRIBUTION_MONTHS = 6


@dataclass(frozen=True)
class MonthValue:
    Month: str
    OutputMinutes: int
    EffortMinutes: int
    WorkSpeed: float
    TeachingMinutes: int


@dataclass(frozen=True)
class UserContribution:
    UserId: str
    Visible: bool
    Months: list[MonthValue] = field(default_factory=list)


@dataclass(frozen=True)
class TeamContribution:
    TeamId: str
    MemberCount: int
    Months: list[MonthValue]
    PerPersonOutputMinutes: list[float]


@dataclass(frozen=True)
class SpotInput:
    """お菓子の置き場所（中心の点）。"""

    TaskId: str
    X: float
    Y: float


@dataclass(frozen=True)
class FrameInput:
    """エリアの枠（左上と大きさ）。"""

    TaskId: str
    X: float
    Y: float
    W: float
    H: float


@dataclass(frozen=True)
class Keep:
    """いま画面に見えている位置をそのまま残す分。

    行の無いエリアやお菓子は自動で並ぶので、1つ置いたり動かしたりすると、まわりが詰め直されて跳ねる。
    操作のたびに見えている位置ごと保存し、置いたもの以外は動かないようにする。
    """

    Areas: tuple[FrameInput, ...] = ()
    Sweets: tuple[SpotInput, ...] = ()


def _sweet_label(task) -> str:
    """お菓子の名前を「」でくくる。iQUAVIS 由来の改行の印は空白にする。"""
    return "「" + " ".join(str(task.Name or "").replace("_x000D_", " ").split()) + "」"


def _take_refusal(reason: str, label: str, member_name: str, pieces: list[Piece], name_of) -> str:
    """アリをお菓子へ落とせない理由。frontend/src/colony/crewRules.ts の takeRefusal と同じ文面。"""
    if reason == "finished":
        return f"{label}はもう食べ終わっています"
    if reason == "already":
        return f"{label}はもう{member_name}の担当です"
    # 着手・実績のあるかけらは確かめたうえで付け替える（2026-12-16）ので、ここで断るのはタイマーで計っているものだけ。
    if reason == "locked":
        piece = next((p for p in pieces if p.Status not in ("Completion", "Abort")), None)
        holder = name_of(piece.AssigneeUserId) if piece else "だれか"
        return f"{label}は{holder}がタイマーで計っています。計測中の仕事は付け替えません"
    if reason == "none":
        return f"{label}の残りのかけらはタイマーで計っている最中です。計測中の仕事は付け替えません"
    return f"{label}の残りのかけらは1人1つずつ担当しています。割ってかけらを増やしてください"


def _month_start(value: date) -> date:
    return date(value.year, value.month, 1)


def _shift_month(value: date, months: int) -> date:
    index = value.year * 12 + value.month - 1 + months
    return date(index // 12, index % 12 + 1, 1)


class ColonyService:
    def __init__(self, *, repository: TmsRepository, tms: TmsService):
        self.repository = repository
        self.tms = tms

    # ---- 読み取り ----

    def _nodes(self) -> list[TeamNode]:
        return [
            TeamNode(Id=team.Id, ParentTeamId=team.ParentTeamId, LeaderUserId=team.LeaderUserId)
            for team in self.repository.list_colony_teams()
        ]

    def _actor(self, actor_id: str):
        actor = self.repository.get_user(actor_id)
        if actor is None or not actor.IsActive:
            raise UserInputError("操作する人が見つかりません")
        return actor

    def _role(self, user) -> str:
        # Top Manager は既存画面の管理者でもあるので、巣でも必ず社長として扱う。
        if getattr(user, "IsTopManager", False):
            return "president"
        return normalize_role(getattr(user, "ColonyRole", "member"))

    def get_org(self, viewer_id: str) -> dict[str, Any]:
        viewer = self._actor(viewer_id)
        role = self._role(viewer)
        teams = self.repository.list_colony_teams()
        nodes = self._nodes()
        members = self.repository.list_colony_team_members()
        by_team: dict[str, list[str]] = defaultdict(list)
        for member in members:
            by_team[member.TeamId].append(member.UserId)
        users = self.repository.list_users()
        scope = led_subtree(viewer.Id, nodes) if role == "manager" else set()
        return {
            "ViewerRole": role,
            "Roles": {user.Id: self._role(user) for user in users},
            "RoleLabels": ROLE_LABELS,
            "SweetLabels": {str(size): label for size, label in SWEET_LABELS.items()},
            "Emblems": list(EMBLEMS),
            "Teams": [
                {
                    "Id": team.Id,
                    "Name": team.Name,
                    "ParentTeamId": team.ParentTeamId,
                    "LeaderUserId": team.LeaderUserId,
                    "Emblem": team.Emblem,
                    "DisplayOrder": team.DisplayOrder,
                    "MemberIds": by_team.get(team.Id, []),
                }
                for team in teams
            ],
            "Policies": [
                {
                    "Id": policy.Id,
                    "Kind": policy.Kind,
                    "Text": policy.Text,
                    "X": policy.X,
                    "Y": policy.Y,
                    "Size": policy.Size,
                    "Points": json.loads(policy.PointsJson or "[]"),
                }
                for policy in self.repository.list_colony_policies()
            ],
            "Placements": {
                placement.TaskId: {"X": placement.X, "Y": placement.Y, "W": placement.W, "H": placement.H}
                for placement in self.repository.list_colony_placements()
            },
            "Permissions": {
                "MaxSweetSize": max_sweet_size(role),
                "WritePolicy": can_write_policy(role),
                "CreateArea": can_create_area(role),
                "AssignOthers": role in ("chief", "manager", "president"),
                "EditAllTeams": role == "president",
                "EditableTeamIds": sorted(scope),
                "ManageMembers": can_manage_members(role),
            },
            # 外したメンバー（記録は残っている）。戻せるのは社長だけなので、社長にだけ返す。
            "Removed": [
                {"Id": user.Id, "Name": display_user_name(user)}
                for user in users
                if not user.IsActive and can_manage_members(role)
            ],
        }

    # ---- メンバーを足す・外す（2026-12-01） ----

    def add_member(self, actor_id: str, name: str, team_id: str | None = None) -> str:
        """新しいメンバー（アリ）を巣に入れる。部屋を選んでいれば、そこにも入れる。"""
        actor = self._actor(actor_id)
        if not can_manage_members(self._role(actor)):
            raise ColonyPermissionError("メンバーを増やせるのは社長です")
        clean = " ".join(str(name or "").split())
        if not clean:
            raise UserInputError("名前を入れてください")
        if len(clean) > 64:
            raise UserInputError("名前は64文字までにしてください")
        if any(display_user_name(u) == clean for u in self.repository.list_users(active_only=True)):
            raise UserInputError(f"「{clean}」はもういます。別の名前にしてください")
        user_id, _ = self.repository.upsert_member_from_link_target(
            qolony_user_id=None,
            nickname=clean,
            full_name="",
            login_id=None,
            iquavis_user_id=None,
            is_top_manager=False,
            is_active=True,
            free_time_rate_default=self.tms.settings.app.free_time_rate_default,
        )
        if team_id and self.repository.get_colony_team(team_id) is not None:
            if can_edit_team_members(self._role(actor), actor.Id, team_id, self._nodes()):
                self.repository.add_colony_team_member(team_id, user_id)
        return user_id

    def remove_member(self, actor_id: str, user_id: str) -> None:
        """メンバーを巣から外す。タスク・実績・所属の記録は消さず、画面に出さないだけ。"""
        actor = self._actor(actor_id)
        if not can_manage_members(self._role(actor)):
            raise ColonyPermissionError("メンバーを外せるのは社長です")
        target = self.repository.get_user(user_id)
        if target is None:
            raise UserInputError("外す人が見つかりません")
        if target.Id == actor.Id:
            raise UserInputError("自分は外せません")
        if target.IsTopManager:
            raise UserInputError("管理者（Top Manager）は外せません")
        self.tms.set_member_active(user_id, False)
        # 主のいない部屋にしておく（外した人が主のままだと、その部屋を誰も受け持てない）
        for team in self.repository.list_colony_teams():
            if team.LeaderUserId == user_id:
                self.repository.update_colony_team(team.Id, LeaderUserId=None)

    def restore_member(self, actor_id: str, user_id: str) -> None:
        actor = self._actor(actor_id)
        if not can_manage_members(self._role(actor)):
            raise ColonyPermissionError("メンバーを戻せるのは社長です")
        self.tms.set_member_active(user_id, True)

    # ---- 役職 ----

    def set_role(self, actor_id: str, target_id: str, new_role: str) -> None:
        actor = self._actor(actor_id)
        target = self.repository.get_user(target_id)
        if target is None:
            raise UserInputError("役職を変える人が見つかりません")
        target_teams = [m.TeamId for m in self.repository.list_colony_team_members() if m.UserId == target_id]
        if not can_set_role(
            self._role(actor),
            actor.Id,
            target_id=target_id,
            target_role=self._role(target),
            new_role=new_role,
            target_team_ids=target_teams,
            teams=self._nodes(),
        ):
            raise ColonyPermissionError("この役職を決められるのは社長です（課長は自分の部屋から下の係長・一般だけ）")
        if target.IsTopManager and new_role != "president":
            raise UserInputError("管理者（Top Manager）は社長のままにしてください")
        self.repository.set_user_colony_role(target_id, new_role)
        if new_role not in LEADER_ROLES:
            # 主になれない役職になったら、その人が主の部屋は主なしにする。
            for team in self.repository.list_colony_teams():
                if team.LeaderUserId == target_id:
                    self.repository.update_colony_team(team.Id, LeaderUserId=None)

    # ---- 部屋 ----

    def dig_room(self, actor_id: str, *, parent_team_id: str | None, name: str, emblem: str | None) -> str:
        actor = self._actor(actor_id)
        nodes = self._nodes()
        if parent_team_id is not None and not any(node.Id == parent_team_id for node in nodes):
            raise UserInputError("掘り始める部屋が見つかりません")
        if not can_dig_room(self._role(actor), actor.Id, parent_team_id, nodes):
            raise ColonyPermissionError("部屋を掘れるのは課長以上です（課長は自分が主の部屋から下だけ）")
        clean = name.strip()
        if not clean:
            raise UserInputError("部屋の名前を入れてください")
        used = [team.Emblem for team in self.repository.list_colony_teams()]
        chosen = emblem if emblem in EMBLEMS else min(EMBLEMS, key=lambda item: (used.count(item), EMBLEMS.index(item)))
        team = self.repository.create_colony_team(
            name=clean[:128],
            parent_team_id=parent_team_id,
            leader_user_id=None,
            emblem=chosen,
        )
        return team.Id

    def update_room(
        self,
        actor_id: str,
        team_id: str,
        *,
        name: str | None = None,
        emblem: str | None = None,
        leader_user_id: str | None = None,
        clear_leader: bool = False,
        parent_team_id: str | None = None,
        move_to_root: bool = False,
    ) -> None:
        actor = self._actor(actor_id)
        role = self._role(actor)
        nodes = self._nodes()
        if self.repository.get_colony_team(team_id) is None:
            raise UserInputError("部屋が見つかりません")
        changes: dict[str, Any] = {}
        if name is not None or emblem is not None:
            if not can_rename_team(role, actor.Id, team_id, nodes):
                raise ColonyPermissionError("部屋の名前と紋章を変えられるのは、その部屋を受け持つ課長以上です")
            if name is not None:
                if not name.strip():
                    raise UserInputError("部屋の名前を入れてください")
                changes["Name"] = name.strip()[:128]
            if emblem is not None:
                if emblem not in EMBLEMS:
                    raise UserInputError("その紋章は使えません")
                changes["Emblem"] = emblem
        if leader_user_id is not None or clear_leader:
            if not can_change_leader_or_remove(role, actor.Id, team_id, nodes):
                raise ColonyPermissionError("部屋の主を決められるのは社長と、その上の部屋の課長です")
            if leader_user_id is not None:
                leader = self.repository.get_user(leader_user_id)
                if leader is None or self._role(leader) not in LEADER_ROLES:
                    raise UserInputError("部屋の主になれるのは課長か係長です")
                changes["LeaderUserId"] = leader_user_id
                # 主はその部屋のメンバーでもある。
                self.repository.add_colony_team_member(team_id, leader_user_id)
            else:
                changes["LeaderUserId"] = None
        if parent_team_id is not None or move_to_root:
            if role != "president":
                raise ColonyPermissionError("部屋のつながりを付け替えられるのは社長です")
            if parent_team_id is not None and is_ancestor(team_id, parent_team_id, nodes):
                raise UserInputError("部屋を自分より下の部屋へつなぐことはできません")
            changes["ParentTeamId"] = parent_team_id
        if changes:
            self.repository.update_colony_team(team_id, **changes)

    def fill_room(self, actor_id: str, team_id: str) -> None:
        """部屋を埋める（チームをなくす）。下に部屋が残っている間は埋められない。"""
        actor = self._actor(actor_id)
        nodes = self._nodes()
        if not any(node.Id == team_id for node in nodes):
            raise UserInputError("部屋が見つかりません")
        if not can_change_leader_or_remove(self._role(actor), actor.Id, team_id, nodes):
            raise ColonyPermissionError("部屋を埋められるのは社長と、その上の部屋の課長です")
        if any(node.ParentTeamId == team_id for node in nodes):
            raise UserInputError("下に部屋が残っています。先に下の部屋を埋めてください")
        self.repository.delete_colony_team(team_id)

    def join(self, actor_id: str, team_id: str, user_id: str) -> None:
        actor = self._actor(actor_id)
        if self.repository.get_colony_team(team_id) is None:
            raise UserInputError("部屋が見つかりません")
        if self.repository.get_user(user_id) is None:
            raise UserInputError("所属させる人が見つかりません")
        if not can_edit_team_members(self._role(actor), actor.Id, team_id, self._nodes()):
            raise ColonyPermissionError("所属を決められるのは、その部屋を受け持つ課長以上です")
        self.repository.add_colony_team_member(team_id, user_id)

    def leave(self, actor_id: str, team_id: str, user_id: str) -> None:
        actor = self._actor(actor_id)
        team = self.repository.get_colony_team(team_id)
        if team is None:
            raise UserInputError("部屋が見つかりません")
        if not can_edit_team_members(self._role(actor), actor.Id, team_id, self._nodes()):
            raise ColonyPermissionError("所属を外せるのは、その部屋を受け持つ課長以上です")
        if team.LeaderUserId == user_id:
            raise UserInputError("部屋の主は外せません。先に主を替えてください")
        self.repository.remove_colony_team_member(team_id, user_id)

    # ---- 方針（チョーク）----

    def write_policy(
        self,
        actor_id: str,
        *,
        kind: str,
        text: str,
        x: float,
        y: float,
        size: float,
        points: list[list[float]],
    ) -> str:
        actor = self._actor(actor_id)
        if not can_write_policy(self._role(actor)):
            raise ColonyPermissionError("チョークで方針を書けるのは社長だけです")
        if kind not in ("text", "line"):
            raise UserInputError("方針は文字か線で書いてください")
        if kind == "text" and not text.strip():
            raise UserInputError("方針の言葉を入れてください")
        if kind == "line" and len(points) < 2:
            raise UserInputError("線は2点以上で描いてください")
        clean_points = [[float(p[0]), float(p[1])] for p in points[:400] if len(p) >= 2]
        policy = self.repository.create_colony_policy(
            kind=kind,
            text=text.strip()[:200],
            x=float(x),
            y=float(y),
            size=max(0.5, min(4.0, float(size))),
            points=clean_points,
            author_user_id=actor.Id,
        )
        return policy.Id

    def move_policy(self, actor_id: str, policy_id: str, *, text: str | None, x: float | None, y: float | None) -> None:
        actor = self._actor(actor_id)
        if not can_write_policy(self._role(actor)):
            raise ColonyPermissionError("方針を書き直せるのは社長だけです")
        if text is not None and not text.strip():
            raise UserInputError("方針の言葉を入れてください")
        self.repository.update_colony_policy(
            policy_id, text=text.strip()[:200] if text is not None else None, x=x, y=y
        )

    def erase_policy(self, actor_id: str, policy_id: str) -> None:
        self.erase_policies(actor_id, [policy_id])

    def erase_policies(self, actor_id: str, policy_ids: list[str]) -> int:
        """消しゴム（2026-12-15 社長指摘）。消せるのは書ける人（社長）と同じ。誰の字でも消せる。

        行は残して、誰がいつ消したかを付ける（見積の変更記録と同じ考え方）。消した数を返す。
        """
        actor = self._actor(actor_id)
        if not can_write_policy(self._role(actor)):
            raise ColonyPermissionError("方針を消せるのは社長だけです")
        ids = list(dict.fromkeys(pid for pid in policy_ids if pid.strip()))
        if len(ids) > 500:
            raise UserInputError("一度に消せるのは500件までです。範囲を分けてください")
        if not ids:
            raise UserInputError("消す線や字を選んでください")
        return self.repository.erase_colony_policies(ids, erased_by_user_id=actor.Id)

    def erased_policies(self) -> list[dict[str, Any]]:
        """消しゴムで消した方針の記録（新しい順）。何を・誰が書き・誰がいつ消したか。"""
        names = {user.Id: display_user_name(user) for user in self.repository.list_users()}
        return [
            {
                "Id": policy.Id,
                "Kind": policy.Kind,
                "Text": policy.Text,
                "AuthorUserId": policy.AuthorUserId,
                "AuthorName": names.get(policy.AuthorUserId or ""),
                "CreateDate": policy.CreateDate.isoformat() if policy.CreateDate else None,
                "ErasedAt": policy.ErasedAt.isoformat() if policy.ErasedAt else None,
                "ErasedByUserId": policy.ErasedByUserId,
                "ErasedByName": names.get(policy.ErasedByUserId or ""),
            }
            for policy in self.repository.list_erased_colony_policies()
        ]

    # ---- エサを置く・エリア・采配 ----

    def drop_sweet(
        self,
        actor_id: str,
        *,
        area_task_id: str,
        name: str,
        size: int,
        assigned_minutes: int,
        end_date: date,
        spot: tuple[float, float] | None = None,
        keep: Keep = Keep(),
    ) -> tuple[str, list[str]]:
        """お菓子を置く。spot を渡すと、落とした場所にそのまま留まる。"""
        actor = self._actor(actor_id)
        if not can_place_sweet(self._role(actor), size):
            raise ColonyPermissionError(
                f"{SWEET_LABELS.get(size, 'そのお菓子')}を置ける役職ではありません"
            )
        new_id = "__new_sweet__"
        rows: list[dict[str, Any]] = []
        if spot is not None:
            # 作ってから場所が通らないと、場所の無いお菓子だけが残る。先に確かめる。
            rows = self._checked_rows(
                actor.Id,
                areas=[],
                sweets=[SpotInput(TaskId=new_id, X=spot[0], Y=spot[1])],
                keep=keep,
                extra_area_of={new_id: area_task_id},
            )
        task_id, warnings = self.tms.create_task_returning_id(
            name=name,
            assignee_user_id=actor.Id,
            creator_user_id=actor.Id,
            assigned_manhour=assigned_minutes,
            end_date=end_date,
            parent_task_id=area_task_id,
            planned_deliverables=[],
            is_rework=False,
        )
        self.repository.set_task_colony_size(task_id, size)
        if rows:
            for row in rows:
                if row["TaskId"] == new_id:
                    row["TaskId"] = task_id
            self.repository.save_colony_placements(rows, user_id=actor.Id)
        return task_id, warnings

    def create_area(
        self,
        actor_id: str,
        *,
        name: str,
        end_date: date,
        frame: tuple[float, float, float, float] | None = None,
        keep: Keep = Keep(),
    ) -> tuple[str, list[str]]:
        """エリアを作る。frame（左上x, y, 幅, 高さ）を渡すと、利用者が地面に引いた枠のとおりに置く。"""
        actor = self._actor(actor_id)
        if not can_create_area(self._role(actor)):
            raise ColonyPermissionError("エリアを作れるのは課長以上です")
        new_id = "__new_area__"
        rows: list[dict[str, Any]] = []
        if frame is not None:
            rows = self._checked_rows(
                actor.Id,
                areas=[FrameInput(new_id, *frame)],
                sweets=[],
                keep=keep,
                new_area_ids={new_id},
            )
        # エリアは一番上のタスク。工数は中のお菓子に持たせるので、最小の30分で作る。
        task_id, warnings = self.tms.create_task_returning_id(
            name=name,
            assignee_user_id=actor.Id,
            creator_user_id=actor.Id,
            assigned_manhour=30,
            end_date=end_date,
            parent_task_id=None,
            planned_deliverables=[],
            is_rework=False,
            allow_root_by_caller=True,
        )
        if rows:
            for row in rows:
                if row["TaskId"] == new_id:
                    row["TaskId"] = task_id
            self.repository.save_colony_placements(rows, user_id=actor.Id)
        return task_id, warnings

    def arrange(
        self,
        actor_id: str,
        *,
        areas: list[FrameInput],
        sweets: list[SpotInput],
        keep: Keep = Keep(),
    ) -> None:
        """エリアを動かす・大きさを変える、お菓子を動かす。"""
        actor = self._actor(actor_id)
        rows = self._checked_rows(actor.Id, areas=areas, sweets=sweets, keep=keep)
        self.repository.save_colony_placements(rows, user_id=actor.Id)

    # ---- 置き場所の確かめ ----

    def _checked_rows(
        self,
        actor_id: str,
        *,
        areas: list[FrameInput],
        sweets: list[SpotInput],
        keep: Keep,
        extra_area_of: dict[str, str] | None = None,
        new_area_ids: set[str] | None = None,
    ) -> list[dict[str, Any]]:
        """権限と置き場所の決まりを確かめ、保存する行を返す。通らなければ例外。"""
        actor = self._actor(actor_id)
        role = self._role(actor)
        new_area_ids = new_area_ids or set()
        if [frame for frame in areas if frame.TaskId not in new_area_ids] and not can_create_area(role):
            raise ColonyPermissionError("エリアの場所や大きさを変えられるのは課長以上です")
        tasks = self.repository.list_tasks(self.tms.get_project().Id)
        by_id = {task.Id: task for task in tasks}
        children: dict[str, list[str]] = defaultdict(list)
        for task in tasks:
            if task.ParentTaskId and task.ParentTaskId in by_id:
                children[task.ParentTaskId].append(task.Id)

        def top_of(task_id: str) -> str:
            current = task_id
            for _ in range(256):
                parent = by_id[current].ParentTaskId
                if not parent or parent not in by_id:
                    return current
                current = parent
            return current

        heights: dict[str, int] = {}

        def height_of(task_id: str, guard: int = 0) -> int:
            if task_id in heights:
                return heights[task_id]
            value = 0
            if guard < 64:
                for child_id in children.get(task_id, []):
                    value = max(value, height_of(child_id, guard + 1) + 1)
            heights[task_id] = value
            return value

        stored = {
            placement.TaskId: placement
            for placement in self.repository.list_colony_placements()
            if placement.TaskId in by_id
        }
        final = {
            task_id: Rect(placement.X, placement.Y, placement.W, placement.H)
            for task_id, placement in stored.items()
            if placement.W is not None and placement.H is not None
        }
        rows: list[dict[str, Any]] = []
        changed: list[str] = []
        for frame, is_change in [(item, False) for item in keep.Areas] + [(item, True) for item in areas]:
            if not is_change and frame.TaskId in stored:
                # keep は自動で並んでいたものを固めるだけ。置き場所のあるものは keep では動かせない。
                continue
            if frame.TaskId not in new_area_ids:
                if frame.TaskId not in by_id:
                    raise UserInputError("エリアが見つかりません")
                if top_of(frame.TaskId) != frame.TaskId:
                    raise UserInputError("エリアにできるのは一番上のタスクだけです")
            final[frame.TaskId] = Rect(frame.X, frame.Y, frame.W, frame.H)
            if is_change:
                changed.append(frame.TaskId)
            rows.append({"TaskId": frame.TaskId, "X": frame.X, "Y": frame.Y, "W": frame.W, "H": frame.H})

        spots: dict[str, tuple[float, float]] = {}
        area_of: dict[str, str] = dict(extra_area_of or {})
        for spot, is_change in [(item, False) for item in keep.Sweets] + [(item, True) for item in sweets]:
            if spot.TaskId not in area_of:
                task = by_id.get(spot.TaskId)
                if task is None:
                    raise UserInputError("お菓子のタスクが見つかりません")
                area_of[spot.TaskId] = top_of(task.Id)
                if is_change and not areas:
                    # エリアごと動かすときは課長以上なので、中のお菓子は大きさを問わず一緒に動く。
                    size = max(min(3, height_of(task.Id)), task.ColonySize or 0)
                    if not can_move_sweet(role, size):
                        lowest = next(r for r in ROLES if can_move_sweet(r, size))
                        raise ColonyPermissionError(
                            f"{SWEET_LABELS.get(size, 'このお菓子')}を動かせるのは{ROLE_LABELS[lowest]}以上です"
                        )
            placed = stored.get(spot.TaskId)
            if not is_change and placed is not None:
                # 置き場所のあるお菓子は保存し直さない。ただ、エリアを縮めるときに外へ出ないかは確かめる。
                spots.setdefault(spot.TaskId, (placed.X, placed.Y))
                continue
            spots[spot.TaskId] = (spot.X, spot.Y)
            rows.append({"TaskId": spot.TaskId, "X": spot.X, "Y": spot.Y, "W": None, "H": None})

        problem = layout_problem(areas=final, changed_area_ids=changed, sweets=spots, area_of=area_of)
        if problem:
            raise UserInputError(problem)
        # 同じタスクが keep と変更の両方にあれば、後に書いた変更が勝つ。
        merged: dict[str, dict[str, Any]] = {}
        for row in rows:
            merged[row["TaskId"]] = row
        return list(merged.values())

    # ---- 采配: アリを動かす（2026-12-08 社長要望） ----

    def move_ant(
        self,
        actor_id: str,
        member_id: str,
        *,
        from_sweet_id: str | None,
        to_sweet_id: str | None,
        take_over: bool = False,
    ) -> dict[str, Any]:
        """アリを動かす。from だけ = そのお菓子から外す、to だけ = そのお菓子の担当にする、両方 = 付け替え。

        決まりは domain/colony.py（pieces_to_take / pieces_to_release / home_of）。
        付け替えは、落とした先で渡せるかけらが無ければ元からも外さない（途中まで動いた状態を作らない）。
        落とした先のかけらに着手・実績があれば、take_over（画面の「はい」）が無い限り TakeoverConfirmationNeeded で聞き返す。
        担当を替えたかけらは、実績の記録も新しい担当へ移し、誰が・いつ・誰から誰へ・実績何分かを TaskAssigneeChanges に残す。
        """
        actor = self._actor(actor_id)
        role = self._role(actor)
        member = self.repository.get_user(member_id)
        if member is None or not member.IsActive:
            raise UserInputError("そのメンバーは巣にいません")
        if not can_move_ant(role, actor_id=actor.Id, member_id=member.Id):
            raise ColonyPermissionError("ほかの人のアリを動かせるのは係長以上です（一般は自分のアリだけ）")
        if not from_sweet_id and not to_sweet_id:
            raise UserInputError("どのお菓子からどこへ動かすかを指定してください")
        if from_sweet_id == to_sweet_id:
            return {
                "status": "ok",
                "changes": [],
                "released": [],
                "taken": [],
                "kept": 0,
                "home_user_id": None,
                "took_over": [],
            }

        tasks = self.repository.list_tasks(self.tms.get_project().Id)
        by_id = {task.Id: task for task in tasks}
        children: dict[str, list[Any]] = defaultdict(list)
        for task in tasks:
            if task.ParentTaskId and task.ParentTaskId in by_id:
                children[task.ParentTaskId].append(task)
        for siblings in children.values():
            siblings.sort(key=self.tms._wbs_sibling_sort_key)
        excluded = self.tms._iquavis_sync_excluded_task_ids(tasks)
        timing = {timer.TaskId for timer in self.repository.list_running_timers()}
        users = {user.Id: user for user in self.repository.list_users()}
        active_ids = {user_id for user_id, user in users.items() if user.IsActive}

        def name_of(user_id: str | None) -> str:
            user = users.get(user_id or "")
            return display_user_name(user) if user else "（不明）"

        def top_of(task_id: str) -> str:
            current = task_id
            for _ in range(256):
                parent = by_id[current].ParentTaskId
                if not parent or parent not in by_id:
                    return current
                current = parent
            return current

        def height_of(task_id: str, guard: int = 0) -> int:
            if guard > 64:
                return 0
            return max((height_of(child.Id, guard + 1) + 1 for child in children.get(task_id, [])), default=0)

        def sweet(task_id: str):
            task = by_id.get(task_id)
            if task is None or task.Id in excluded:
                raise UserInputError("お菓子が見つかりません")
            if (top_of(task.Id) == task.Id and children.get(task.Id)) or height_of(task.Id) > 3:
                raise UserInputError("アリはお菓子の上に落としてください（エリアには落とせません）")
            return task

        def pieces_of(root) -> list[Piece]:
            leaves: list[Any] = []

            def walk(task, guard: int = 0) -> None:
                kids = [kid for kid in children.get(task.Id, []) if kid.Id not in excluded]
                if not kids or guard > 8:
                    leaves.append(task)
                    return
                for kid in kids:
                    walk(kid, guard + 1)

            walk(root)
            return [
                Piece(
                    Id=leaf.Id,
                    AssigneeUserId=leaf.AssigneeUserId,
                    Status=leaf.Status,
                    ActualMinutes=int(leaf.ActualManHour or 0),
                    Timing=leaf.Id in timing,
                )
                for leaf in leaves
            ]

        def home_for(root) -> str | None:
            area = by_id[top_of(root.Id)]
            return home_of(member.Id, [root.CreatorUserId, area.AssigneeUserId, actor.Id], active_ids)

        changes: dict[str, str] = {}
        released: list[str] = []
        kept = 0
        home: str | None = None
        if from_sweet_id:
            source = sweet(from_sweet_id)
            pieces, kept, reason = pieces_to_release(pieces_of(source), member_id=member.Id)
            label = _sweet_label(source)
            if reason == "nothing":
                raise UserInputError(f"{name_of(member.Id)}は{label}の担当ではありません")
            if reason == "locked":
                raise UserInputError(
                    f"{name_of(member.Id)}は{label}に着手しています。着手済み・実績のある仕事は外せません"
                )
            home = home_for(source)
            if home is None:
                raise UserInputError(
                    f"{label}の仕事を戻す人がいません（置いた人・エリアの担当・操作した人がみな{name_of(member.Id)}です）"
                )
            for piece in pieces:
                changes[piece.Id] = home
            released = [piece.Id for piece in pieces]

        taken: list[dict[str, str]] = []
        takeovers: set[str] = set()
        if to_sweet_id:
            target = sweet(to_sweet_id)
            # 付け替えなら、元から外した後の姿で落とした先を判断する（同じ人が両方に関わることはないが念のため）。
            pieces = [
                Piece(
                    Id=piece.Id,
                    AssigneeUserId=changes.get(piece.Id, piece.AssigneeUserId),
                    Status=piece.Status,
                    ActualMinutes=piece.ActualMinutes,
                    Timing=piece.Timing,
                )
                for piece in pieces_of(target)
            ]
            chosen, reason = pieces_to_take_or_over(
                pieces, member_id=member.Id, pool_id=home_for(target), active_ids=active_ids
            )
            if reason:
                raise UserInputError(_take_refusal(reason, _sweet_label(target), name_of(member.Id), pieces, name_of))
            worked = [piece for piece in chosen if not piece_movable(piece)]
            if worked:
                if not can_take_over(role):
                    raise ColonyPermissionError("着手・実績のある仕事を付け替えられるのは係長以上です")
                if not take_over:
                    raise TakeoverConfirmationNeeded(
                        takeover_question(_sweet_label(target), name_of(member.Id), worked, name_of),
                        [
                            {"task_id": piece.Id, "from_user_id": piece.AssigneeUserId, "actual_minutes": piece.ActualMinutes}
                            for piece in worked
                        ],
                    )
                takeovers.update(piece.Id for piece in worked)
            for piece in chosen:
                taken.append({"task_id": piece.Id, "from_user_id": piece.AssigneeUserId})
                changes[piece.Id] = member.Id

        moved: dict[str, int] = {}
        if changes:
            # 担当・実績の記録・付け替えの記録・最後に更新した人を1つのトランザクションで書く。
            moved = self.repository.reassign_tasks_with_work(
                changes,
                changed_by_user_id=actor.Id,
                source_by_task_id={
                    task_id: ("colony_takeover" if task_id in takeovers else "colony_move") for task_id in changes
                },
            )
            # 担当者は iQUAVIS へ送らない項目なので、同期キューには入れない（reassign_task_subtree_assignee と同じ）。
            # 実績は記録ごと移すのでタスクの合計は変わらない。実績の送信もしない（二重送信・取り残しを作らない）。
            self.tms.recompute_all_task_progress()
        return {
            "status": "ok",
            "changes": [
                {"task_id": task_id, "from_user_id": by_id[task_id].AssigneeUserId, "to_user_id": user_id}
                for task_id, user_id in changes.items()
            ],
            "released": released,
            "taken": taken,
            "kept": kept,
            "home_user_id": home,
            # 実績ごと付け替えたかけらと、移した実績（分）。
            "took_over": [{"task_id": task_id, "actual_minutes": moved.get(task_id, 0)} for task_id in sorted(takeovers)],
        }

    # ---- お菓子を消す（2026-12-10 社長要望） ----

    def delete_sweet(self, actor_id: str, task_id: str) -> dict[str, Any]:
        """お菓子（またはそのかけら）を、下のかけらごと消す。

        消せるのは、まだ何も起きていないものだけ（domain/colony.deletion_problem）。
        消せるのは置いた（割った）本人と課長以上（can_delete_sweet）。エリア（一番上のタスク）はここでは消さない。
        """
        actor = self._actor(actor_id)
        role = self._role(actor)
        tasks = self.repository.list_tasks(self.tms.get_project().Id)
        by_id = {task.Id: task for task in tasks}
        task = by_id.get(task_id)
        if task is None:
            raise UserInputError("お菓子が見つかりません。もう消えているかもしれません")
        label = _sweet_label(task)
        if not task.ParentTaskId or task.ParentTaskId not in by_id:
            raise UserInputError(f"{label}はエリア（一番上のタスク）なので、ここでは消せません")
        # 置いた人: このタスクと、エリアより下の祖先（それを含むお菓子）を作った人。
        creators: list[str | None] = []
        current = task
        for _ in range(256):
            creators.append(current.CreatorUserId)
            parent = by_id.get(current.ParentTaskId or "")
            if parent is None or not parent.ParentTaskId or parent.ParentTaskId not in by_id:
                break
            current = parent
        if not can_delete_sweet(role, actor_id=actor.Id, creator_ids=creators):
            raise ColonyPermissionError(f"{label}を消せるのは、置いた人と課長以上です")
        ids = self.tms._collect_task_subtree_ids(task.Id, tasks, self.tms._task_children_by_parent(tasks))
        records = self.repository.task_ids_with_work_records(sorted(ids))
        timing = {timer.TaskId for timer in self.repository.list_running_timers()}
        problem = deletion_problem(
            label,
            [
                DeletionItem(
                    Name=by_id[item_id].Name,
                    Status=by_id[item_id].Status,
                    ActualMinutes=int(by_id[item_id].ActualManHour or 0),
                    Linked=bool(str(by_id[item_id].IQuavisTaskId or "").strip()),
                    Records=item_id in records,
                    Timing=item_id in timing,
                )
                for item_id in sorted(ids)
            ],
        )
        if problem:
            raise UserInputError(problem)
        parent_id = task.ParentTaskId
        try:
            self.repository.delete_tasks(sorted(ids))
        except ValueError as error:
            # 確かめてから消すまでの間にタイマーが始まった（記録ができた）。何も消さずに止める。
            raise UserInputError(
                f"{label}にいま記録が付いたので消せませんでした。やめるときは中止にしてください"
            ) from error
        self.tms.forget_deleted_tasks(ids)
        # 親（エリアや、割ったお菓子）の進み具合が変わる。iQUAVIS とつながる親なら、ほかの更新と同じく送る列に入れる。
        changed = self.tms.recompute_all_task_progress() - ids
        self.tms._queue_iquavis_progress_sync_for_tasks(changed)
        return {"status": "ok", "deleted": sorted(ids), "parent_task_id": parent_id}

    def delete_area(self, actor_id: str, task_id: str, *, keep: Keep = Keep()) -> dict[str, Any]:
        """空のエリア（一番上のタスク）を消す（2026-12-22 社長要望: うっかり引いたエリアを Delete で消す）。

        消せるのはエリアを編集できる課長以上だけ。中にお菓子のあるエリアは消さない（area_deletion_problem）。
        画面の「元に戻す」は、返す名前・期日・枠でエリアを作り直す。そのために消す前の値を返す。
        keep は、いま見えているほかのエリアの枠。自動で並んでいたエリアが消した跡へ詰まってくると、
        元の枠が塞がって戻せなくなるので、消す前に固める（2026-12-29）。
        """
        actor = self._actor(actor_id)
        if not can_create_area(self._role(actor)):
            raise ColonyPermissionError("エリアを消せるのは課長以上です")
        tasks = self.repository.list_tasks(self.tms.get_project().Id)
        by_id = {task.Id: task for task in tasks}
        task = by_id.get(task_id)
        if task is None:
            raise UserInputError("エリアが見つかりません。もう消えているかもしれません")
        label = f"「{task.Name}」"
        if task.ParentTaskId and task.ParentTaskId in by_id:
            raise UserInputError(f"{label}はエリア（一番上のタスク）ではないので、ここでは消せません")
        has_sweets = any(item.ParentTaskId == task.Id for item in tasks)
        records = self.repository.task_ids_with_work_records([task.Id])
        timing = {timer.TaskId for timer in self.repository.list_running_timers()}
        problem = area_deletion_problem(
            label,
            has_sweets=has_sweets,
            item=DeletionItem(
                Name=task.Name,
                Status=task.Status,
                ActualMinutes=int(task.ActualManHour or 0),
                Linked=bool(str(task.IQuavisTaskId or "").strip()),
                Records=task.Id in records,
                Timing=task.Id in timing,
            ),
        )
        if problem:
            raise UserInputError(problem)
        placement = next((p for p in self.repository.list_colony_placements() if p.TaskId == task.Id), None)
        frame = (
            {"x": placement.X, "y": placement.Y, "w": placement.W, "h": placement.H}
            if placement is not None and placement.W is not None and placement.H is not None
            else None
        )
        # 消すエリア自身の枠は残さない。固めるのは消す前（消したあとに固め損ねると、隣が動いてしまう）。
        others = Keep(Areas=tuple(a for a in keep.Areas if a.TaskId != task.Id), Sweets=keep.Sweets)
        rows = self._checked_rows(actor.Id, areas=[], sweets=[], keep=others)
        if rows:
            self.repository.save_colony_placements(rows, user_id=actor.Id)
        try:
            self.repository.delete_tasks([task.Id])
        except ValueError as error:
            raise UserInputError(f"{label}にいま記録が付いたので消せませんでした") from error
        self.tms.forget_deleted_tasks({task.Id})
        self.tms.recompute_all_task_progress()
        return {
            "status": "ok",
            "deleted": [task.Id],
            "name": task.Name,
            "end_date": task.EndDate.isoformat(),
            "frame": frame,
        }

    def assign(self, actor_id: str, task_id: str, assignee_id: str) -> None:
        actor = self._actor(actor_id)
        task = self.repository.get_task(task_id)
        if task is None:
            raise UserInputError("タスクが見つかりません")
        if not can_assign(
            self._role(actor),
            actor_id=actor.Id,
            assignee_id=assignee_id,
            task_not_started=task.Status == "NotStart",
        ):
            raise ColonyPermissionError("誰が何をやるかを決められるのは係長以上です（一般は未着手の仕事を自分で引き受けるだけ）")
        # 役職で許したので、既存の「担当者本人だけ編集できる」判定は通さない。
        self.tms.update_task_assignee(task_id=task_id, assignee_user_id=assignee_id, operator_user_id=None)

    # ---- 貢献 ----

    def contributions(self, viewer_id: str, year_month: str) -> dict[str, Any]:
        """直近6か月の、運び込んだエサの量（完了した仕事の見積）・速さ・教えた時間。

        ランキングと同じ数え方。他人の数字は、その月の出来高で上位半分に入った人だけ見える。
        本人の数字はいつでも、社長は全員分を見られる。チームと会社の合計は全員分を足す。
        """
        viewer = self._actor(viewer_id)
        try:
            anchor = _month_start(date.fromisoformat(f"{year_month}-01"))
        except ValueError as exc:
            raise UserInputError("月は YYYY-MM 形式で指定してください") from exc
        months = [_shift_month(anchor, offset) for offset in range(-(CONTRIBUTION_MONTHS - 1), 1)]
        users, summaries = self.tms._build_ranking_task_summaries_for_bounds(
            period_start=months[0],
            period_end_exclusive=_shift_month(anchor, 1),
        )
        output: dict[tuple[str, date], int] = defaultdict(int)
        effort: dict[tuple[str, date], int] = defaultdict(int)
        teaching: dict[tuple[str, date], float] = defaultdict(float)
        for summary in summaries:
            month = _month_start(summary.CompletionDate)
            output[(summary.AssigneeUserId, month)] += summary.AssignedMinutes
            effort[(summary.AssigneeUserId, month)] += summary.ActualMinutes
            for teacher_id, seconds in summary.TeachingSecondsByUser:
                teaching[(teacher_id, month)] += seconds

        def month_value(user_ids: list[str], month: date) -> MonthValue:
            out = sum(output[(uid, month)] for uid in user_ids)
            eff = sum(effort[(uid, month)] for uid in user_ids)
            teach = sum(teaching[(uid, month)] for uid in user_ids)
            return MonthValue(
                Month=month.strftime("%Y-%m"),
                OutputMinutes=out,
                EffortMinutes=eff,
                WorkSpeed=calculate_speed_score(out, eff),
                TeachingMinutes=seconds_to_rounded_minutes(teach),
            )

        role = self._role(viewer)
        published = apply_publication_rule(
            [
                RankEntry(UserId=user.Id, UserName=display_user_name(user), Value=float(output[(user.Id, anchor)]))
                for user in users
            ],
            self_user_id=viewer.Id,
            publish_all=role == "president",
        )
        visible = {entry.UserId for entry in published if entry.IsPublished or entry.IsSelf}
        if role == "president":
            visible = {user.Id for user in users}
        all_users = self.repository.list_users()
        people = [
            UserContribution(
                UserId=user.Id,
                Visible=user.Id in visible,
                Months=[month_value([user.Id], month) for month in months] if user.Id in visible else [],
            )
            for user in all_users
        ]
        by_team: dict[str, list[str]] = defaultdict(list)
        for member in self.repository.list_colony_team_members():
            by_team[member.TeamId].append(member.UserId)
        teams = []
        for team in self.repository.list_colony_teams():
            member_ids = by_team.get(team.Id, [])
            values = [month_value(member_ids, month) for month in months]
            count = len(member_ids)
            teams.append(
                TeamContribution(
                    TeamId=team.Id,
                    MemberCount=count,
                    Months=values,
                    PerPersonOutputMinutes=[round(v.OutputMinutes / count, 1) if count else 0.0 for v in values],
                )
            )
        everyone = [user.Id for user in users]
        return {
            "Months": [month.strftime("%Y-%m") for month in months],
            "People": people,
            "Teams": teams,
            "Company": [month_value(everyone, month) for month in months],
            "CompanyMemberCount": len(everyone),
        }

    # ---- 成果（ランキングの4つの数字を、人・部屋の中・チーム同士で） ----

    def achievements(self, viewer_id: str, year_month: str, period_months: int = 1) -> dict[str, Any]:
        """巣の中で見せる成果。成果量・業務スピード・教育効率・教育時間をランキングと同じ数え方で出す。

        人の数字はランキングと同じ公開の決まり: 数字ごとに会社全体で上位半分に入った人だけ見える。
        本人はいつでも、社長は全員分を見られる。部屋の中の順位も、見えない人は名前も値も出さず人数だけ返す。
        チームの数字は全員分を足す（今までの貢献と同じ）。チーム同士は成果量・教育時間を一人あたりで比べる。
        """
        viewer = self._actor(viewer_id)
        users, summaries = self.tms._build_ranking_task_summaries(year_month, period_months)
        accumulator = self.tms._new_ranking_accumulator()
        for summary in summaries:
            self.tms._apply_ranking_task_summary(accumulator, summary)
        sums = {
            user.Id: PersonSums(
                UserId=user.Id,
                OutputMinutes=accumulator.OutputVolumeByUser.get(user.Id, 0),
                EffortMinutes=accumulator.EffortByUser.get(user.Id, 0),
                EducationOutputMinutes=accumulator.EducationOutputByUser.get(user.Id, 0),
                EducationEffortMinutes=accumulator.EducationEffortByUser.get(user.Id, 0),
                TeachingMinutes=seconds_to_rounded_minutes(accumulator.TeachingSecondsByUser.get(user.Id, 0.0)),
            )
            for user in users
        }
        president = self._role(viewer) == "president"
        values = {metric: {uid: person_value(s, metric) for uid, s in sums.items()} for metric in METRICS}
        visible: dict[str, set[str]] = {}
        company_rank: dict[str, dict[str, int]] = {}
        for metric in METRICS:
            published = apply_publication_rule(
                [
                    RankEntry(UserId=user.Id, UserName=display_user_name(user), Value=values[metric][user.Id])
                    for user in users
                ],
                self_user_id=viewer.Id,
                publish_all=president,
            )
            visible[metric] = {entry.UserId for entry in published}
            company_rank[metric] = {entry.UserId: entry.Rank for entry in published}

        people = [
            {
                "UserId": user.Id,
                "Values": {m: (values[m][user.Id] if user.Id in visible[m] else None) for m in METRICS},
                "Ranks": {m: company_rank[m].get(user.Id) for m in METRICS},
            }
            for user in users
        ]

        def ranking_inside(member_ids: list[str]) -> dict[str, Any]:
            result: dict[str, Any] = {}
            for metric in METRICS:
                ranks = rank_of({uid: values[metric][uid] for uid in member_ids})
                shown = sorted(
                    (uid for uid in member_ids if uid in visible[metric]),
                    key=lambda uid: (ranks[uid], uid),
                )
                result[metric] = {
                    "Entries": [{"UserId": uid, "Rank": ranks[uid], "Value": values[metric][uid]} for uid in shown],
                    "Hidden": len(member_ids) - len(shown),
                }
            return result

        by_team: dict[str, list[str]] = defaultdict(list)
        for member in self.repository.list_colony_team_members():
            if member.UserId in sums:
                by_team[member.TeamId].append(member.UserId)
        teams = []
        scores: dict[str, Score] = {}
        for team in self.repository.list_colony_teams():
            member_ids = sorted(set(by_team.get(team.Id, [])))
            score = score_of([sums[uid] for uid in member_ids])
            scores[team.Id] = score
            teams.append({"TeamId": team.Id, "Score": score, "Members": ranking_inside(member_ids)})
        # 誰もいない部屋は比べようがないので順位を付けない。
        ranked = {tid: s for tid, s in scores.items() if s.MemberCount}
        team_ranks = {metric: rank_of({tid: team_value(s, metric) for tid, s in ranked.items()}) for metric in METRICS}
        for entry in teams:
            entry["Ranks"] = {metric: team_ranks[metric].get(entry["TeamId"]) for metric in METRICS}
        return {
            "YearMonth": year_month,
            "PeriodMonths": period_months,
            "People": people,
            "Teams": teams,
            "RankedTeamCount": len(ranked),
            "Company": score_of(list(sums.values())),
            "Everyone": ranking_inside(sorted(sums)),
        }
