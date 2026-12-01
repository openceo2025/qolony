"""巣（組織）の役職と権限の判定。DB に触れない純粋関数だけを置く。

2026-11-26 社長決定:
- 役職は 社長・課長・係長・一般 の4段。上の役職は下の役職の権限を全部持つ。
- 置けるエサの規模: 一般=かけら1つ（分解しない仕事）、係長=角砂糖、課長=包みキャンディー、社長=板チョコ。
- 社長はチョーク（方針）を書く。方針は見えるだけで、何にも効かせてはいけない。
- 課長はチーム編成（部屋を掘る・所属を決める）。範囲は自分が主の部屋から下。
- 係長は采配（誰が何をやるか）。一般は自分で引き受けるだけ。
- 部屋（チーム）の主は課長か係長。所属は掛け持ちできる。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable

ROLES: tuple[str, ...] = ("member", "chief", "manager", "president")
ROLE_LABELS: dict[str, str] = {
    "president": "社長",
    "manager": "課長",
    "chief": "係長",
    "member": "一般",
}
# お菓子の大きさ（分解できる階層の数）。0 = かけら、1 = 角砂糖、2 = 包みキャンディー、3 = 板チョコ。
SWEET_SIZES: tuple[int, ...] = (0, 1, 2, 3)
SWEET_LABELS: dict[int, str] = {0: "かけら", 1: "角砂糖", 2: "包みキャンディー", 3: "板チョコ"}
LEADER_ROLES: frozenset[str] = frozenset({"manager", "chief"})
EMBLEMS: tuple[str, ...] = ("leaf", "acorn", "flower", "mushroom", "drop", "star", "shell", "clover")


class ColonyPermissionError(ValueError):
    """役職が足りない操作。API では 403 として返す。"""


def normalize_role(role: str | None) -> str:
    value = (role or "").strip().lower()
    return value if value in ROLES else "member"


def role_rank(role: str | None) -> int:
    return ROLES.index(normalize_role(role))


def max_sweet_size(role: str | None) -> int:
    """その役職が置けるいちばん大きなお菓子。役職の段がそのまま大きさの上限になる。"""
    return role_rank(role)


def can_place_sweet(role: str | None, size: int) -> bool:
    return size in SWEET_SIZES and size <= max_sweet_size(role)


def can_write_policy(role: str | None) -> bool:
    return normalize_role(role) == "president"


def can_create_area(role: str | None) -> bool:
    return role_rank(role) >= role_rank("manager")


def can_assign(role: str | None, *, actor_id: str, assignee_id: str, task_not_started: bool) -> bool:
    """係長以上は誰にでも割り振れる。一般は未着手の仕事を自分で引き受けるだけ。"""
    if role_rank(role) >= role_rank("chief"):
        return True
    return actor_id == assignee_id and task_not_started


@dataclass(frozen=True)
class TeamNode:
    Id: str
    ParentTeamId: str | None
    LeaderUserId: str | None


def can_manage_members(role: str) -> bool:
    """会社にメンバーを足す・外す・戻すのは社長だけ（部屋への所属は課長も決められる）。"""
    return role == "president"


def led_subtree(actor_id: str, teams: Iterable[TeamNode]) -> set[str]:
    """actor が主の部屋と、その下の部屋すべて。"""
    team_list = list(teams)
    children: dict[str | None, list[str]] = {}
    for team in team_list:
        children.setdefault(team.ParentTeamId, []).append(team.Id)
    result: set[str] = set()
    stack = [team.Id for team in team_list if team.LeaderUserId == actor_id]
    while stack:
        current = stack.pop()
        if current in result:
            continue
        result.add(current)
        stack.extend(children.get(current, []))
    return result


def strictly_below_led(actor_id: str, teams: Iterable[TeamNode]) -> set[str]:
    """actor が主の部屋より下だけ。自分が主の部屋そのものの主替え・埋め戻しは社長が決める。"""
    team_list = list(teams)
    led = {team.Id for team in team_list if team.LeaderUserId == actor_id}
    return led_subtree(actor_id, team_list) - led


def can_edit_team_members(role: str | None, actor_id: str, team_id: str, teams: Iterable[TeamNode]) -> bool:
    if normalize_role(role) == "president":
        return True
    if normalize_role(role) != "manager":
        return False
    return team_id in led_subtree(actor_id, teams)


def can_dig_room(role: str | None, actor_id: str, parent_team_id: str | None, teams: Iterable[TeamNode]) -> bool:
    """社長は社長室の真下にも掘れる。課長は自分が主の部屋から下にだけ掘れる。"""
    if normalize_role(role) == "president":
        return True
    if normalize_role(role) != "manager" or parent_team_id is None:
        return False
    return parent_team_id in led_subtree(actor_id, teams)


def can_rename_team(role: str | None, actor_id: str, team_id: str, teams: Iterable[TeamNode]) -> bool:
    return can_edit_team_members(role, actor_id, team_id, teams)


def can_change_leader_or_remove(role: str | None, actor_id: str, team_id: str, teams: Iterable[TeamNode]) -> bool:
    if normalize_role(role) == "president":
        return True
    if normalize_role(role) != "manager":
        return False
    return team_id in strictly_below_led(actor_id, teams)


def can_set_role(
    actor_role: str | None,
    actor_id: str,
    *,
    target_id: str,
    target_role: str | None,
    new_role: str,
    target_team_ids: Iterable[str],
    teams: Iterable[TeamNode],
) -> bool:
    """社長は誰の役職でも変えられる。課長は自分の部屋から下の人を係長・一般にだけできる。"""
    if normalize_role(new_role) != new_role:
        return False
    if normalize_role(actor_role) == "president":
        return True
    if normalize_role(actor_role) != "manager" or target_id == actor_id:
        return False
    if new_role not in ("chief", "member") or normalize_role(target_role) not in ("chief", "member"):
        return False
    scope = led_subtree(actor_id, teams)
    return any(team_id in scope for team_id in target_team_ids)


def can_move_sweet(role: str | None, size: int) -> bool:
    """置き場所を変えられるのは、その大きさのお菓子を置ける人と、エリアを編集できる人（課長以上）。"""
    return can_place_sweet(role, size) or can_create_area(role)


# ---- 巣の外の置き場所（2026-11-28）----
# エリアは利用者が格子の上で場所と大きさを決める。お菓子を1つ置ける最小の広さより小さくはしない。
AREA_MIN_W = 300.0
AREA_MIN_H = 260.0
# 座標の上限。壊れた値で地図が果てしなく広がらないようにする。
GROUND_LIMIT = 60_000.0


@dataclass(frozen=True)
class Rect:
    X: float
    Y: float
    W: float
    H: float

    def contains(self, x: float, y: float) -> bool:
        return self.X <= x <= self.X + self.W and self.Y <= y <= self.Y + self.H

    def overlaps(self, other: "Rect") -> bool:
        # 辺が接するだけなら重なりにしない（格子にそろえて隣に並べられるように）。
        return (
            self.X < other.X + other.W
            and other.X < self.X + self.W
            and self.Y < other.Y + other.H
            and other.Y < self.Y + self.H
        )


# 巣の入口のまわり。ここにはエリアを置かない（model.ts の nest と liveModel.ts の packAroundNest と同じ範囲）。
NEST_ZONE = Rect(X=-230.0, Y=18.0 - 150.0, W=460.0, H=300.0)


def layout_problem(
    *,
    areas: dict[str, Rect],
    changed_area_ids: Iterable[str],
    sweets: dict[str, tuple[float, float]],
    area_of: dict[str, str],
) -> str | None:
    """置き場所の変更で壊れるものがあれば、利用者に見せる理由を返す。

    - areas: 変更後のすべてのエリアの枠
    - sweets: 今回動かしたお菓子（エリアを動かしたときは、その中のお菓子すべて）
    - area_of: お菓子 → 属するエリア
    お菓子のあるエリアは、お菓子が外に出るほど縮められない（2026-11-28 社長要望）。
    """
    changed = [area_id for area_id in changed_area_ids if area_id in areas]
    for area_id in changed:
        rect = areas[area_id]
        values = (rect.X, rect.Y, rect.W, rect.H)
        if any(value != value or abs(value) > GROUND_LIMIT for value in values):
            return "エリアの場所が地図の外です"
        if rect.W < AREA_MIN_W or rect.H < AREA_MIN_H:
            return "エリアはお菓子を1つ置ける広さより小さくできません"
        if rect.overlaps(NEST_ZONE):
            return "巣の入口のまわりにはエリアを置けません"
        for other_id, other in areas.items():
            if other_id != area_id and rect.overlaps(other):
                return "ほかのエリアと重なります。重ならない場所にしてください"
    changed_set = set(changed)
    for sweet_id, (x, y) in sweets.items():
        if x != x or y != y or abs(x) > GROUND_LIMIT or abs(y) > GROUND_LIMIT:
            return "お菓子の場所が地図の外です"
        area_id = area_of.get(sweet_id)
        rect = areas.get(area_id) if area_id else None
        if rect is None or rect.contains(x, y):
            continue
        if area_id in changed_set:
            return "お菓子のあるところより小さくはできません。先にお菓子を動かしてください"
        return "お菓子は自分のエリアの中に置いてください（別のエリアへは移せません）"
    return None


def is_ancestor(team_id: str, maybe_descendant_id: str | None, teams: Iterable[TeamNode]) -> bool:
    """部屋の付け替えで輪ができないかを調べる。"""
    parents = {team.Id: team.ParentTeamId for team in teams}
    current = maybe_descendant_id
    guard = 0
    while current is not None and guard < 256:
        if current == team_id:
            return True
        current = parents.get(current)
        guard += 1
    return False
