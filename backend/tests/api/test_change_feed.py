from __future__ import annotations

import asyncio
from datetime import date
import json
import sqlite3
from types import SimpleNamespace

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

from app import main
from app.change_feed import (
    FEED,
    ChangeFeed,
    DayChangeWatch,
    ExternalWriteWatch,
    TaskViewCache,
    event_stream,
    topics_for_tables,
    topics_for_write,
    written_table,
)
from app.tms_core.services.colony import ColonyService
from tests.services.test_rankings import _build_service

# 2026-12-10 社長指摘: 画面が編集していなくても数秒ごとに問い合わせていた。
# 今は書き込みを確定したときだけ、変わった種類を知らせる。タスク一覧は差分だけ送る。


def test_write_statements_name_their_table_and_reads_do_not() -> None:
    assert written_table('INSERT INTO "Tasks" ("Id") VALUES (?)') == "Tasks"
    assert written_table('UPDATE "Tasks" SET "Name"=? WHERE "Tasks"."Id" = ?') == "Tasks"
    assert written_table('DELETE FROM "ColonyPlacements" WHERE "TaskId" IN (?)') == "ColonyPlacements"
    assert written_table("INSERT OR REPLACE INTO AppState (Key, Value) VALUES (?, ?)") == "AppState"
    assert written_table('SELECT "Tasks"."Id" FROM "Tasks"') is None
    assert topics_for_tables({"Tasks"}) == {"tasks"}
    assert topics_for_tables({"TimerSessions"}) == {"work"}
    # 内部の表や、読むときに作り直す履歴は知らせない。知らない表は念のため全部。
    assert topics_for_tables({"IQuavisSyncJobs", "ProgressRateHistories"}) == set()
    assert topics_for_tables({"SomethingNew"}) == {"tasks", "members", "colony", "work", "sync", "meta"}


def test_app_state_is_told_by_its_key() -> None:
    insert = 'INSERT INTO "AppState" ("Key", "Value") VALUES (?, ?)'
    update = 'UPDATE "AppState" SET "Value"=? WHERE "AppState"."Key" = ?'
    assert set(topics_for_write(insert, ("IQuavisTaskConflictStateV1", "{}"))) == {"tasks", "sync"}
    assert topics_for_write(update, ("2026-12-10", "LastDailySnapshotDate")) == ()
    assert topics_for_write(update, ('{"message": "x"}', "IQuavisLatestSyncEvent")) == ("sync",)
    assert topics_for_write(update, ("[]", "MembersRemovedInAppV1")) == ("members",)
    # 知らない鍵は広めに知らせる。
    assert set(topics_for_write(insert, ("SomeNewKey", "1"))) == {"tasks", "sync"}
    assert topics_for_write('SELECT "Value" FROM "AppState"', ()) is None


def test_only_committed_writes_move_the_numbers() -> None:
    FEED.install()
    engine = create_engine("sqlite://")
    with engine.begin() as conn:
        conn.execute(text('CREATE TABLE "Tasks" ("Id" TEXT)'))
        conn.execute(text('CREATE TABLE "ColonyPlacements" ("TaskId" TEXT)'))
    before = FEED.versions()
    with engine.connect() as conn:
        conn.execute(text("""INSERT INTO "Tasks" ("Id") VALUES ('a')"""))
        conn.rollback()
    assert FEED.versions() == before
    with engine.begin() as conn:
        conn.execute(text("""INSERT INTO "Tasks" ("Id") VALUES ('a')"""))
        conn.execute(text("""INSERT INTO "ColonyPlacements" ("TaskId") VALUES ('a')"""))
        conn.execute(text('SELECT * FROM "Tasks"'))
    after = FEED.versions()
    assert after["tasks"] == before["tasks"] + 1
    assert after["colony"] == before["colony"] + 1
    assert after["members"] == before["members"]
    # 読むだけなら番号は動かない。
    with engine.begin() as conn:
        conn.execute(text('SELECT * FROM "Tasks"'))
    assert FEED.versions() == after


def test_writes_from_another_process_are_noticed(tmp_path) -> None:
    path = tmp_path / "shared.db"
    feed = ChangeFeed()
    engine = create_engine(f"sqlite:///{path.as_posix()}")
    with engine.begin() as conn:
        conn.execute(text('CREATE TABLE "Tasks" ("Id" TEXT)'))
    watch = ExternalWriteWatch(feed)
    assert watch.check(engine) is False
    assert watch.check(engine) is False

    def write_elsewhere(task_id: str) -> None:
        # 別のプロセスの代わり（SQLAlchemy を通らない接続）。
        other = sqlite3.connect(path)
        other.execute('INSERT INTO "Tasks" ("Id") VALUES (?)', (task_id,))
        other.commit()
        other.close()

    before = feed.versions()
    write_elsewhere("a")
    assert watch.check(engine) is True
    assert feed.versions()["tasks"] == before["tasks"] + 1
    assert watch.check(engine) is False
    # このプロセスも同じころに書いていたら、他人の書き込みとは言わない（自分の分は知らせ済み）。
    write_elsewhere("b")
    feed.own_writes += 1
    assert watch.check(engine) is False
    assert watch.check(engine) is False
    watch.close()
    engine.dispose()


