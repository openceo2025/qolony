"""巣（組織）の役職と権限の判定。DB に触れない純粋関数だけを置く。

2026-11-26 社長決定:
- 役職は 社長・課長・係長・一般 の4段。上の役職は下の役職の権限を全部持つ。
- 置けるエサの規模: 一般=かけら1つ（分解しない仕事）、係長=角砂糖、課長=包みキャンディー、社長=板チョコ。
  2026-12-10: 板チョコより大きい4つ（ロールケーキ・ホールケーキ・スイカ・お菓子の家）を足した。置けるのは社長だけ。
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
# お菓子の大きさ（Tasks.ColonySize）。0 = かけら、1 = 角砂糖、2 = 包みキャンディー、3 = 板チョコ（ここまでは分解できる階層の数）。
# 4〜7 は板チョコより大きいお菓子（2026-12-10 社長要望。既定の見積 16 / 40 / 80 / 160MH）。割れる深さは板チョコと同じ。
# frontend/src/colony/liveModel.ts の kindBySize と同じ並び。
SWEET_SIZES: tuple[int, ...] = (0, 1, 2, 3, 4, 5, 6, 7)
SWEET_LABELS: dict[int, str] = {
    0: "かけら",
    1: "角砂糖",
    2: "包みキャンディー",
    3: "板チョコ",
    4: "ロールケーキ",
    5: "ホールケーキ",
    6: "スイカ",
    7: "お菓子の家",
}
LEADER_ROLES: frozenset[str] = frozenset({"manager", "chief"})
EMBLEMS: tuple[str, ...] = ("leaf", "acorn", "flower", "mushroom", "drop", "star", "shell", "clover")


class ColonyPermissionError(ValueError):
    """役職が足りない操作。API では 403 として返す。"""


class TakeoverConfirmationNeeded(ValueError):
    """実績・着手のある仕事を、実績ごと別の人へ付け替える前の確認（2026-12-16 社長要望）。API では 409 として返す。

    画面は「はい／いいえ」を出し、はいのときだけ take_over を付けて送り直す。
    """

    def __init__(self, question: str, items: list[dict[str, object]]):
        super().__init__(question)
        self.question = question
        self.items = items


def normalize_role(role: str | None) -> str:
    value = (role or "").strip().lower()
    return value if value in ROLES else "member"


def role_rank(role: str | None) -> int:
    return ROLES.index(normalize_role(role))


def max_sweet_size(role: str | None) -> int:
    """その役職が置けるいちばん大きなお菓子。役職の段がそのまま大きさの上限になる。

    社長は板チョコより大きいお菓子（4〜7）も置ける。
    """
    if normalize_role(role) == "president":
        return SWEET_SIZES[-1]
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


# ---- 采配: アリをつかんでお菓子へ運ぶ・外す（2026-12-08 社長要望） ----
# 巣のまわりのアリ（在籍者全員）をお菓子へ落とすと担当になる。お菓子のまわりのアリをつまんで外へ離すと外れる。
# 別のお菓子へ離すと付け替え（元から外して、落とした先の担当にする）。
# 担当者は必須なので「担当なし」は作らない。外した仕事は「戻す人」（home_of）が持つ。
# 聞かずに動かすのは未着手・実績0・計測中でないかけらだけ。
# 2026-12-16 社長要望: 着手・実績のあるかけらも、アリを落とせば「実績ごと」新しい人へ付け替えられる。
# ただし「はい／いいえ」で確かめてから（TakeoverConfirmationNeeded）。実績の記録（RawWorklogs / DailyTaskActuals）も
# 新しい人へ移すので、タスクの実績の合計は変わらない（iQUAVIS へ送る実績も変わらない）。付け替えられるのは係長以上
# （采配の権限。一般は自分のアリで未着手の仕事を引き受けるだけ）。計測中・完了・中止は付け替えない。
# 外す（お菓子の外へ離す）ときは、今までどおり未着手だけ（戻す先の人に実績を押しつけない）。
# frontend/src/colony/crewRules.ts に同じ決まりがある（ドラッグ中の手がかりと、返事を待たずに描くため）。

TERMINAL_STATUSES: frozenset[str] = frozenset({"Completion", "Abort"})


@dataclass(frozen=True)
class Piece:
    """お菓子のかけら（末端のタスク）。並びは WBS 順。"""

    Id: str
    AssigneeUserId: str
    Status: str
    ActualMinutes: int = 0
    Timing: bool = False


def piece_movable(piece: Piece) -> bool:
    """采配で担当を動かせるかけら。未着手で、実績が無く、タイマーで計っていないものだけ。"""
    return piece.Status == "NotStart" and piece.ActualMinutes <= 0 and not piece.Timing


def piece_takeable(piece: Piece) -> bool:
    """確かめたうえでなら実績ごと付け替えてよいかけら。終わっていなくて、タイマーで計っていないもの。"""
    return piece.Status not in TERMINAL_STATUSES and not piece.Timing


def can_take_over(role: str | None) -> bool:
    """実績・着手のある仕事を実績ごと付け替えられるのは、采配の権限を持つ係長以上。"""
    return role_rank(role) >= role_rank("chief")


def can_move_ant(role: str | None, *, actor_id: str, member_id: str) -> bool:
    """係長以上は誰のアリでも動かせる。一般は自分のアリだけ（未着手の仕事を自分で引き受ける・戻す）。"""
    return role_rank(role) >= role_rank("chief") or actor_id == member_id


def home_of(member_id: str, candidates: Iterable[str | None], active_ids: set[str]) -> str | None:
    """外した仕事を戻す人。候補（お菓子を置いた人 → エリアの担当 → 操作した人）のうち、本人でない最初の在籍者。"""
    for candidate in candidates:
        if candidate and candidate != member_id and candidate in active_ids:
            return candidate
    return None


def pieces_to_take(
    pieces: list[Piece],
    *,
    member_id: str,
    pool_id: str | None,
    active_ids: set[str],
    take_over: bool = False,
) -> tuple[list[Piece], str | None]:
    """アリをお菓子へ落としたとき、その人に渡すかけら。渡せなければ理由のコードを返す。

    - 残りのかけらが1つ（割っていない）なら、それを渡す（前の担当から替わる）。
    - 2つ以上なら、まだ誰にも渡していないかけら（戻す人 pool_id か、外したメンバーが持っている）を全部渡す。
    - 全部渡し済みなら、いちばん多く（2つ以上）持っている人から1つ（その人の WBS 順で最後のもの）を分けてもらう。
    take_over = 着手・実績のあるかけらも候補に入れる（実績ごと付け替え。呼ぶ側が確認を取る）。
    理由のコード: finished = 食べ終わっている / already = もう全部その人の担当 /
    locked = 残り1つが渡せない / none = 渡せるかけらが無い / full = みんな1つずつ持っている
    """
    open_pieces = [piece for piece in pieces if piece.Status not in TERMINAL_STATUSES]
    if not open_pieces:
        return [], "finished"
    candidates = [piece for piece in open_pieces if piece.AssigneeUserId != member_id]
    if not candidates:
        return [], "already"
    movable = [piece for piece in candidates if (piece_takeable if take_over else piece_movable)(piece)]
    if len(open_pieces) == 1:
        return (movable, None) if movable else ([], "locked")
    if not movable:
        return [], "none"
    unclaimed = [
        piece for piece in movable if piece.AssigneeUserId == pool_id or piece.AssigneeUserId not in active_ids
    ]
    if unclaimed:
        return unclaimed, None
    held: dict[str, list[Piece]] = {}
    for piece in movable:
        held.setdefault(piece.AssigneeUserId, []).append(piece)
    order = {piece.Id: index for index, piece in enumerate(pieces)}
    # いちばん多く持っている人。同じ数なら、最後のかけらが WBS で後ろにある人。
    busiest = max(held.values(), key=lambda own: (len(own), order[own[-1].Id]))
    if len(busiest) < 2:
        return [], "full"
    # 実績ごと付け替えるときも、その人の未着手のかけらがあればそちらを分ける（確認を出さずに済む方）。
    plain = [piece for piece in busiest if piece_movable(piece)]
    return [(plain or busiest)[-1]], None


def pieces_to_take_or_over(
    pieces: list[Piece], *, member_id: str, pool_id: str | None, active_ids: set[str]
) -> tuple[list[Piece], str | None]:
    """まず未着手だけで渡すかけらを決め、渡せなければ着手・実績のあるかけらも入れて決め直す。

    返したかけらに piece_movable でないもの（着手・実績あり）が混じっていれば、呼ぶ側が実績ごと付け替えてよいか確かめる。
    """
    chosen, reason = pieces_to_take(pieces, member_id=member_id, pool_id=pool_id, active_ids=active_ids)
    if reason in ("locked", "none", "full"):
        return pieces_to_take(pieces, member_id=member_id, pool_id=pool_id, active_ids=active_ids, take_over=True)
    return chosen, reason


def takeover_question(label: str, member_name: str, worked: list[Piece], name_of) -> str:
    """実績ごと付け替える前に聞く文。frontend/src/colony/crewRules.ts の takeoverQuestion と同じ文面。"""
    minutes: dict[str, int] = {}
    for piece in worked:
        minutes[piece.AssigneeUserId] = minutes.get(piece.AssigneeUserId, 0) + max(0, piece.ActualMinutes)
    parts = [
        f"{name_of(user_id)}の実績{total}分" if total > 0 else f"{name_of(user_id)}の着手済みの仕事"
        for user_id, total in minutes.items()
    ]
    return f"{label}には{'と'.join(parts)}があります。実績ごと{member_name}に付け替えますか？"


def pieces_to_release(pieces: list[Piece], *, member_id: str) -> tuple[list[Piece], int, str | None]:
    """お菓子のまわりのアリを外へ離したとき、その人から外すかけらと、着手済みで残すかけらの数。

    理由のコード: nothing = そのお菓子に担当が無い / locked = 着手済みなどで外せるものが無い
    """
    mine = [piece for piece in pieces if piece.AssigneeUserId == member_id and piece.Status not in TERMINAL_STATUSES]
    if not mine:
        return [], 0, "nothing"
    movable = [piece for piece in mine if piece_movable(piece)]
    if not movable:
        return [], len(mine), "locked"
    return movable, len(mine) - len(movable), None


# ---- お菓子を消す（2026-12-10 社長要望: 置いたけれどやっぱり要らないとき） ----
# 消すのは「まだ何も起きていない」お菓子だけ。着手・完了・実績・タイマーの記録があるもの、iQUAVIS とつながるものは
# 消さずに中止にしてもらう（記録や成果・iQUAVIS 側の行と食い違わないように）。消すとそのお菓子のかけらも全部消える。


@dataclass(frozen=True)
class DeletionItem:
    """消そうとしているお菓子（とその下のかけら）の1つ。"""

    Name: str
    Status: str
    ActualMinutes: int = 0
    Linked: bool = False  # iQUAVIS とつながっている
    Records: bool = False  # タイマー・実績の記録がある
    Timing: bool = False  # いまタイマーで計っている


def can_delete_sweet(role: str | None, *, actor_id: str, creator_ids: Iterable[str | None]) -> bool:
    """お菓子を消せるのは、それを置いた（割った）本人と、エリアを編集できる課長以上。"""
    return role_rank(role) >= role_rank("manager") or actor_id in {c for c in creator_ids if c}


def deletion_problem(label: str, items: list[DeletionItem]) -> str | None:
    """消せない理由。消せるなら None。label は「」でくくったお菓子の名前。"""
    if any(item.Linked for item in items):
        return f"{label}は iQUAVIS とつながっているので消せません。やめるときは中止にしてください"
    if any(item.Timing for item in items):
        return f"{label}はタイマーで計っている仕事があるので消せません。タイマーを止めてから中止にしてください"
    if any(item.Status == "Completion" for item in items):
        return f"{label}には完了した仕事があるので消せません（成果として残します）。やめるときは中止にしてください"
    if any(item.Status == "DuringStart" or item.ActualMinutes > 0 or item.Records for item in items):
        return f"{label}には着手した・実績のある仕事があるので消せません。やめるときは中止にしてください"
    return None


def area_deletion_problem(label: str, *, has_sweets: bool, item: DeletionItem) -> str | None:
    """エリア（一番上のタスク）を消せない理由。消せるなら None（2026-12-22 社長要望: 編集中のエリアを Delete で消す）。

    消せるのは、中にお菓子の無い空のエリアだけ。うっかり引いたエリアを片付けるための機能で、
    中身ごと消すと「元に戻す」で中のお菓子まで作り直せないため。エリア自体の決まりはお菓子と同じ。
    """
    if has_sweets:
        return f"{label}にはお菓子があるので消せません。先にお菓子を消すか、エリアを完了・中止にしてください"
    return deletion_problem(label, [item])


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
