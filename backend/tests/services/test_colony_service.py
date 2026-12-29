from __future__ import annotations

from datetime import date, datetime

import pytest

from app.tms_core.db.models import DailyTaskActual, IQuavisSyncJob, RawWorklog, Task, TimerSession
from app.tms_core.db.repository import NewTaskInput
from app.tms_core.domain.colony import ColonyPermissionError, TakeoverConfirmationNeeded
from app.tms_core.services.colony import ColonyService, FrameInput, Keep, SpotInput
from app.tms_core.services.core import UserInputError

from tests.services.test_rankings import _build_service, _create_task


def _colony(tmp_path):
    service, repository, ids = _build_service(tmp_path)
    colony = ColonyService(repository=repository, tms=service)
    return colony, service, repository, ids


def test_top_manager_is_president_and_others_start_as_members(tmp_path) -> None:
    colony, _, _, ids = _colony(tmp_path)
    org = colony.get_org(ids["worker"])
    assert org["Roles"][ids["top"]] == "president"
    assert org["Roles"][ids["worker"]] == "member"
    assert org["Permissions"]["MaxSweetSize"] == 0
    assert org["Permissions"]["WritePolicy"] is False


def test_manager_edits_only_rooms_below_the_room_they_lead(tmp_path) -> None:
    colony, _, _, ids = _colony(tmp_path)
    colony.set_role(ids["top"], ids["mentor"], "manager")
    sales = colony.dig_room(ids["top"], parent_team_id=None, name="営業課", emblem="leaf")
    other = colony.dig_room(ids["top"], parent_team_id=None, name="開発課", emblem=None)
    colony.update_room(ids["top"], sales, leader_user_id=ids["mentor"])

    # 課長は自分が主の部屋の下に掘れるが、社長室の真下や他の課には掘れない。
    sub = colony.dig_room(ids["mentor"], parent_team_id=sales, name="営業一係", emblem=None)
    with pytest.raises(ColonyPermissionError):
        colony.dig_room(ids["mentor"], parent_team_id=None, name="勝手な課", emblem=None)
    with pytest.raises(ColonyPermissionError):
        colony.join(ids["mentor"], other, ids["worker"])

    # 所属は掛け持ちできる。
    colony.join(ids["mentor"], sales, ids["worker"])
    colony.join(ids["mentor"], sub, ids["worker"])
    org = colony.get_org(ids["mentor"])
    rooms = {team["Id"]: team for team in org["Teams"]}
    assert ids["worker"] in rooms[sales]["MemberIds"]
    assert ids["worker"] in rooms[sub]["MemberIds"]
    assert ids["mentor"] in rooms[sales]["MemberIds"]  # 主は自動でメンバーになる
    assert set(org["Permissions"]["EditableTeamIds"]) == {sales, sub}

    # 課長は係長を決められる。係長は下の部屋の主になれる。
    colony.set_role(ids["mentor"], ids["worker"], "chief")
    colony.update_room(ids["mentor"], sub, leader_user_id=ids["worker"])
    with pytest.raises(ColonyPermissionError):
        colony.set_role(ids["mentor"], ids["worker"], "manager")
    with pytest.raises(ColonyPermissionError):
        # 自分が主の部屋そのものの主替えは社長が決める。
        colony.update_room(ids["mentor"], sales, leader_user_id=ids["worker"])

    colony.leave(ids["mentor"], sales, ids["worker"])
    rooms = {team["Id"]: team for team in colony.get_org(ids["top"])["Teams"]}
    assert ids["worker"] not in rooms[sales]["MemberIds"]
    assert ids["worker"] in rooms[sub]["MemberIds"]


def test_leader_must_be_manager_or_chief_and_rooms_fill_bottom_up(tmp_path) -> None:
    colony, _, _, ids = _colony(tmp_path)
    room = colony.dig_room(ids["top"], parent_team_id=None, name="品質課", emblem=None)
    child = colony.dig_room(ids["top"], parent_team_id=room, name="検査係", emblem=None)
    with pytest.raises(UserInputError):
        colony.update_room(ids["top"], room, leader_user_id=ids["worker"])
    with pytest.raises(UserInputError):
        colony.fill_room(ids["top"], room)
    with pytest.raises(UserInputError):
        colony.update_room(ids["top"], room, parent_team_id=child)
    colony.fill_room(ids["top"], child)
    colony.fill_room(ids["top"], room)
    assert colony.get_org(ids["top"])["Teams"] == []


def test_dropping_role_clears_rooms_led_by_that_person(tmp_path) -> None:
    colony, _, _, ids = _colony(tmp_path)
    colony.set_role(ids["top"], ids["mentor"], "chief")
    room = colony.dig_room(ids["top"], parent_team_id=None, name="教育係", emblem=None)
    colony.update_room(ids["top"], room, leader_user_id=ids["mentor"])
    colony.set_role(ids["top"], ids["mentor"], "member")
    team = next(t for t in colony.get_org(ids["top"])["Teams"] if t["Id"] == room)
    assert team["LeaderUserId"] is None


def test_policy_is_president_only(tmp_path) -> None:
    colony, _, _, ids = _colony(tmp_path)
    with pytest.raises(ColonyPermissionError):
        colony.write_policy(ids["worker"], kind="text", text="お客様第一", x=0, y=0, size=1, points=[])
    policy = colony.write_policy(ids["top"], kind="text", text="お客様第一", x=10, y=-20, size=2, points=[])
    colony.write_policy(ids["top"], kind="line", text="", x=0, y=0, size=1, points=[[0, 0], [100, 40]])
    org = colony.get_org(ids["worker"])
    assert sorted(p["Text"] for p in org["Policies"]) == ["", "お客様第一"]
    with pytest.raises(ColonyPermissionError):
        colony.erase_policies(ids["worker"], [policy])
    colony.erase_policy(ids["top"], policy)
    assert len(colony.get_org(ids["top"])["Policies"]) == 1