def _rows(*items: tuple[str, str]) -> list[dict[str, str]]:
    return [{"Id": task_id, "Name": name} for task_id, name in items]


def test_task_cache_sends_only_what_changed_since_the_screen_s_version() -> None:
    feed = ChangeFeed()
    data = _rows(("a", "A"), ("b", "B"), ("c", "C"))
    builds = []

    def build():
        builds.append(1)
        return [dict(row) for row in data]

    cache = TaskViewCache(owner=None, build=build, feed=feed)
    first = cache.delta(None, None)
    assert first["full"] is True and [row["Id"] for row in first["tasks"]] == ["a", "b", "c"]
    # 変わっていなければ組み立て直さず、空の差分。
    same = cache.delta(first["key"], first["version"])
    assert same == {"key": first["key"], "version": first["version"], "full": False, "tasks": [], "deleted": []}
    assert len(builds) == 1
    # 1件変わって1件消えた。
    data[:] = _rows(("a", "A"), ("b", "B2"))
    feed.bump(["tasks"])
    step = cache.delta(first["key"], first["version"])
    assert step["full"] is False
    assert step["tasks"] == [{"Id": "b", "Name": "B2"}]
    assert step["deleted"] == ["c"]
    assert len(builds) == 2
    # ほかの種類の変更では組み立て直さない。
    feed.bump(["colony", "work"])
    assert cache.delta(step["key"], step["version"])["tasks"] == []
    assert len(builds) == 2
    # 古い版からでも、間の変更をまとめて返す。
    data.append({"Id": "d", "Name": "D"})
    feed.bump(["tasks"])
    merged = cache.delta(first["key"], first["version"])
    assert [row["Id"] for row in merged["tasks"]] == ["b", "d"] and merged["deleted"] == ["c"]
    # 別の覚え（サーバーを起動し直した・DB を切り替えた）なら全件。
    assert cache.delta("other", 1)["full"] is True
    # 「更新」は組み立て直させる（別のプロセスの書き込みを拾うため）。
    cache.delta(merged["key"], merged["version"], force=True)
    assert len(builds) == 4
    # JSON の本文も同じ中身。全件は覚えた JSON を使う。
    assert json.loads(cache.delta_body(None, None)) == cache.delta(None, None)
    assert json.loads(cache.delta_body(first["key"], first["version"])) == cache.delta(first["key"], first["version"])
    assert json.loads(cache.snapshot_body()) == cache.snapshot()
    assert len(builds) == 4


def test_rebuild_that_finds_unannounced_changes_tells_every_screen() -> None:
    """拾えなかった書き込みを「更新」や日付の変わり目の組み立て直しで見つけたら、ほかの画面へも知らせる。"""
    feed = ChangeFeed()
    data = _rows(("a", "A"), ("b", "B"))
    cache = TaskViewCache(owner=None, build=lambda: [dict(row) for row in data], feed=feed)
    first = cache.delta(None, None)
    # 最初の組み立ては知らせない（だれも古い一覧を持っていない）。
    assert feed.versions()["tasks"] == 0
    # 知らせの無いまま変わっていた（別のプロセスの書き込みを拾えなかった）。「更新」で見つかる。
    data[0]["Name"] = "A2"
    step = cache.delta(first["key"], first["version"], force=True)
    assert step["tasks"] == [{"Id": "a", "Name": "A2"}]
    assert feed.versions()["tasks"] == 1
    # 知らせを受けたほかの画面が読みに来ても、もう変わっていないので重ねて知らせない（回り続けない）。
    assert cache.delta(step["key"], step["version"])["tasks"] == []
    cache.delta(step["key"], step["version"], force=True)
    assert feed.versions()["tasks"] == 1
    # 知らせ済みの変更（書き込みで番号が進んでいた）は、組み立て直しても重ねて知らせない。
    data[1]["Name"] = "B2"
    feed.bump(["tasks"])
    assert [row["Id"] for row in cache.delta(step["key"], step["version"])["tasks"]] == ["b"]
    assert feed.versions()["tasks"] == 2


