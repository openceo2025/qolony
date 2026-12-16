"""采配（アリをつかんでお菓子へ運ぶ・外す）の決まり。2026-12-08 社長要望。"""

from __future__ import annotations

from app.tms_core.domain.colony import (
    Piece,
    can_move_ant,
    can_take_over,
    home_of,
    piece_movable,
    piece_takeable,
    pieces_to_release,
    pieces_to_take,
    pieces_to_take_or_over,
    takeover_question,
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


# ---- 実績ごと付け替える（2026-12-16 社長要望）----


def test_started_or_worked_pieces_can_be_taken_over_but_not_timed_or_finished_ones() -> None:
    assert piece_takeable(piece("x", "a", "DuringStart", actual=90))
    assert piece_takeable(piece("x", "a", actual=30))
    assert not piece_takeable(piece("x", "a", "DuringStart", timing=True))
    assert not piece_takeable(piece("x", "a", "Completion"))
    assert not piece_takeable(piece("x", "a", "Abort"))
    assert can_take_over("chief") and can_take_over("president")
    assert not can_take_over("member")


def test_a_worked_sweet_is_offered_for_take_over_instead_of_refused() -> None:
    worked = [piece("r", "a", "DuringStart", actual=90)]
    taken, reason = pieces_to_take_or_over(worked, member_id="b", pool_id="boss", active_ids=ACTIVE)
    assert reason is None and ids(taken) == ["r"]
    # 計測中は付け替えない。
    _, reason = pieces_to_take_or_over(
        [piece("r", "a", "DuringStart", timing=True)], member_id="b", pool_id="boss", active_ids=ACTIVE
    )
    assert reason == "locked"


def test_not_started_pieces_are_still_handed_out_first_without_asking() -> None:
    pieces = [piece("1", "boss", "DuringStart", actual=30), piece("2", "boss")]
    taken, reason = pieces_to_take_or_over(pieces, member_id="b", pool_id="boss", active_ids=ACTIVE)
    assert reason is None and ids(taken) == ["2"]
    # 未着手が無いときだけ、着手済みも入れて決め直す。持っている人が2つ以上なら、その人の未着手を先に分ける。
    pieces = [piece("1", "a", "DuringStart", actual=30), piece("2", "b", "DuringStart")]
    taken, reason = pieces_to_take_or_over(pieces, member_id="c", pool_id="boss", active_ids=ACTIVE)
    assert reason == "full"
    pieces = [piece("1", "a"), piece("2", "a", "DuringStart", actual=10), piece("3", "b", "DuringStart")]
    taken, reason = pieces_to_take(pieces, member_id="c", pool_id="boss", active_ids=ACTIVE, take_over=True)
    assert reason is None and ids(taken) == ["1"]


def test_take_over_question_names_who_loses_how_many_minutes() -> None:
    names = {"a": "山田", "b": "鈴木"}.get
    text = takeover_question("「設計」", "中村", [piece("1", "a", "DuringStart", actual=90)], names)
    assert text == "「設計」には山田の実績90分があります。実績ごと中村に付け替えますか？"
    text = takeover_question(
        "「設計」", "中村", [piece("1", "a", actual=30), piece("2", "a", actual=15), piece("3", "b", "DuringStart")], names
    )
    assert text == "「設計」には山田の実績45分と鈴木の着手済みの仕事があります。実績ごと中村に付け替えますか？"
