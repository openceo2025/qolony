"""管理ボード（/board）で使う純粋関数。週ごとの割り振りと、人の数字を見せる範囲。

DB には触らない。数え方の決まりはここに寄せてテストで守る。
"""

from __future__ import annotations

from bisect import bisect_left, bisect_right
from collections.abc import Iterable, Sequence
from datetime import date, timedelta

from app.tms_core.domain.colony import TeamNode, led_subtree


def week_start(day: date) -> date:
    """その日を含む週の月曜。"""
    return day - timedelta(days=day.weekday())


def count_workdays(start: date, end: date, holidays: Sequence[date]) -> int:
    """start〜end（両端を含む）の稼働日の数。土日と休日を除く。holidays は昇順。

    1.1万件のタスクで日を1日ずつ数えると秒単位かかるので、週の数で数えて休日だけ二分探索で引く。
    """
    if end < start:
        return 0
    days = (end - start).days + 1
    weeks, extra = divmod(days, 7)
    count = weeks * 5
    for offset in range(extra):
        if (start + timedelta(days=weeks * 7 + offset)).weekday() < 5:
            count += 1
    lo, hi = bisect_left(holidays, start), bisect_right(holidays, end)
    return count - sum(1 for day in holidays[lo:hi] if day.weekday() < 5)


def spread_minutes(
    total: float,
    start: date,
    end: date,
    holidays: Sequence[date],
    window: tuple[date, date] | None = None,
) -> dict[date, float]:
    """total 分を start〜end（両端を含む）の稼働日へ均等に割り、window の中の日だけ返す。

    タイマーの記録が無い実績（iQUAVIS から来た実績など）は、いつ働いたかが分からない。
    着手日から完了日までに均して数える。稼働日が1日も無いときは end の日にまとめる。
    holidays は昇順。
    """
    if total <= 0:
        return {}
    if end < start:
        end = start
    inside = (lambda day: window[0] <= day <= window[1]) if window else (lambda day: True)
    workdays = count_workdays(start, end, holidays)
    if workdays == 0:
        return {end: float(total)} if inside(end) else {}
    share = total / workdays
    lo, hi = (max(start, window[0]), min(end, window[1])) if window else (start, end)
    off = set(holidays[bisect_left(holidays, lo) : bisect_right(holidays, hi)])
    result: dict[date, float] = {}
    day = lo
    while day <= hi:
        if day.weekday() < 5 and day not in off:
            result[day] = share
        day += timedelta(days=1)
    return result


def add_by_week(target: dict[date, float], by_day: dict[date, float]) -> None:
    """日ごとの分を週（月曜）ごとへ足し込む。"""
    for day, minutes in by_day.items():
        key = week_start(day)
        target[key] = target.get(key, 0.0) + minutes


def team_subtree(team_ids: Iterable[str], teams: Iterable[TeamNode]) -> set[str]:
    """部屋と、その下の部屋すべて。"""
    team_list = list(teams)
    children: dict[str | None, list[str]] = {}
    for team in team_list:
        children.setdefault(team.ParentTeamId, []).append(team.Id)
    result: set[str] = set()
    stack = list(team_ids)
    while stack:
        current = stack.pop()
        if current in result:
            continue
        result.add(current)
        stack.extend(children.get(current, []))
    return result


def visible_scope(
    *,
    viewer_id: str,
    role: str,
    teams: Iterable[TeamNode],
    members_by_team: dict[str, set[str]],
    all_user_ids: Iterable[str],
) -> tuple[set[str], set[str]]:
    """人の数字（稼働・残業・成果）を見せる範囲。(見せる人, 見せる部屋) を返す。

    2026-11-30 の決定（試作をそのまま採用）:
    - 社長は全員。
    - 課長・係長は、自分が入っている部屋とその下の部屋、自分が主の部屋の下の人。
    - 一般は自分だけ。
    仕事（タスク）の進み具合は WBS と同じく誰でも見られるので、ここでは絞らない。
    """
    team_list = list(teams)
    if role == "president":
        return set(all_user_ids), {team.Id for team in team_list}
    if role not in {"manager", "chief"}:
        return {viewer_id}, set()
    own = {team_id for team_id, members in members_by_team.items() if viewer_id in members}
    rooms = team_subtree(own, team_list) | led_subtree(viewer_id, team_list)
    people = {viewer_id}
    for team_id in rooms:
        people |= members_by_team.get(team_id, set())
    return people, rooms