def test_erased_policy_stays_as_a_record_and_cannot_be_erased_or_moved_twice(tmp_path) -> None:
    colony, _, repository, ids = _colony(tmp_path)
    policy = colony.write_policy(ids["top"], kind="text", text="お客様第一", x=0, y=0, size=1, points=[])
    assert colony.erase_policies(ids["top"], [policy]) == 1
    # もう消えているものは数えない（2人が同時にこすっても、2回目は何もしない）。
    assert colony.erase_policies(ids["top"], [policy, "no-such-policy"]) == 0
    with pytest.raises(UserInputError):
        colony.erase_policies(ids["top"], [])
    with pytest.raises(UserInputError, match="500"):
        colony.erase_policies(ids["top"], [str(i) for i in range(501)])
    with pytest.raises(ValueError):
        colony.move_policy(ids["top"], policy, text="書き直し", x=None, y=None)

    # 行は残り、誰がいつ消したかが分かる。
    [record] = colony.erased_policies()
    assert record["Id"] == policy
    assert record["Text"] == "お客様第一"
    assert record["ErasedByUserId"] == ids["top"]
    assert record["ErasedByName"]
    assert record["ErasedAt"]
    assert repository.list_colony_policies() == []


def test_sweet_size_is_capped_by_role_and_area_needs_manager(tmp_path) -> None:
    colony, _, repository, ids = _colony(tmp_path)
    area_id, _ = colony.create_area(ids["top"], name="新規事業", end_date=date(2026, 12, 1))
    with pytest.raises(ColonyPermissionError):
        colony.create_area(ids["worker"], name="勝手なエリア", end_date=date(2026, 12, 1))
    with pytest.raises(ColonyPermissionError):
        colony.drop_sweet(
            ids["worker"], area_task_id=area_id, name="大きな仕事", size=1, assigned_minutes=60, end_date=date(2026, 11, 30)
        )
    crumb, _ = colony.drop_sweet(
        ids["worker"], area_task_id=area_id, name="見積を確認", size=0, assigned_minutes=60, end_date=date(2026, 11, 30)
    )
    task = repository.get_task(crumb)
    assert task is not None and task.ColonySize == 0 and task.ParentTaskId == area_id
    assert task.AssigneeUserId == ids["worker"]

    colony.set_role(ids["top"], ids["mentor"], "manager")
    colony.create_area(ids["mentor"], name="課長のエリア", end_date=date(2026, 12, 1))
    candy, _ = colony.drop_sweet(
        ids["mentor"], area_task_id=area_id, name="中くらいの仕事", size=2, assigned_minutes=120, end_date=date(2026, 11, 30)
    )
    assert repository.get_task(candy).ColonySize == 2


def test_assignment_rights(tmp_path) -> None:
    colony, _, repository, ids = _colony(tmp_path)
    area_id, _ = colony.create_area(ids["top"], name="エリア", end_date=date(2026, 12, 1))
    task_id, _ = colony.drop_sweet(
        ids["top"], area_task_id=area_id, name="仕事", size=0, assigned_minutes=60, end_date=date(2026, 11, 30)
    )
    # 一般は他人に割り振れないが、未着手の仕事は自分で引き受けられる。
    with pytest.raises(ColonyPermissionError):
        colony.assign(ids["worker"], task_id, ids["other"])
    colony.assign(ids["worker"], task_id, ids["worker"])
    assert repository.get_task(task_id).AssigneeUserId == ids["worker"]
    colony.set_role(ids["top"], ids["mentor"], "chief")
    colony.assign(ids["mentor"], task_id, ids["other"])
    assert repository.get_task(task_id).AssigneeUserId == ids["other"]


def test_area_stays_open_after_all_sweets_are_done_and_takes_new_sweets(tmp_path) -> None:
    colony, service, repository, ids = _colony(tmp_path)
    area_id, _ = colony.create_area(ids["top"], name="エリア", end_date=date(2026, 12, 1))
    first, _ = colony.drop_sweet(
        ids["top"], area_task_id=area_id, name="仕事1", size=0, assigned_minutes=60, end_date=date(2026, 11, 30)
    )
    second, _ = colony.drop_sweet(
        ids["top"], area_task_id=area_id, name="仕事2", size=0, assigned_minutes=60, end_date=date(2026, 11, 30)
    )
    service.complete_task(first)
    service.complete_task(second)

    # 中のお菓子が全部済んでも、エリアは閉じていない。
    area = repository.get_task(area_id)
    assert area is not None and area.Status not in ("Completion", "Abort")

    # だから新しいお菓子をそのまま置ける。
    third, _ = colony.drop_sweet(
        ids["top"], area_task_id=area_id, name="仕事3", size=0, assigned_minutes=60, end_date=date(2026, 11, 30)
    )
    assert repository.get_task(third).ParentTaskId == area_id


def test_explicitly_closed_area_takes_new_sweet_and_reopens(tmp_path) -> None:
    colony, service, repository, ids = _colony(tmp_path)
    area_id, _ = colony.create_area(ids["top"], name="エリア", end_date=date(2026, 12, 1))
    colony.drop_sweet(
        ids["top"], area_task_id=area_id, name="仕事", size=0, assigned_minutes=60, end_date=date(2026, 11, 30)
    )
    service.complete_task(area_id)
    assert repository.get_task(area_id).Status == "Completion"

    # 閉じた（完了の）エリアにも置ける。置いたらエリアは未完了に戻る（2026-12-22 社長要望）。
    later, _ = colony.drop_sweet(
        ids["top"], area_task_id=area_id, name="後から", size=0, assigned_minutes=60, end_date=date(2026, 11, 30)
    )
    assert repository.get_task(later).ParentTaskId == area_id
    assert repository.get_task(area_id).Status not in ("Completion", "Abort")


def test_aborted_area_refuses_new_sweets(tmp_path) -> None:
    colony, service, repository, ids = _colony(tmp_path)
    area_id, _ = colony.create_area(ids["top"], name="エリア", end_date=date(2026, 12, 1))
    repository.update_task_status(area_id, "Abort", 0.0)
    with pytest.raises(UserInputError, match="中止"):
        colony.drop_sweet(
            ids["top"], area_task_id=area_id, name="後から", size=0, assigned_minutes=60, end_date=date(2026, 11, 30)
        )


