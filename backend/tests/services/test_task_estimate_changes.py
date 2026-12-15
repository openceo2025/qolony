"""見積を直したら記録に残す（2026-12-15 社長決定「置いた人が付け、本人も直せる。直したら記録に残す」）。"""

from __future__ import annotations

from datetime import date, timedelta
from types import SimpleNamespace

import pytest

from app import main
from app.tms_core.services.core import UserInputError

from tests.services.test_task_leaf_constraints import _build_service


def test_assignee_edit_records_who_when_and_from_what_to_what(tmp_path) -> None:
    service, repository, member_id, _, child_id, _ = _build_service(tmp_path)

    service.set_root_task_assigned_manhour(task_id=child_id, assigned_manhour=420, operator_user_id=member_id)

    changes = service.task_estimate_changes(child_id)
    assert len(changes) == 1
    change = changes[0]
    assert change["ChangedByUserId"] == member_id
    assert change["ChangedByUserName"] == "高橋"
    assert (change["OldMinutes"], change["NewMinutes"]) == (300, 420)
    assert change["Source"] == "edit"
    assert change["ChangedAt"] is not None


def test_same_value_is_not_recorded(tmp_path) -> None:
    service, _, member_id, _, child_id, _ = _build_service(tmp_path)

    service.set_root_task_assigned_manhour(task_id=child_id, assigned_manhour=300, operator_user_id=member_id)

    assert service.task_estimate_changes(child_id) == []


def test_each_change_is_kept_in_order(tmp_path) -> None:
    service, repository, member_id, _, child_id, _ = _build_service(tmp_path)
    top = repository.get_top_manager()
    assert top is not None

    service.set_root_task_assigned_manhour(task_id=child_id, assigned_manhour=420, operator_user_id=member_id)
    service.set_root_task_assigned_manhour(task_id=child_id, assigned_manhour=360, operator_user_id=top.Id)

    changes = service.task_estimate_changes(child_id)
    assert [(c["OldMinutes"], c["NewMinutes"], c["ChangedByUserName"]) for c in changes] == [
        (300, 420, "高橋"),
        (420, 360, "山田"),
    ]


def test_refused_edit_leaves_no_record(tmp_path) -> None:
    service, repository, member_id, _, child_id, _ = _build_service(tmp_path)
    top = repository.get_top_manager()
    assert top is not None
    # 担当を Top Manager に替え、高橋（担当でも Top Manager でもない）に直させる。
    repository.update_task_assignees({child_id: top.Id})

    with pytest.raises(UserInputError):
        service.set_root_task_assigned_manhour(task_id=child_id, assigned_manhour=999, operator_user_id=member_id)

    assert service.task_estimate_changes(child_id) == []
    task = repository.get_task(child_id)
    assert task is not None and task.AssignedManHour == 300


def test_split_view_bulk_edit_records_the_change(tmp_path) -> None:
    service, _, member_id, parent_id, child_id, _ = _build_service(tmp_path)

    result = service.bulk_update_task_fields(
        operator_user_id=member_id,
        parent_task_id=parent_id,
        updates=[
            {
                "task_id": child_id,
                "name": "子タスク",
                "assigned_manhour": 480,
                "memo": "",
                "end_date": (date.today() + timedelta(days=30)).isoformat(),
                "assignee_user_id": member_id,
            }
        ],
    )

    assert result["failed"] == 0
    changes = service.task_estimate_changes(child_id)
    assert [(c["OldMinutes"], c["NewMinutes"], c["Source"], c["ChangedByUserId"]) for c in changes] == [
        (300, 480, "split_view", member_id)
    ]


def test_resplit_records_changed_children_only(tmp_path) -> None:
    service, _, member_id, parent_id, child_id, child2_id = _build_service(tmp_path)
    due = (date.today() + timedelta(days=10)).isoformat()

    service.split_task(
        parent_task_id=parent_id,
        operator_user_id=member_id,
        children=[
            {"ExistingTaskId": child_id, "Name": "子タスク", "AssignedManHour": 240, "ActualManHour": 0, "EndDate": due, "Memo": ""},
            {"ExistingTaskId": child2_id, "Name": "子タスク2", "AssignedManHour": 300, "ActualManHour": 0, "EndDate": due, "Memo": ""},
        ],
    )

    changes = service.task_estimate_changes(child_id)
    assert [(c["OldMinutes"], c["NewMinutes"], c["Source"]) for c in changes] == [(300, 240, "resplit")]
    assert service.task_estimate_changes(child2_id) == []


def test_api_returns_the_changes(tmp_path, monkeypatch) -> None:
    service, repository, member_id, _, child_id, _ = _build_service(tmp_path)
    service.set_root_task_assigned_manhour(task_id=child_id, assigned_manhour=420, operator_user_id=member_id)
    monkeypatch.setattr(main, "get_runtime", lambda: SimpleNamespace(service=service, repository=repository))

    payload = main.get_task_estimate_changes(child_id)

    assert payload["TaskId"] == child_id
    assert len(payload["Changes"]) == 1
    change = payload["Changes"][0]
    assert change["ChangedByUserName"] == "高橋"
    assert (change["OldMinutes"], change["NewMinutes"]) == (300, 420)
    assert isinstance(change["ChangedAt"], str)


def test_unknown_task_is_refused(tmp_path) -> None:
    service, *_ = _build_service(tmp_path)
    with pytest.raises(UserInputError):
        service.task_estimate_changes("no-such-task")
