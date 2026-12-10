from __future__ import annotations

from app.tms_core.domain.colony import (
    SWEET_LABELS,
    DeletionItem,
    can_delete_sweet,
    can_place_sweet,
    deletion_problem,
    max_sweet_size,
)


def test_sizes_ladder_up_by_role_and_only_the_president_places_the_big_four() -> None:
    assert [max_sweet_size(role) for role in ("member", "chief", "manager", "president")] == [0, 1, 2, 7]
    assert can_place_sweet("president", 7) and not can_place_sweet("president", 8)
    assert not can_place_sweet("manager", 3) and can_place_sweet("manager", 2)
    assert [SWEET_LABELS[size] for size in range(4, 8)] == ["ロールケーキ", "ホールケーキ", "スイカ", "お菓子の家"]


def test_placer_or_manager_may_delete() -> None:
    assert can_delete_sweet("member", actor_id="me", creator_ids=["me"])
    assert can_delete_sweet("member", actor_id="me", creator_ids=["boss", "me"])
    assert not can_delete_sweet("chief", actor_id="me", creator_ids=["boss", None])
    assert can_delete_sweet("manager", actor_id="me", creator_ids=["boss"])


def test_only_untouched_work_is_deleted() -> None:
    fresh = DeletionItem(Name="a", Status="NotStart")
    assert deletion_problem("「a」", [fresh, DeletionItem(Name="b", Status="Abort")]) is None
    assert "iQUAVIS" in deletion_problem("「a」", [fresh, DeletionItem(Name="b", Status="NotStart", Linked=True)])
    assert "タイマー" in deletion_problem("「a」", [DeletionItem(Name="b", Status="NotStart", Timing=True)])
    assert "完了" in deletion_problem("「a」", [DeletionItem(Name="b", Status="Completion")])
    assert "着手" in deletion_problem("「a」", [DeletionItem(Name="b", Status="DuringStart")])
    assert "実績" in deletion_problem("「a」", [DeletionItem(Name="b", Status="NotStart", ActualMinutes=30)])
    assert "実績" in deletion_problem("「a」", [DeletionItem(Name="b", Status="Abort", Records=True)])