def test_contributions_follow_ranking_publication_and_sum_teams(tmp_path) -> None:
    colony, _, repository, ids = _colony(tmp_path)
    for user, minutes in (("worker", 600), ("mentor", 300), ("other", 60), ("top", 0)):
        _create_task(
            repository,
            project_id=ids["project"],
            parent_task_id=None,
            name=f"{user}-done",
            assignee_user_id=ids[user],
            creator_user_id=ids["top"],
            start_date=date(2026, 5, 1),
            end_date=date(2026, 5, 30),
            assigned_manhour=minutes or 30,
            actual_manhour=minutes or 30,
            completed_at=datetime(2026, 5, 20, 12, 0) if minutes else None,
        )
    room = colony.dig_room(ids["top"], parent_team_id=None, name="営業課", emblem=None)
    colony.join(ids["top"], room, ids["worker"])
    colony.join(ids["top"], room, ids["other"])

    as_other = colony.contributions(ids["other"], "2026-05")
    assert as_other["Months"] == ["2025-12", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05"]
    people = {p.UserId: p for p in as_other["People"]}
    assert people[ids["worker"]].Visible  # 上位半分は見える
    assert people[ids["other"]].Visible  # 本人はいつでも見える
    assert people[ids["other"]].Months[-1].OutputMinutes == 60
    assert not people[ids["top"]].Visible
    team = as_other["Teams"][0]
    assert team.MemberCount == 2
    assert team.Months[-1].OutputMinutes == 660
    assert team.PerPersonOutputMinutes[-1] == 330.0
    assert as_other["Company"][-1].OutputMinutes == 960

    as_top = colony.contributions(ids["top"], "2026-05")
    assert all(p.Visible for p in as_top["People"])


def test_president_adds_removes_and_restores_members_keeping_their_records(tmp_path) -> None:
    colony, service, repository, ids = _colony(tmp_path)
    room = colony.dig_room(ids["top"], parent_team_id=None, name="営業課", emblem=None)

    new_id = colony.add_member(ids["top"], "  新人 さん ", team_id=room)
    new_user = repository.get_user(new_id)
    assert new_user.IsActive and new_user.Nickname == "新人 さん"
    assert new_id in {m.UserId for m in repository.list_colony_team_members() if m.TeamId == room}
    with pytest.raises(UserInputError):
        colony.add_member(ids["top"], "新人 さん")
    with pytest.raises(UserInputError):
        colony.add_member(ids["top"], "   ")
    with pytest.raises(ColonyPermissionError):
        colony.add_member(ids["worker"], "勝手に")

    # 主を外すと、その部屋は主なしになる。所属とタスクの記録は残る。
    colony.set_role(ids["top"], ids["mentor"], "manager")
    colony.join(ids["top"], room, ids["mentor"])
    colony.update_room(ids["top"], room, leader_user_id=ids["mentor"])
    task = _crumb(colony, ids["top"], _area(colony, ids["top"], "エリア", (400, 0, 400, 300)), (600, 150))
    with repository._session() as session:
        session.get(Task, task).AssigneeUserId = ids["mentor"]
    colony.remove_member(ids["top"], ids["mentor"])
    assert not repository.get_user(ids["mentor"]).IsActive
    assert repository.get_colony_team(room).LeaderUserId is None
    assert ids["mentor"] in {m.UserId for m in repository.list_colony_team_members() if m.TeamId == room}
    assert repository.get_task(task).AssigneeUserId == ids["mentor"]
    org = colony.get_org(ids["top"])
    assert [r["Id"] for r in org["Removed"]] == [ids["mentor"]]
    assert org["Permissions"]["ManageMembers"] is True
    assert colony.get_org(ids["worker"])["Removed"] == []

    # 外したことは覚えておく（起動時のメンバー連携の取り込みで戻さないため）
    assert ids["mentor"] in service._removed_member_ids()
    colony.restore_member(ids["top"], ids["mentor"])
    assert repository.get_user(ids["mentor"]).IsActive
    assert ids["mentor"] not in service._removed_member_ids()

    with pytest.raises(UserInputError):
        colony.remove_member(ids["top"], ids["top"])
    with pytest.raises(ColonyPermissionError):
        colony.remove_member(ids["worker"], ids["other"])


def test_achievements_rank_people_inside_rooms_and_teams_per_person(tmp_path) -> None:
    colony, _, repository, ids = _colony(tmp_path)
    # 見積 / 実績。worker は速さ 200、mentor は 100、other は 100。top は完了なし。
    for user, assigned, actual in (("worker", 600, 300), ("mentor", 300, 300), ("other", 60, 60), ("top", 0, 0)):
        _create_task(
            repository,
            project_id=ids["project"],
            parent_task_id=None,
            name=f"{user}-done",
            assignee_user_id=ids[user],
            creator_user_id=ids["top"],
            start_date=date(2026, 5, 1),
            end_date=date(2026, 5, 30),
            assigned_manhour=assigned or 30,
            actual_manhour=actual or 30,
            completed_at=datetime(2026, 5, 20, 12, 0) if assigned else None,
        )
    sales = colony.dig_room(ids["top"], parent_team_id=None, name="営業課", emblem=None)
    dev = colony.dig_room(ids["top"], parent_team_id=None, name="開発課", emblem=None)
    empty = colony.dig_room(ids["top"], parent_team_id=None, name="空き部屋", emblem=None)
    for uid in (ids["worker"], ids["other"], ids["top"]):
        colony.join(ids["top"], sales, uid)
    colony.join(ids["top"], dev, ids["mentor"])

    as_other = colony.achievements(ids["other"], "2026-05", 1)
    people = {p["UserId"]: p for p in as_other["People"]}
    # 上位半分（worker・mentor）と本人だけ見える。社長（完了なし）は見えない。
    assert people[ids["worker"]]["Values"]["OutputVolume"] == 600
    assert people[ids["other"]]["Values"]["OutputVolume"] == 60
    assert people[ids["other"]]["Ranks"]["OutputVolume"] == 3
    assert people[ids["top"]]["Values"]["OutputVolume"] is None
    assert people[ids["top"]]["Ranks"]["OutputVolume"] is None

    teams = {t["TeamId"]: t for t in as_other["Teams"]}
    assert teams[sales]["Score"].OutputVolume == 660
    assert teams[sales]["Score"].OutputPerPerson == 220.0
    # 合計は営業課が多いが、一人あたりでは開発課（300）が上。
    assert teams[dev]["Ranks"]["OutputVolume"] == 1
    assert teams[sales]["Ranks"]["OutputVolume"] == 2
    assert teams[empty]["Ranks"]["OutputVolume"] is None
    assert as_other["RankedTeamCount"] == 2

    inside = teams[sales]["Members"]["OutputVolume"]
    assert [(e["UserId"], e["Rank"]) for e in inside["Entries"]] == [(ids["worker"], 1), (ids["other"], 2)]
    assert inside["Hidden"] == 1  # 社長の分は名前も値も出さない
    assert as_other["Company"].OutputVolume == 960

    as_top = colony.achievements(ids["top"], "2026-05", 1)
    sales_inside = {t["TeamId"]: t for t in as_top["Teams"]}[sales]["Members"]["OutputVolume"]
    assert sales_inside["Hidden"] == 0
    assert [e["Rank"] for e in sales_inside["Entries"]] == [1, 2, 3]
    assert all(p["Values"]["WorkSpeed"] is not None for p in as_top["People"])

    with pytest.raises(UserInputError):
        colony.achievements(ids["other"], "2026-05", 2)


# ---- 巣の外の置き場所（2026-11-28）----

DUE = date(2026, 12, 1)


def _placement(colony: ColonyService, viewer: str, task_id: str) -> dict | None:
    return colony.get_org(viewer)["Placements"].get(task_id)


def _area(colony: ColonyService, actor: str, name: str, frame: tuple[float, float, float, float]) -> str:
    area_id, _ = colony.create_area(actor, name=name, end_date=DUE, frame=frame)
    return area_id


def _crumb(colony: ColonyService, actor: str, area_id: str, spot: tuple[float, float], size: int = 0) -> str:
    task_id, _ = colony.drop_sweet(
        actor, area_task_id=area_id, name="仕事", size=size, assigned_minutes=60, end_date=DUE, spot=spot
    )
    return task_id


def test_area_is_placed_where_it_was_drawn_and_never_overlaps(tmp_path) -> None:
    colony, _, _, ids = _colony(tmp_path)
    area = _area(colony, ids["top"], "新規事業", (400, 0, 400, 300))
    assert _placement(colony, ids["worker"], area) == {"X": 400, "Y": 0, "W": 400, "H": 300}

    with pytest.raises(UserInputError, match="重なります"):
        colony.create_area(ids["top"], name="重なる", end_date=DUE, frame=(500, 100, 400, 300))
    with pytest.raises(UserInputError, match="巣の入口"):
        colony.create_area(ids["top"], name="巣の上", end_date=DUE, frame=(-100, -50, 400, 300))
    with pytest.raises(UserInputError, match="広さ"):
        colony.create_area(ids["top"], name="狭すぎる", end_date=DUE, frame=(1000, 0, 300, 100))
    # 辺が接するだけなら隣に並べられる。
    _area(colony, ids["top"], "となり", (800, 0, 400, 300))


def test_sweet_stays_where_it_was_dropped_and_only_inside_its_area(tmp_path) -> None:
    colony, service, repository, ids = _colony(tmp_path)
    area = _area(colony, ids["top"], "新規事業", (400, 0, 400, 300))
    crumb = _crumb(colony, ids["worker"], area, (500, 150))
    assert _placement(colony, ids["worker"], crumb) == {"X": 500, "Y": 150, "W": None, "H": None}

    before = len(repository.list_tasks(service.get_project().Id))
    with pytest.raises(UserInputError, match="エリアの中"):
        _crumb(colony, ids["worker"], area, (100, 900))
    # 場所が通らなければ、場所の無いお菓子も作らない。
    assert len(repository.list_tasks(service.get_project().Id)) == before


def test_area_cannot_shrink_past_its_sweets_but_can_grow_and_carry_them(tmp_path) -> None:
    colony, _, _, ids = _colony(tmp_path)
    area = _area(colony, ids["top"], "新規事業", (400, 0, 400, 300))
    crumb = _crumb(colony, ids["worker"], area, (750, 250))
    visible = Keep(Sweets=(SpotInput(crumb, 750, 250),))

    with pytest.raises(UserInputError, match="お菓子のあるところより小さく"):
        colony.arrange(ids["top"], areas=[FrameInput(area, 400, 0, 300, 300)], sweets=[], keep=visible)
    colony.arrange(ids["top"], areas=[FrameInput(area, 400, 0, 600, 400)], sweets=[], keep=visible)
    assert _placement(colony, ids["top"], area)["W"] == 600

    # エリアを動かすと、中のお菓子も同じだけ動く（課長以上なので大きさは問わない）。
    colony.arrange(ids["top"], areas=[FrameInput(area, 1400, 0, 600, 400)], sweets=[SpotInput(crumb, 1750, 250)])
    assert _placement(colony, ids["top"], crumb)["X"] == 1750


def test_moving_a_sweet_follows_the_placing_rights(tmp_path) -> None:
    colony, _, _, ids = _colony(tmp_path)
    area = _area(colony, ids["top"], "新規事業", (400, 0, 600, 400))
    crumb = _crumb(colony, ids["worker"], area, (500, 150))
    chocolate = _crumb(colony, ids["top"], area, (800, 250), size=3)

    colony.arrange(ids["worker"], areas=[], sweets=[SpotInput(crumb, 550, 200)])
    assert _placement(colony, ids["worker"], crumb)["X"] == 550
    with pytest.raises(ColonyPermissionError, match="板チョコを動かせるのは課長以上"):
        colony.arrange(ids["worker"], areas=[], sweets=[SpotInput(chocolate, 700, 200)])
    with pytest.raises(ColonyPermissionError, match="エリアの場所"):
        colony.arrange(ids["worker"], areas=[FrameInput(area, 400, 500, 600, 400)], sweets=[])
    with pytest.raises(UserInputError, match="別のエリア"):
        colony.arrange(ids["worker"], areas=[], sweets=[SpotInput(crumb, 2000, 2000)])

    colony.set_role(ids["top"], ids["mentor"], "manager")
    colony.arrange(ids["mentor"], areas=[], sweets=[SpotInput(chocolate, 700, 200)])
    assert _placement(colony, ids["top"], chocolate)["X"] == 700


def test_rename_follows_the_edit_rule_and_collapses_spaces(tmp_path) -> None:
    # 落としてすぐ仮の名前で作り、吹き出しで名前を書き換える流れ（2026-11-28）。
    colony, service, repository, ids = _colony(tmp_path)
    area = _area(colony, ids["top"], "新規事業", (400, 0, 400, 300))
    crumb = _crumb(colony, ids["worker"], area, (500, 150))
    service.rename_task(crumb, "  見積書を\n作る ", operator_user_id=ids["worker"])
    assert repository.get_task(crumb).Name == "見積書を 作る"
    with pytest.raises(UserInputError, match="担当者本人"):
        service.rename_task(crumb, "勝手に変える", operator_user_id=ids["mentor"])
    with pytest.raises(UserInputError, match="タスク名"):
        service.rename_task(crumb, "   ", operator_user_id=ids["worker"])
    service.rename_task(crumb, "社長が直す", operator_user_id=ids["top"])
    assert repository.get_task(crumb).Name == "社長が直す"


def test_keep_freezes_what_was_laid_out_automatically_but_cannot_move_placed_things(tmp_path) -> None:
    colony, _, _, ids = _colony(tmp_path)
    legacy, _ = colony.create_area(ids["top"], name="WBSから来たエリア", end_date=DUE)
    placed = _area(colony, ids["top"], "置いたエリア", (2000, 0, 400, 300))
    assert _placement(colony, ids["top"], legacy) is None

    # 一般でも、見えている位置を固めることはできる（置いたもの以外が跳ねないように）。
    keep = Keep(Areas=(FrameInput(legacy, 400, 0, 400, 300), FrameInput(placed, 0, 2000, 400, 300)))
    _crumb_keep, _ = colony.drop_sweet(
        ids["worker"], area_task_id=placed, name="仕事", size=0, assigned_minutes=60, end_date=DUE,
        spot=(2100, 100), keep=keep,
    )
    assert _placement(colony, ids["top"], legacy) == {"X": 400, "Y": 0, "W": 400, "H": 300}
    # 置き場所のあるエリアは keep では動かない。
    assert _placement(colony, ids["top"], placed)["X"] == 2000


# ---- 采配: アリをつかんでお菓子へ運ぶ・外す（2026-12-08）----


def _pieces(repository, sweet_id: str, assignees: list[str], creator: str) -> list[str]:
    """お菓子を割ったかけらを作る（割る API と同じく、親の下に末端を並べる）。"""
    sweet = repository.get_task(sweet_id)
    ids = []
    for index, assignee in enumerate(assignees):
        task = repository.create_task(
            NewTaskInput(
                ProjectId=sweet.ProjectId,
                ParentTaskId=sweet_id,
                Name=f"かけら{index + 1}",
                Type="Task",
                AssigneeUserId=assignee,
                CreatorUserId=creator,
                StartDate=sweet.StartDate,
                EndDate=sweet.EndDate,
                AssignedManHour=60,
                PlannedDeliverables=[],
            )
        )
        ids.append(task.Id)
    return ids


def _status(repository, task_id: str, status: str) -> None:
    with repository._session() as session:
        session.get(Task, task_id).Status = status


def _owner(repository, task_id: str) -> str:
    return repository.get_task(task_id).AssigneeUserId


def test_dropping_an_ant_on_an_unsplit_sweet_makes_it_theirs(tmp_path) -> None:
    colony, _, repository, ids = _colony(tmp_path)
    area_id = _area(colony, ids["top"], "エリア", (400, 0, 400, 300))
    crumb = _crumb(colony, ids["top"], area_id, (500, 100))
    result = colony.move_ant(ids["top"], ids["worker"], from_sweet_id=None, to_sweet_id=crumb)
    assert _owner(repository, crumb) == ids["worker"]
    assert result["taken"] == [{"task_id": crumb, "from_user_id": ids["top"]}]
    assert result["changes"] == [{"task_id": crumb, "from_user_id": ids["top"], "to_user_id": ids["worker"]}]
    # 2回目は、もうその人の担当なので断る。
    with pytest.raises(UserInputError, match="もうworkerの担当"):
        colony.move_ant(ids["top"], ids["worker"], from_sweet_id=None, to_sweet_id=crumb)


def test_split_sweet_hands_out_unclaimed_pieces_then_shares_from_the_busiest(tmp_path) -> None:
    colony, _, repository, ids = _colony(tmp_path)
    area_id = _area(colony, ids["top"], "エリア", (400, 0, 400, 300))
    sugar = _crumb(colony, ids["top"], area_id, (500, 100), size=1)
    one, two, three = _pieces(repository, sugar, [ids["top"]] * 3, ids["top"])
    # 置いた人（社長）が持っているかけらは、まだ誰にも渡していない。最初のアリが全部もらう。
    colony.move_ant(ids["top"], ids["worker"], from_sweet_id=None, to_sweet_id=sugar)
    assert [_owner(repository, t) for t in (one, two, three)] == [ids["worker"]] * 3
    # 次のアリは、いちばん多く持っている人から1つ分けてもらう。
    colony.move_ant(ids["top"], ids["other"], from_sweet_id=None, to_sweet_id=sugar)
    owners = [_owner(repository, t) for t in (one, two, three)]
    assert owners.count(ids["worker"]) == 2 and owners.count(ids["other"]) == 1
    # お菓子そのもの（親）の担当は置いた人のまま。
    assert _owner(repository, sugar) == ids["top"]


def test_releasing_returns_not_started_work_to_whoever_placed_the_sweet(tmp_path) -> None:
    colony, _, repository, ids = _colony(tmp_path)
    area_id = _area(colony, ids["top"], "エリア", (400, 0, 400, 300))
    colony.set_role(ids["top"], ids["mentor"], "chief")
    sugar = _crumb(colony, ids["mentor"], area_id, (500, 100), size=1)
    started, waiting = _pieces(repository, sugar, [ids["worker"], ids["worker"]], ids["mentor"])
    _status(repository, started, "DuringStart")
    result = colony.move_ant(ids["top"], ids["worker"], from_sweet_id=sugar, to_sweet_id=None)
    # 未着手だけ置いた人（係長）に戻り、着手中のかけらは本人のまま。
    assert _owner(repository, waiting) == ids["mentor"]
    assert _owner(repository, started) == ids["worker"]
    assert result["home_user_id"] == ids["mentor"] and result["kept"] == 1
    # 着手中しか残っていなければ外せない。
    with pytest.raises(UserInputError, match="着手しています"):
        colony.move_ant(ids["top"], ids["worker"], from_sweet_id=sugar, to_sweet_id=None)


def test_released_work_falls_back_to_the_area_and_then_the_operator(tmp_path) -> None:
    colony, _, repository, ids = _colony(tmp_path)
    area_id = _area(colony, ids["top"], "エリア", (400, 0, 400, 300))
    colony.set_role(ids["top"], ids["mentor"], "chief")
    # 置いた人が外される本人なら、エリアの担当（社長）へ戻る。
    own = _crumb(colony, ids["mentor"], area_id, (500, 100))
    colony.move_ant(ids["top"], ids["mentor"], from_sweet_id=own, to_sweet_id=None)
    assert _owner(repository, own) == ids["top"]
    # 社長が置いた社長のお菓子を社長自身が外すと、戻す人がいない。
    mine = _crumb(colony, ids["top"], area_id, (650, 100))
    with pytest.raises(UserInputError, match="戻す人がいません"):
        colony.move_ant(ids["top"], ids["top"], from_sweet_id=mine, to_sweet_id=None)


def test_moving_an_ant_between_sweets_is_all_or_nothing(tmp_path) -> None:
    colony, _, repository, ids = _colony(tmp_path)
    area_id = _area(colony, ids["top"], "エリア", (400, 0, 600, 300))
    first = _crumb(colony, ids["top"], area_id, (500, 100))
    second = _crumb(colony, ids["top"], area_id, (750, 100))
    colony.move_ant(ids["top"], ids["worker"], from_sweet_id=None, to_sweet_id=first)
    colony.move_ant(ids["top"], ids["worker"], from_sweet_id=first, to_sweet_id=second)
    assert _owner(repository, first) == ids["top"]
    assert _owner(repository, second) == ids["worker"]
    # 落とした先で渡せるものが無ければ、元からも外さない。
    _status(repository, first, "Completion")
    third = _crumb(colony, ids["top"], area_id, (900, 100))
    colony.move_ant(ids["top"], ids["other"], from_sweet_id=None, to_sweet_id=third)
    with pytest.raises(UserInputError, match="食べ終わっています"):
        colony.move_ant(ids["top"], ids["other"], from_sweet_id=third, to_sweet_id=first)
    assert _owner(repository, third) == ids["other"]


def test_members_move_only_their_own_ant_and_timed_work_stays(tmp_path) -> None:
    colony, service, repository, ids = _colony(tmp_path)
    area_id = _area(colony, ids["top"], "エリア", (400, 0, 600, 300))
    crumb = _crumb(colony, ids["top"], area_id, (500, 100))
    with pytest.raises(ColonyPermissionError, match="係長以上"):
        colony.move_ant(ids["worker"], ids["other"], from_sweet_id=None, to_sweet_id=crumb)
    # 一般は未着手の仕事を自分で引き受け、自分で戻せる。
    colony.move_ant(ids["worker"], ids["worker"], from_sweet_id=None, to_sweet_id=crumb)
    assert _owner(repository, crumb) == ids["worker"]
    colony.move_ant(ids["worker"], ids["worker"], from_sweet_id=crumb, to_sweet_id=None)
    assert _owner(repository, crumb) == ids["top"]
    # タイマーで計っている仕事は動かさない。
    colony.move_ant(ids["top"], ids["worker"], from_sweet_id=None, to_sweet_id=crumb)
    repository.start_timer(ids["worker"], crumb, datetime(2026, 11, 20, 9, 0), False, None)
    with pytest.raises(UserInputError, match="着手済み・実績のある仕事は外せません"):
        colony.move_ant(ids["top"], ids["worker"], from_sweet_id=crumb, to_sweet_id=None)
    with pytest.raises(UserInputError, match="タイマーで計っています"):
        colony.move_ant(ids["top"], ids["other"], from_sweet_id=None, to_sweet_id=crumb)


def test_ants_cannot_be_dropped_on_an_area_itself(tmp_path) -> None:
    colony, _, _, ids = _colony(tmp_path)
    area_id = _area(colony, ids["top"], "エリア", (400, 0, 400, 300))
    _crumb(colony, ids["top"], area_id, (500, 100))
    with pytest.raises(UserInputError, match="エリアには落とせません"):
        colony.move_ant(ids["top"], ids["worker"], from_sweet_id=None, to_sweet_id=area_id)


def _work(repository, user_id: str, task_id: str, day: date, minutes: int) -> None:
    """タイマーで計った実績（RawWorklogs）と、その日の実績（DailyTaskActuals）とタスクの実績を作る。"""
    start = datetime(day.year, day.month, day.day, 9, 0)
    repository.add_raw_worklog(
        user_id=user_id,
        task_id=task_id,
        start_at=start,
        end_at=start.replace(hour=9 + minutes // 60, minute=minutes % 60),
        duration_seconds=minutes * 60,
        is_ojt=False,
        teacher_user_id=None,
        source_timer_id=None,
    )
    repository.upsert_daily_task_actual(
        project_id=repository.get_task(task_id).ProjectId,
        user_id=user_id,
        task_id=task_id,
        work_date=day,
        timer_minutes=minutes,
        distributed_minutes=0,
    )
    with repository._session() as session:
        total = sum(
            row.TotalMinutes for row in session.query(DailyTaskActual).filter(DailyTaskActual.TaskId == task_id)
        )
        task = session.get(Task, task_id)
        task.ActualManHour = int(total)
        task.Status = "DuringStart"


def _work_owners(repository, task_id: str) -> tuple[set[str], dict[str, float]]:
    with repository._session() as session:
        raw = {row.UserId for row in session.query(RawWorklog).filter(RawWorklog.TaskId == task_id)}
        daily: dict[str, float] = {}
        for row in session.query(DailyTaskActual).filter(DailyTaskActual.TaskId == task_id):
            daily[row.UserId] = daily.get(row.UserId, 0.0) + row.TotalMinutes
        return raw, daily


def _sync_jobs(repository) -> int:
    with repository._session() as session:
        return session.query(IQuavisSyncJob).count()


def test_dropping_an_ant_on_a_worked_sweet_asks_then_takes_it_over_with_its_actuals(tmp_path) -> None:
    """2026-12-16 社長指摘: 実績のあるお菓子に別のアリを落とすとエラーになった。確かめてから実績ごと付け替える。"""
    colony, service, repository, ids = _colony(tmp_path)
    area_id = _area(colony, ids["top"], "エリア", (400, 0, 400, 300))
    crumb = _crumb(colony, ids["top"], area_id, (500, 100))
    colony.move_ant(ids["top"], ids["worker"], from_sweet_id=None, to_sweet_id=crumb)
    _work(repository, ids["worker"], crumb, date(2026, 11, 18), 60)
    _work(repository, ids["worker"], crumb, date(2026, 11, 19), 30)
    # 付け替える先の人にも同じ日の行があれば足し合わせる（日・人・タスクで1行）。
    _work(repository, ids["other"], crumb, date(2026, 11, 19), 15)
    jobs = _sync_jobs(repository)

    # 「はい」を押す前は何も変えずに聞き返す。
    with pytest.raises(TakeoverConfirmationNeeded) as asked:
        colony.move_ant(ids["top"], ids["other"], from_sweet_id=None, to_sweet_id=crumb)
    assert "workerの実績105分" in asked.value.question and "実績ごとotherに付け替えますか" in asked.value.question
    assert asked.value.items == [{"task_id": crumb, "from_user_id": ids["worker"], "actual_minutes": 105}]
    assert _owner(repository, crumb) == ids["worker"]

    result = colony.move_ant(ids["top"], ids["other"], from_sweet_id=None, to_sweet_id=crumb, take_over=True)
    assert _owner(repository, crumb) == ids["other"]
    assert result["took_over"] == [{"task_id": crumb, "actual_minutes": 105}]
    raw, daily = _work_owners(repository, crumb)
    assert raw == {ids["other"]}
    assert daily == {ids["other"]: 105.0}
    # タスクの実績の合計と状態は変わらない。iQUAVIS へ送るものも増えない（二重送信しない）。
    task = repository.get_task(crumb)
    assert task.ActualManHour == 105 and task.Status == "DuringStart"
    assert _sync_jobs(repository) == jobs
    # 誰が・いつ・誰から誰へ・実績何分を移したかが残る。
    changes = service.task_assignee_changes(crumb)
    assert [(c["FromUserId"], c["ToUserId"], c["ActualMinutes"], c["Source"]) for c in changes] == [
        (ids["top"], ids["worker"], 0, "colony_move"),
        (ids["worker"], ids["other"], 105, "colony_takeover"),
    ]
    assert changes[-1]["ChangedByUserId"] == ids["top"]


def test_only_chiefs_and_up_take_over_worked_sweets_and_timed_ones_stay(tmp_path) -> None:
    colony, _, repository, ids = _colony(tmp_path)
    area_id = _area(colony, ids["top"], "エリア", (400, 0, 600, 300))
    crumb = _crumb(colony, ids["top"], area_id, (500, 100))
    _work(repository, ids["top"], crumb, date(2026, 11, 18), 40)
    # 一般は自分のアリでも、ほかの人の実績を引き取れない。
    with pytest.raises(ColonyPermissionError, match="係長以上"):
        colony.move_ant(ids["worker"], ids["worker"], from_sweet_id=None, to_sweet_id=crumb, take_over=True)
    colony.set_role(ids["top"], ids["mentor"], "chief")
    colony.move_ant(ids["mentor"], ids["worker"], from_sweet_id=None, to_sweet_id=crumb, take_over=True)
    assert _owner(repository, crumb) == ids["worker"]
    # 計測中は「はい」でも付け替えない。
    repository.start_timer(ids["worker"], crumb, datetime(2026, 11, 20, 9, 0), False, None)
    with pytest.raises(UserInputError, match="タイマーで計っています"):
        colony.move_ant(ids["top"], ids["other"], from_sweet_id=None, to_sweet_id=crumb, take_over=True)
    assert _owner(repository, crumb) == ids["worker"]


def test_a_split_sweet_hands_out_not_started_pieces_before_asking(tmp_path) -> None:
    colony, _, repository, ids = _colony(tmp_path)
    area_id = _area(colony, ids["top"], "エリア", (400, 0, 400, 300))
    sugar = _crumb(colony, ids["top"], area_id, (500, 100), size=1)
    started, waiting = _pieces(repository, sugar, [ids["worker"], ids["worker"]], ids["top"])
    _work(repository, ids["worker"], started, date(2026, 11, 18), 30)
    # worker が2つ持つので、未着手のほうを聞かずに分ける。
    result = colony.move_ant(ids["top"], ids["other"], from_sweet_id=None, to_sweet_id=sugar)
    assert _owner(repository, waiting) == ids["other"] and _owner(repository, started) == ids["worker"]
    assert result["took_over"] == []


# ---- 板チョコより大きいお菓子・お菓子を消す（2026-12-10）----


def test_only_the_president_places_the_four_sweets_bigger_than_chocolate(tmp_path) -> None:
    colony, _, repository, ids = _colony(tmp_path)
    area_id = _area(colony, ids["top"], "エリア", (400, 0, 400, 300))
    assert colony.get_org(ids["top"])["Permissions"]["MaxSweetSize"] == 7
    assert colony.get_org(ids["top"])["SweetLabels"]["7"] == "お菓子の家"
    house = _crumb(colony, ids["top"], area_id, (600, 150), size=7)
    assert repository.get_task(house).ColonySize == 7
    colony.set_role(ids["top"], ids["mentor"], "manager")
    assert colony.get_org(ids["mentor"])["Permissions"]["MaxSweetSize"] == 2
    with pytest.raises(ColonyPermissionError, match="ロールケーキを置ける役職ではありません"):
        _crumb(colony, ids["mentor"], area_id, (500, 100), size=4)
    with pytest.raises(ColonyPermissionError):
        _crumb(colony, ids["top"], area_id, (500, 100), size=8)


def test_a_sweet_nobody_started_is_deleted_with_its_pieces_and_placement(tmp_path) -> None:
    colony, service, repository, ids = _colony(tmp_path)
    area_id = _area(colony, ids["top"], "エリア", (400, 0, 400, 300))
    colony.set_role(ids["top"], ids["mentor"], "chief")
    sugar = _crumb(colony, ids["mentor"], area_id, (500, 100), size=1)
    one, two = _pieces(repository, sugar, [ids["worker"], ids["mentor"]], ids["mentor"])
    other = _crumb(colony, ids["top"], area_id, (650, 100))
    with repository._session() as session:
        session.get(Task, other).PreventedByTaskId = one
    service.set_iquavis_sync_exclusions(root_task_ids=[two], operator_user_id=ids["top"], excluded=True)

    # 置いた本人でも課長以上でもなければ消せない（担当していても）。
    with pytest.raises(ColonyPermissionError, match="置いた人と課長以上"):
        colony.delete_sweet(ids["worker"], sugar)
    result = colony.delete_sweet(ids["mentor"], sugar)
    assert sorted(result["deleted"]) == sorted([sugar, one, two])
    assert result["parent_task_id"] == area_id
    for task_id in (sugar, one, two):
        assert repository.get_task(task_id) is None
    placements = {p.TaskId for p in repository.list_colony_placements()}
    assert sugar not in placements and area_id in placements
    # ほかのタスクは残り、消したタスクへの参照と同期対象外の記録だけが外れる。
    assert repository.get_task(other).PreventedByTaskId is None
    assert two not in service.get_iquavis_sync_excluded_root_ids()
    assert repository.get_task(area_id) is not None


def test_one_piece_can_be_deleted_and_managers_delete_anyone_s_sweet(tmp_path) -> None:
    colony, _, repository, ids = _colony(tmp_path)
    area_id = _area(colony, ids["top"], "エリア", (400, 0, 400, 300))
    sugar = _crumb(colony, ids["top"], area_id, (500, 100), size=1)
    one, two = _pieces(repository, sugar, [ids["top"], ids["top"]], ids["top"])
    colony.set_role(ids["top"], ids["mentor"], "manager")
    colony.delete_sweet(ids["mentor"], two)
    assert repository.get_task(two) is None
    assert repository.get_task(one) is not None and repository.get_task(sugar) is not None
    # 中止にしたもの（実績なし）は消せる。
    _status(repository, one, "Abort")
    colony.delete_sweet(ids["top"], sugar)
    assert repository.get_task(sugar) is None and repository.get_task(one) is None


def test_started_finished_linked_or_timed_sweets_are_kept(tmp_path) -> None:
    colony, _, repository, ids = _colony(tmp_path)
    area_id = _area(colony, ids["top"], "エリア", (400, 0, 600, 300))
    with pytest.raises(UserInputError, match="エリア（一番上のタスク）"):
        colony.delete_sweet(ids["top"], area_id)

    started = _crumb(colony, ids["top"], area_id, (500, 100))
    _status(repository, started, "DuringStart")
    with pytest.raises(UserInputError, match="着手した・実績のある"):
        colony.delete_sweet(ids["top"], started)

    done = _crumb(colony, ids["top"], area_id, (650, 100))
    _status(repository, done, "Completion")
    with pytest.raises(UserInputError, match="完了した仕事"):
        colony.delete_sweet(ids["top"], done)

    linked = _crumb(colony, ids["top"], area_id, (800, 100))
    with repository._session() as session:
        session.get(Task, linked).IQuavisTaskId = "IQ-1"
    with pytest.raises(UserInputError, match="iQUAVIS"):
        colony.delete_sweet(ids["top"], linked)

    timed = _crumb(colony, ids["top"], area_id, (500, 220))
    repository.start_timer(ids["top"], timed, datetime(2026, 11, 20, 9, 0), False, None)
    with pytest.raises(UserInputError, match="タイマー"):
        colony.delete_sweet(ids["top"], timed)

    worked = _crumb(colony, ids["top"], area_id, (650, 220))
    with repository._session() as session:
        session.get(Task, worked).ActualManHour = 30
    with pytest.raises(UserInputError, match="実績のある"):
        colony.delete_sweet(ids["top"], worked)
    for task_id in (started, done, linked, timed, worked):
        assert repository.get_task(task_id) is not None


def test_delete_empty_area_returns_what_undo_needs(tmp_path) -> None:
    colony, service, repository, ids = _colony(tmp_path)
    area_id, _ = colony.create_area(
        ids["top"], name="うっかり", end_date=date(2026, 12, 1), frame=(1000.0, 1000.0, 300.0, 300.0)
    )

    result = colony.delete_area(ids["top"], area_id)

    assert repository.get_task(area_id) is None
    assert result["name"] == "うっかり"
    assert result["end_date"] == "2026-12-01"
    assert result["frame"] == {"x": 1000.0, "y": 1000.0, "w": 300.0, "h": 300.0}
    assert all(p.TaskId != area_id for p in repository.list_colony_placements())


def test_delete_area_refuses_area_with_sweets_and_non_managers(tmp_path) -> None:
    colony, service, repository, ids = _colony(tmp_path)
    area_id, _ = colony.create_area(ids["top"], name="エリア", end_date=date(2026, 12, 1))
    colony.drop_sweet(
        ids["top"], area_task_id=area_id, name="仕事", size=0, assigned_minutes=60, end_date=date(2026, 11, 30)
    )
    with pytest.raises(UserInputError, match="お菓子があるので"):
        colony.delete_area(ids["top"], area_id)
    empty_id, _ = colony.create_area(ids["top"], name="空", end_date=date(2026, 12, 1))
    with pytest.raises(ColonyPermissionError):
        colony.delete_area(ids["worker"], empty_id)
    assert repository.get_task(empty_id) is not None


def test_delete_area_freezes_the_areas_still_laid_out_automatically(tmp_path) -> None:
    """消した跡へ隣のエリアが詰まってくると、元の枠へ戻せない（2026-12-29）。見えている枠を固めてから消す。"""
    colony, _, _, ids = _colony(tmp_path)
    legacy, _ = colony.create_area(ids["top"], name="WBSから来たエリア", end_date=DUE)
    placed = _area(colony, ids["top"], "置いたエリア", (2000, 0, 400, 300))
    gone = _area(colony, ids["top"], "うっかり", (400, 0, 400, 300))
    keep = Keep(
        Areas=(
            FrameInput(legacy, 900, 0, 400, 300),
            FrameInput(placed, 0, 2000, 400, 300),
            FrameInput(gone, 400, 0, 400, 300),
        )
    )

    result = colony.delete_area(ids["top"], gone, keep=keep)

    assert _placement(colony, ids["top"], legacy) == {"X": 900, "Y": 0, "W": 400, "H": 300}
    # 置き場所のあるエリアは動かない。消したエリアの置き場所は残さない。
    assert _placement(colony, ids["top"], placed)["X"] == 2000
    assert _placement(colony, ids["top"], gone) is None

    # 返した枠のまま作り直せる。
    frame = result["frame"]
    again = _area(colony, ids["top"], result["name"], (frame["x"], frame["y"], frame["w"], frame["h"]))
    assert _placement(colony, ids["top"], again) == {"X": 400, "Y": 0, "W": 400, "H": 300}


def test_refused_area_deletion_leaves_the_layout_alone(tmp_path) -> None:
    colony, _, repository, ids = _colony(tmp_path)
    legacy, _ = colony.create_area(ids["top"], name="WBSから来たエリア", end_date=DUE)
    area = _area(colony, ids["top"], "中身あり", (400, 0, 400, 300))
    _crumb(colony, ids["top"], area, (600, 150))
    keep = Keep(Areas=(FrameInput(legacy, 900, 0, 400, 300),))
    with pytest.raises(UserInputError, match="お菓子があるので"):
        colony.delete_area(ids["top"], area, keep=keep)
    assert repository.get_task(area) is not None
    assert _placement(colony, ids["top"], legacy) is None
