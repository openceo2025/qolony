from __future__ import annotations

from types import SimpleNamespace

from fastapi.testclient import TestClient

from app import main


def test_member_endpoints_pass_the_right_people(monkeypatch) -> None:
    calls: list[tuple] = []
    colony = SimpleNamespace(
        add_member=lambda actor, name, team: calls.append(("add", actor, name, team)) or "new-id",
        remove_member=lambda actor, target: calls.append(("remove", actor, target)),
        restore_member=lambda actor, target: calls.append(("restore", actor, target)),
    )
    monkeypatch.setattr(main, "get_runtime", lambda: SimpleNamespace(colony=colony))
    client = TestClient(main.app)
    assert client.post("/api/colony/members", json={"user_id": "top", "name": "新人", "team_id": "t1"}).json() == {"user_id": "new-id"}
    assert client.post("/api/colony/members/remove", json={"user_id": "top", "target_user_id": "u2"}).status_code == 200
    assert client.post("/api/colony/members/restore", json={"user_id": "top", "target_user_id": "u2"}).status_code == 200
    assert calls == [("add", "top", "新人", "t1"), ("remove", "top", "u2"), ("restore", "top", "u2")]


def _db_runtime(folder, current: str):
    settings = SimpleNamespace(users=SimpleNamespace(top_manager="top", passwords={"top": "pw"}))
    return SimpleNamespace(
        settings=settings,
        db_path=folder / current,
        primary_db_path=folder / "main.db",
        is_primary_db=current == "main.db",
    )


def test_database_endpoints_check_the_password_and_stay_in_the_folder(monkeypatch, tmp_path) -> None:
    for name in ("main.db", "trial.db"):
        (tmp_path / name).write_bytes(b"x")
    rt = _db_runtime(tmp_path, "main.db")
    switched: list = []

    def fake_switch(path):
        switched.append(path)
        return _db_runtime(tmp_path, path.name)

    monkeypatch.setattr(main, "get_runtime", lambda: rt)
    monkeypatch.setattr(main, "_switch_database", fake_switch)
    client = TestClient(main.app)

    listing = client.get("/api/databases").json()
    assert [i["Name"] for i in listing["Items"]] == ["main.db", "trial.db"]
    assert listing["Current"] == "main.db" and listing["PasswordRequired"] is True

    assert client.post("/api/databases/use", json={"name": "trial", "password": "bad"}).status_code == 403
    assert client.post("/api/databases/use", json={"name": "../x", "password": "pw"}).status_code == 400
    assert client.post("/api/databases/use", json={"name": "nothing", "password": "pw"}).status_code == 404
    used = client.post("/api/databases/use", json={"name": "trial.db", "password": "pw"}).json()
    assert used == {"Current": "trial.db", "IsPrimary": False}

    assert client.post("/api/databases/create", json={"name": "trial", "password": "pw"}).status_code == 409
    created = client.post("/api/databases/create", json={"name": "練習用", "password": "pw"}).json()
    assert created["Current"] == "練習用.db"
    assert [p.name for p in switched] == ["trial.db", "練習用.db"]
    assert all(p.parent == tmp_path for p in switched)
