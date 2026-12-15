from __future__ import annotations

from types import SimpleNamespace

from fastapi.testclient import TestClient

from app import main
from app.tms_core.services.colony import ColonyService
from tests.services.test_rankings import _build_service


def _client(tmp_path, monkeypatch):
    service, repository, ids = _build_service(tmp_path)
    runtime = SimpleNamespace(colony=ColonyService(repository=repository, tms=service), service=service)
    monkeypatch.setattr(main, "get_runtime", lambda: runtime)
    # 起動時の初期化（会社データの読み込みなど）はこのテストでは走らせない。
    monkeypatch.setattr(main.app.router, "on_startup", [])
    monkeypatch.setattr(main.app.router, "on_shutdown", [])
    return TestClient(main.app), ids


def test_missing_role_is_403_with_message(tmp_path, monkeypatch) -> None:
    client, ids = _client(tmp_path, monkeypatch)
    res = client.post(
        "/api/colony/policies",
        json={"user_id": ids["worker"], "kind": "text", "text": "方針", "x": 0, "y": 0},
    )
    assert res.status_code == 403
    assert res.json()["code"] == "colony_permission"
    assert "社長" in res.json()["detail"]


def test_eraser_rubs_out_lines_and_words_and_keeps_who_erased(tmp_path, monkeypatch) -> None:
    client, ids = _client(tmp_path, monkeypatch)
    write = lambda body: client.post("/api/colony/policies", json={"user_id": ids["top"], **body}).json()["policy_id"]
    word = write({"kind": "text", "text": "お客様第一", "x": 0, "y": 0})
    line = write({"kind": "line", "x": 0, "y": 0, "points": [[0, 0], [100, 40]]})
    kept = write({"kind": "text", "text": "安全第一", "x": 500, "y": 0})

    # "erase" が方針の ID として扱われない（書き直しの道より前にある）。
    refused = client.post("/api/colony/policies/erase", json={"user_id": ids["worker"], "policy_ids": [word]})
    assert refused.status_code == 403
    res = client.post("/api/colony/policies/erase", json={"user_id": ids["top"], "policy_ids": [word, line, word]})
    assert res.status_code == 200
    assert res.json()["erased"] == 2

    org = client.get("/api/colony/org", params={"user_id": ids["worker"]}).json()
    assert [p["Id"] for p in org["Policies"]] == [kept]
    erased = client.get("/api/colony/policies/erased").json()["items"]
    assert {item["Id"] for item in erased} == {word, line}
    assert all(item["ErasedByUserId"] == ids["top"] and item["ErasedAt"] for item in erased)


def test_president_digs_room_and_members_join(tmp_path, monkeypatch) -> None:
    client, ids = _client(tmp_path, monkeypatch)
    res = client.post("/api/colony/rooms", json={"user_id": ids["top"], "name": "営業課"})
    assert res.status_code == 200
    team_id = res.json()["team_id"]
    assert client.post(
        f"/api/colony/rooms/{team_id}/join", json={"user_id": ids["top"], "member_user_id": ids["worker"]}
    ).status_code == 200
    org = client.get("/api/colony/org", params={"user_id": ids["worker"]}).json()
    assert org["Teams"][0]["MemberIds"] == [ids["worker"]]
    assert org["Roles"][ids["top"]] == "president"
    contributions = client.get(
        "/api/colony/contributions", params={"user_id": ids["worker"], "year_month": "2026-05"}
    ).json()
    assert len(contributions["Months"]) == 6


def test_moving_ants_assigns_and_releases_through_the_api(tmp_path, monkeypatch) -> None:
    client, ids = _client(tmp_path, monkeypatch)
    area = client.post(
        "/api/colony/areas",
        json={"user_id": ids["top"], "name": "エリア", "end_date": "2026-12-01", "x": 400, "y": 0, "w": 400, "h": 300},
    ).json()["task_id"]
    sweet = client.post(
        "/api/colony/sweets",
        json={
            "user_id": ids["top"],
            "area_task_id": area,
            "name": "仕事",
            "size": 0,
            "assigned_manhour": 60,
            "end_date": "2026-11-30",
            "x": 500,
            "y": 100,
        },
    ).json()["task_id"]
    res = client.post(
        "/api/colony/ants/move",
        json={"user_id": ids["top"], "member_user_id": ids["worker"], "to_sweet_id": sweet},
    )
    assert res.status_code == 200
    assert res.json()["changes"] == [{"task_id": sweet, "from_user_id": ids["top"], "to_user_id": ids["worker"]}]
    # 一般は他人のアリを動かせない（理由つきの 403）。
    res = client.post(
        "/api/colony/ants/move",
        json={"user_id": ids["other"], "member_user_id": ids["worker"], "from_sweet_id": sweet},
    )
    assert res.status_code == 403 and "係長以上" in res.json()["detail"]
    res = client.post(
        "/api/colony/ants/move",
        json={"user_id": ids["worker"], "member_user_id": ids["worker"], "from_sweet_id": sweet},
    )
    assert res.status_code == 200 and res.json()["home_user_id"] == ids["top"]
