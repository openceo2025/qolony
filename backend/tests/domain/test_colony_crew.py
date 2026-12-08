"""采配（アリをつかんでお菓子へ運ぶ・外す）の決まり。2026-12-08 社長要望。"""

from __future__ import annotations

from app.tms_core.domain.colony import (
    Piece,
    can_move_ant,
    home_of,
    piece_movable,
    pieces_to_release,
    pieces_to_take,
)

ACTIVE = {"boss", "a", "b", "c", "me"}


def piece(id_: str, who: str, status: str = "NotStart", actual: int = 0, timing: bool = False) -> Piece:
    return Piece(Id=id_, AssigneeUserId=who, Status=status, ActualMinutes=actual, Timing=timing)


def ids(pieces: list[Piece]) -> list[str]:
    return [p.Id for p in pieces]


def test_only_not_started_pieces_without_actuals_or_timers_move() -> None:
    assert piece_movable(piece("x", "a"))
    assert not piece_movable(piece("x", "a", "DuringStart"))
    assert not piece_movable(piece("x", "a", "Completion"))
    assert not piece_movable(piece("x", "a", actual=30))
    assert not piece_movable(piece("x", "a", timing=True))


def test_chiefs_and_up_move_anyone_members_only_themselves() -> None:
    assert can_move_ant("chief", actor_id="me", member_id="a")
    assert can_move_ant("president", actor_id="me", member_id="a")
    assert not can_move_ant("member", actor_id="me", member_id="a")
    assert can_move_ant("member", actor_id="me", member_id="me")


def test_home_skips_the_released_person_and_people_who_left() -> None:
    assert home_of("a", ["boss", "b", "me"], ACTIVE) == "boss"
    assert home_of("boss", ["boss", "b", "me"], ACTIVE) == "b"
    assert home_of("a", ["gone", "a", "me"], ACTIVE) == "me"
    assert home_of("me", ["me", None, "me"], ACTIVE) is None


def test_unsplit_sweet_goes_straight_to_the_dropped_ant() -> None:
    taken, reason = pieces_to_take([piece("r", "a")], member_id="b", pool_id="boss", active_ids=ACTIVE)
    assert reason is None and ids(taken) == ["r"]
    _, reason = pieces_to_take([piece("r", "b")], member_id="b", pool_id="boss", active_ids=ACTIVE)
    assert reason == "already"
    _, reason = pieces_to_take([piece("r", "a", "DuringStart")], member_id="b", pool_id="boss", active_ids=ACTIVE)
    assert reason == "locked"
    _, reason = pieces_to_take([piece("r", "a", "Completion")], member_id="b", pool_id="boss", active_ids=ACTIVE)
    assert reason == "finished"


def test_one_piece_left_is_handed_over_like_an_unsplit_sweet() -> None:
    pieces = [piece("1", "a", "Completion"), piece("2", "a")]
    taken, reason = pieces_to_take(pieces, member_id="b", pool_id="boss", active_ids=ACTIVE)
    assert reason is None and ids(taken) == ["2"]


def test_split_sweet_gives_every_piece_nobody_has_taken_yet() -> None:
    # 置いた人（boss）と、外したメンバー（gone）が持っている未着手のかけらは「まだ誰にも渡していない」。
    pieces = [
        piece("1", "boss"),
        piece("2", "a"),
        piece("3", "gone"),
        piece("4", "boss", "DuringStart"),
        piece("5", "boss", "Completion"),
    ]
    taken, reason = pieces_to_take(pieces, member_id="b", pool_id="boss", active_ids=ACTIVE)
    assert reason is None and ids(taken) == ["1", "3"]


def test_when_everything_is_handed_out_the_busiest_holder_shares_their_last_piece() -> None:
    pieces = [piece("1", "a"), piece("2", "a"), piece("3", "b"), piece("4", "a")]
    taken, reason = pieces_to_take(pieces, member_id="c", pool_id="boss", active_ids=ACTIVE)
    assert reason is None and ids(taken) == ["4"]
    # 同じ数なら、最後のかけらが WBS で後ろにある人から。
    pieces = [piece("1", "a"), piece("2", "b"), piece("3", "a"), piece("4", "b")]
    taken, _ = pieces_to_take(pieces, member_id="c", pool_id="boss", active_ids=ACTIVE)
    assert ids(taken) == ["4"]


def test_nobody_loses_their_only_piece_to_a_new_ant() -> None:
    pieces = [piece("1", "a"), piece("2", "b")]
    _, reason = pieces_to_take(pieces, member_id="c", pool_id="boss", active_ids=ACTIVE)
    assert reason == "full"
    pieces = [piece("1", "a", "DuringStart"), piece("2", "b", "DuringStart")]
    _, reason = pieces_to_take(pieces, member_id="c", pool_id="boss", active_ids=ACTIVE)
    assert reason == "none"


def test_release_keeps_started_pieces_with_the_person() -> None:
    pieces = [piece("1", "a"), piece("2", "a", "DuringStart"), piece("3", "b"), piece("4", "a", "Completion")]
    released, kept, reason = pieces_to_release(pieces, member_id="a")
    assert reason is None and ids(released) == ["1"] and kept == 1
    _, kept, reason = pieces_to_release([piece("1", "a", "DuringStart")], member_id="a")
    assert reason == "locked" and kept == 1
    _, _, reason = pieces_to_release([piece("1", "b")], member_id="a")
    assert reason == "nothing"
