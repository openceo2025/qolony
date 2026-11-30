from __future__ import annotations

from datetime import date

from app.tms_core.domain.board import count_workdays, spread_minutes, team_subtree, visible_scope, week_start
from app.tms_core.domain.colony import TeamNode

MON = date(2026, 11, 30)


def test_week_start_is_monday() -> None:
    assert week_start(date(2026, 12, 3)) == MON
    assert week_start(MON) == MON
    assert week_start(date(2026, 12, 6)) == MON


def test_count_workdays_skips_weekends_and_weekday_holidays_only() -> None:
    assert count_workdays(MON, date(2026, 12, 4), []) == 5
    assert count_workdays(MON, date(2026, 12, 7), []) == 6
    assert count_workdays(date(2026, 12, 5), date(2026, 12, 6), []) == 0
    # 平日の休日は引き、土曜の休日は二重に引かない
    assert count_workdays(MON, date(2026, 12, 4), [date(2026, 12, 2), date(2026, 12, 5)]) == 4
    assert count_workdays(date(2026, 12, 4), MON, []) == 0


def test_spread_minutes_splits_evenly_over_workdays_and_clips_to_the_window() -> None:
    spread = spread_minutes(600, MON, date(2026, 12, 6), [])
    assert sorted(spread) == [MON, date(2026, 12, 1), date(2026, 12, 2), date(2026, 12, 3), date(2026, 12, 4)]
    assert all(v == 120 for v in spread.values())
    # 窓の外の日は返さないが、1日あたりの量は全体の稼働日で割ったまま
    clipped = spread_minutes(600, MON, date(2026, 12, 4), [], window=(date(2026, 12, 3), date(2026, 12, 31)))
    assert clipped == {date(2026, 12, 3): 120, date(2026, 12, 4): 120}
    # 休日は割り振らない
    assert date(2026, 12, 2) not in spread_minutes(400, MON, date(2026, 12, 4), [date(2026, 12, 2)])


def test_spread_minutes_puts_weekend_only_work_on_the_last_day() -> None:
    assert spread_minutes(90, date(2026, 12, 5), date(2026, 12, 6), []) == {date(2026, 12, 6): 90}
    assert spread_minutes(0, MON, MON, []) == {}
    assert spread_minutes(-5, MON, MON, []) == {}


TEAMS = [
    TeamNode(Id="sales", ParentTeamId=None, LeaderUserId="boss"),
    TeamNode(Id="sales-1", ParentTeamId="sales", LeaderUserId="chief"),
    TeamNode(Id="dev", ParentTeamId=None, LeaderUserId=None),
]
MEMBERS = {"sales": {"boss", "a"}, "sales-1": {"chief", "b"}, "dev": {"c", "d"}}
EVERYONE = ["top", "boss", "chief", "a", "b", "c", "d"]


def test_team_subtree_includes_children() -> None:
    assert team_subtree(["sales"], TEAMS) == {"sales", "sales-1"}
    assert team_subtree([], TEAMS) == set()


def test_visible_scope_follows_the_role() -> None:
    people, rooms = visible_scope(viewer_id="top", role="president", teams=TEAMS, members_by_team=MEMBERS, all_user_ids=EVERYONE)
    assert people == set(EVERYONE) and rooms == {"sales", "sales-1", "dev"}

    # 課長: 自分の部屋とその下
    people, rooms = visible_scope(viewer_id="boss", role="manager", teams=TEAMS, members_by_team=MEMBERS, all_user_ids=EVERYONE)
    assert rooms == {"sales", "sales-1"}
    assert people == {"boss", "a", "chief", "b"}

    # 係長: 自分が主の部屋とその下だけ（上の部屋の人は見えない）
    people, rooms = visible_scope(viewer_id="chief", role="chief", teams=TEAMS, members_by_team=MEMBERS, all_user_ids=EVERYONE)
    assert rooms == {"sales-1"}
    assert people == {"chief", "b"}

    # 一般: 自分だけ
    people, rooms = visible_scope(viewer_id="c", role="member", teams=TEAMS, members_by_team=MEMBERS, all_user_ids=EVERYONE)
    assert people == {"c"} and rooms == set()