def test_the_date_changing_tells_the_screens_left_open_overnight() -> None:
    """画面は知らせが来たときしか読み直さない。夜を越えた画面に昨日の信号や本日のタスクを出し続けさせない。"""
    feed = ChangeFeed()
    days = iter([date(2026, 12, 10), date(2026, 12, 10), date(2026, 12, 11)])
    watch = DayChangeWatch(feed, today=lambda: next(days))
    assert watch.check() is False  # 起動したとき
    assert watch.check() is False  # 同じ日
    assert watch.check() is True  # 日付が変わった
    versions = feed.versions()
    assert versions["tasks"] == 1 and versions["work"] == 1
    assert versions["members"] == versions["colony"] == versions["sync"] == versions["meta"] == 0


def test_stream_says_hello_then_only_the_topics_that_changed() -> None:
    feed = ChangeFeed()

    async def run() -> list[str]:
        stream = event_stream(feed, lambda: "demo.db", keepalive=5, gather=0.01)
        got = [await stream.__anext__(), await stream.__anext__()]
        feed.bump(["colony"])
        got.append(await asyncio.wait_for(stream.__anext__(), timeout=2))
        feed.close_streams()
        rest = [chunk async for chunk in stream]
        return got + rest

    chunks = asyncio.run(run())
    assert chunks[0].startswith("retry:")
    assert chunks[1].startswith("event: hello") and '"db": "demo.db"' in chunks[1]
    assert chunks[2].startswith("event: change") and '"topics": ["colony"]' in chunks[2]
    assert len(chunks) == 3


def _client(tmp_path, monkeypatch):
    service, repository, ids = _build_service(tmp_path)
    runtime = SimpleNamespace(colony=ColonyService(repository=repository, tms=service), service=service)
    monkeypatch.setattr(main, "get_runtime", lambda: runtime)
    monkeypatch.setattr(main.app.router, "on_startup", [])
    monkeypatch.setattr(main.app.router, "on_shutdown", [])
    return TestClient(main.app), ids


def test_task_list_endpoints_follow_writes_through_the_api(tmp_path, monkeypatch) -> None:
    client, ids = _client(tmp_path, monkeypatch)
    first = client.get("/api/tasks/delta").json()
    assert first["full"] is True
    assert len(first["tasks"]) == len(client.get("/api/tasks").json())
    area = client.post(
        "/api/colony/areas",
        json={"user_id": ids["top"], "name": "差分のエリア", "end_date": "2026-12-01", "x": 400, "y": 0, "w": 400, "h": 300},
    ).json()["task_id"]
    step = client.get("/api/tasks/delta", params={"key": first["key"], "since": first["version"]}).json()
    assert step["full"] is False
    assert [row["Id"] for row in step["tasks"]] == [area]
    assert any(row["Id"] == area for row in client.get("/api/tasks").json())
    changes = client.get("/api/changes").json()
    assert set(changes["versions"]) == {"tasks", "members", "colony", "work", "sync", "meta"}


def test_opening_the_screens_never_wakes_the_other_screens(tmp_path, monkeypatch) -> None:
    """読むだけの API で番号が動くと、全員が読み直し続ける（読む → 書く → 知らせる → 読む…）。"""
    client, ids = _client(tmp_path, monkeypatch)
    task_id = client.post(
        "/api/colony/areas",
        json={"user_id": ids["top"], "name": "読むだけ", "end_date": "2026-12-01", "x": 400, "y": 0, "w": 400, "h": 300},
    ).json()["task_id"]
    reads = [
        ("/api/tasks", {}),
        ("/api/tasks/delta", {}),
        ("/api/tasks/today", {"user_id": ids["worker"]}),
        ("/api/today/summary", {"user_id": ids["worker"]}),
        ("/api/members", {}),
        ("/api/rankings", {"user_id": ids["worker"], "year_month": "2026-05"}),
        ("/api/rankings/history", {"user_id": ids["worker"], "year_month": "2026-05"}),
        ("/api/progress/task-dashboard", {"task_id": task_id}),
        ("/api/admin/infeasibility", {}),
        ("/api/admin/rework-tasks", {}),
        ("/api/colony/org", {"user_id": ids["top"]}),
        ("/api/colony/contributions", {"user_id": ids["top"], "year_month": "2026-05"}),
        ("/api/colony/achievements", {"user_id": ids["top"], "year_month": "2026-05"}),
    ]
    # 1回目は足りない記録を作ることがある（初めて開いたときだけ）。2回目からは何も書かない。
    for path, params in reads:
        assert client.get(path, params=params).status_code == 200, path
    before = FEED.versions()
    for path, params in reads:
        client.get(path, params=params)
        assert FEED.versions() == before, path
