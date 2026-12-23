import json
from datetime import date, timedelta
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from app import main as server
from app.companions.cli import main as run
from app.companions.model import Pair, Snapshot, SyncError, compare, execute, preview
from app.companions.providers import (
    AzureBoards,
    OpenProject,
    Planner,
    base_url,
    segment,
)
from app.runtime import build_runtime
from app.tms_core.db.repository import NewTaskInput
from fastapi.testclient import TestClient


class MemoryPeer:
    def __init__(self, name, memo):
        self.data, self.rev, self.writes = {"name": name, "memo": memo}, 1, []

    def read(self):
        return Snapshot(dict(self.data), {"task": self.rev})

    def write(self, current, field, value):
        assert current.versions == {"task": self.rev}
        self.data[field] = value
        self.rev += 1
        self.writes.append(field)


@pytest.mark.parametrize(
    "base,local,remote,decision",
    [
        ({}, "A", "B", "conflict"),
        ({}, "A", "A", "same"),
        ({"name": "O"}, "A", "O", "push"),
        ({"name": "O"}, "O", "B", "pull"),
        ({"name": "O"}, "X", "X", "same"),
        ({"name": "O"}, "X", "Y", "conflict"),
        ({"name": ""}, "", "Y", "pull"),
    ],
)
def test_comparison(base, local, remote, decision):
    assert (
        compare(
            base, Snapshot({"name": local}, {}), Snapshot({"name": remote}, {}), {}
        )[0].action
        == decision
    )


def test_conflict_is_held_while_unrelated_field_is_pulled():
    local, remote = MemoryPeer("local", "old note"), MemoryPeer("remote", "new note")
    pair = Pair("test", local, remote)
    base = {"name": "common", "memo": "old note"}
    plan = preview(pair, base, {})
    assert execute(pair, plan, base) == {"name": "common", "memo": "new note"}
    assert local.data == {"name": "local", "memo": "new note"} and not remote.writes
    assert preview(pair, base, {"name": "external"}).ticket != plan.ticket
    with pytest.raises(SyncError):
        preview(pair, base, {"memo": "qolony"})


def test_edit_after_preview_does_not_get_overwritten():
    local, remote = MemoryPeer("local", ""), MemoryPeer("old", "")
    pair = Pair("x", local, remote)
    plan = preview(pair, {"name": "old", "memo": ""}, {})
    remote.data["name"] = "newest"
    with pytest.raises(SyncError):
        execute(pair, plan, {})
    assert not local.writes and not remote.writes


@pytest.mark.parametrize("value", ["../x", "a/b", "a?b", "..", "x%2fy", "\n", "a\\b"])
def test_id_cannot_become_a_path(value):
    with pytest.raises(SyncError):
        segment(value)


@pytest.mark.parametrize(
    "value", ["http://example.com", "https://key@host", "https://host/?token=x"]
)
def test_external_tokens_require_configured_https_origin(value):
    with pytest.raises(SyncError):
        base_url(value)


def test_azure_contract_revision_guard_title_only():
    calls = []

    def serve(req):
        calls.append(req)
        assert (
            req.url.host == "dev.azure.com"
            and req.url.path == "/org/My Project/_apis/wit/workitems/7"
        )
        assert req.url.params["api-version"] == "7.1"
        if req.method == "GET":
            return httpx.Response(
                200,
                json={
                    "id": 7,
                    "rev": 9,
                    "fields": {
                        "System.TeamProject": "My Project",
                        "System.Title": "first",
                        "System.Description": "<b>keep</b>",
                    },
                },
            )
        assert req.headers["content-type"] == "application/json-patch+json"
        assert json.loads(req.content) == [
            {"op": "test", "path": "/rev", "value": 9},
            {"op": "add", "path": "/fields/System.Title", "value": "second"},
        ]
        return httpx.Response(412)

    with httpx.Client(transport=httpx.MockTransport(serve)) as client:
        peer = AzureBoards(client, "7", "org", "My Project", "synthetic")
        old = peer.read()
        assert old.fields == {"name": "first"}
        with pytest.raises(SyncError, match="412"):
            peer.write(old, "name", "second")
    assert [r.method for r in calls] == ["GET", "PATCH"]


def test_openproject_preserves_raw_markup_project_and_lock_version():
    locked = []

    def serve(req):
        assert req.url.path == "/sub/api/v3/work_packages/42"
        if req.method == "GET":
            return httpx.Response(
                200,
                json={
                    "id": 42,
                    "lockVersion": 3,
                    "subject": "T",
                    "_links": {"project": {"href": "/sub/api/v3/projects/2"}},
                    "description": {
                        "format": "markdown",
                        "raw": "**original**",
                        "html": "<b>original</b>",
                    },
                },
            )
        locked.append(json.loads(req.content))
        return httpx.Response(200, json={})

    with httpx.Client(transport=httpx.MockTransport(serve)) as client:
        peer = OpenProject(client, "42", "https://pm.example/sub", "2", "synthetic")
        old = peer.read()
        assert old.fields["memo"] == "**original**"
        peer.write(old, "memo", "*revised*")
        with pytest.raises(SyncError):
            OpenProject(client, "42", "https://pm.example/sub", "8", "synthetic").read()
    assert locked == [
        {"lockVersion": 3, "description": {"raw": "*revised*", "format": "markdown"}}
    ]


@pytest.mark.parametrize("status", [401, 403, 404, 409, 412, 429, 500, 301])
def test_remote_errors_never_forward_secrets_or_replay_writes(status):
    calls = []

    def route(req):
        calls.append(req)
        return httpx.Response(
            status, text="DO-NOT-ECHO", headers={"location": "https://another.example/"}
        )

    with httpx.Client(transport=httpx.MockTransport(route)) as client:
        peer = Planner(client, "T", "P", "DO-NOT-ECHO")
        with pytest.raises(SyncError) as stopped:
            peer.read()
        assert str(status) in str(stopped.value) and "DO-NOT-ECHO" not in str(
            stopped.value
        )
        assert len(calls) == 1


@pytest.fixture
def linked(tmp_path, monkeypatch):
    root = Path(__file__).resolve().parents[2]
    db = tmp_path / "q-test.db"
    monkeypatch.setenv("QOLONY_DB_PATH", str(db))
    # 公開されている初期構成と使い捨てDBだけで本物のアプリ経路を通す。
    rt = build_runtime(root, db_path=db)
    monkeypatch.setattr(server, "get_runtime", lambda: rt)
    user = rt.repository.get_top_manager().Id
    task = rt.repository.create_task(
        NewTaskInput(
            ProjectId=rt.service.get_project().Id,
            ParentTaskId=None,
            Name="First",
            AssigneeUserId=user,
            CreatorUserId=user,
            StartDate=date.today(),
            EndDate=date.today() + timedelta(days=1),
            AssignedManHour=30,
            Memo="Note",
            Type="Task",
            PlannedDeliverables=[],
            IsRework=False,
        )
    )
    app = TestClient(server.app)
    config = {
        "qolony": {
            "url": "http://127.0.0.1:8000",
            "database": db.name,
            "user_id": user,
        },
        "connections": {
            "P": {
                "provider": "planner",
                "plan_id": "plan",
                "token_env": "QOLONY_SYNC_TEST_TOKEN",
            }
        },
        "pairs": {
            "test": {"connection": "P", "qolony_task": task.Id, "external_task": "task"}
        },
    }
    path, state = tmp_path / "config.json", tmp_path / "state.sqlite"
    path.write_text(json.dumps(config), encoding="utf-8")
    monkeypatch.setenv("QOLONY_SYNC_TEST_TOKEN", "fake-for-offline-test")
    graph = {
        "name": "First",
        "memo": "Note",
        "n": 1,
        "m": 1,
        "plan": "plan",
        "reject": False,
    }
    calls = []

    def route(req):
        calls.append((req.method, req.url.path))
        if req.url.host == "127.0.0.1":
            assert "authorization" not in req.headers
            res = app.request(
                req.method,
                req.url.path,
                params=dict(req.url.params),
                content=req.content,
                headers={"content-type": "application/json"},
            )
            return httpx.Response(res.status_code, content=res.content)
        assert (
            req.url.host == "graph.microsoft.com"
            and req.headers["authorization"] == "Bearer fake-for-offline-test"
        )
        detail = req.url.path.endswith("/details")
        vk, field = ("m", "memo") if detail else ("n", "name")
        tag = f'W/"{vk}{graph[vk]}"'
        if req.method == "GET":
            result = {"id": "task", "@odata.etag": tag}
            result.update(
                {"description": graph["memo"]}
                if detail
                else {"planId": graph["plan"], "title": graph["name"]}
            )
            return httpx.Response(200, json=result)
        assert req.method == "PATCH"
        if req.headers["if-match"] != tag or graph["reject"]:
            return httpx.Response(412)
        data = json.loads(req.content)
        assert set(data) == ({"description"} if detail else {"title"})
        graph[field] = next(iter(data.values()))
        graph[vk] += 1
        return httpx.Response(204)

    with httpx.Client(transport=httpx.MockTransport(route)) as client:
        yield SimpleNamespace(
            args=[str(path), "test", "--state", str(state)],
            state=state,
            config=config,
            path=path,
            graph=graph,
            calls=calls,
            client=client,
            app=app,
            task=task.Id,
            rt=rt,
            user=user,
            db=db,
        )
    app.close()
    rt.iquavis_sync.close()
    rt.engine.dispose()


def get_ticket(l, capsys, extra=(), expected=0):
    assert run(l.args + list(extra), client=l.client) == expected
    return json.loads(capsys.readouterr().out)["ticket"]


def test_real_cli_with_qolony_edits_and_planner_round_trip(linked, capsys):
    l = linked
    assert run(l.args + ["--sync-once"], client=l.client) == 1
    assert not l.state.exists()
    capsys.readouterr()
    ticket = get_ticket(l, capsys)
    assert not l.state.exists() and all(method == "GET" for method, _ in l.calls)
    assert run(l.args + ["--apply", ticket], client=l.client) == 0
    capsys.readouterr()
    # QOLONYの通常画面で名称、外部の画面でメモを同時に編集したとき。
    rev = l.app.get("/api/tasks/" + l.task).json()["Revision"]
    assert (
        l.app.post(
            "/api/tasks/" + l.task + "/name",
            json={"name": "From Q", "user_id": l.user, "expected_revision": rev},
        ).status_code
        == 200
    )
    l.graph.update(memo="Planner note", m=2)
    l.calls.clear()
    assert run(l.args + ["--sync-once"], client=l.client) == 0
    assert (
        l.graph["name"] == "From Q"
        and l.rt.repository.get_task(l.task).Memo == "Planner note"
    )
    assert len([1 for m, _ in l.calls if m == "PATCH"]) == 2
    l.calls.clear()
    assert run(l.args + ["--sync-once"], client=l.client) == 0 and all(
        m == "GET" for m, _ in l.calls
    )
    capsys.readouterr()
    l.rt.service.set_task_memo(l.task, "Q note", operator_user_id=l.user)
    l.graph.update(memo="Their note", m=3)
    l.calls.clear()
    assert run(l.args + ["--watch", "30"], client=l.client) == 2
    assert all(m == "GET" for m, _ in l.calls) and l.graph["memo"] == "Their note"
    capsys.readouterr()
    selected = ["--choose", "memo=qolony"]
    ticket = get_ticket(l, capsys, selected)
    l.graph.update(memo="Changed after decision", m=4)
    assert run(l.args + selected + ["--apply", ticket], client=l.client) == 1
    assert l.graph["memo"] == "Changed after decision"
    capsys.readouterr()
    new_ticket = get_ticket(l, capsys, selected)
    assert run(l.args + selected + ["--apply", new_ticket], client=l.client) == 0
    assert l.graph["memo"] == "Q note"


def test_refused_write_does_not_advance_checkpoint_and_can_retry(linked, capsys):
    l = linked
    l.graph.update(name="Different")
    trial = ["--choose", "name=qolony"]
    ticket = get_ticket(l, capsys, trial)
    l.graph["reject"] = True
    assert run(l.args + trial + ["--apply", ticket], client=l.client) == 1
    capsys.readouterr()
    assert get_ticket(l, capsys, trial) == ticket
    l.graph["reject"] = False
    assert run(l.args + trial + ["--apply", ticket], client=l.client) == 0


def test_foreign_database_and_wrong_project_and_duplicate_pairs_rejected(
    linked, capsys
):
    l = linked
    before = l.db.read_bytes()
    assert run([*l.args[:2], "--state", str(l.db)], client=l.client) == 1
    assert before == l.db.read_bytes() and not l.calls
    l.graph["plan"] = "other"
    assert run(l.args, client=l.client) == 1 and all(m == "GET" for m, _ in l.calls)
    l.calls.clear()
    l.config["pairs"]["duplicated"] = dict(l.config["pairs"]["test"])
    l.path.write_text(json.dumps(l.config), encoding="utf-8")
    assert run(l.args, client=l.client) == 1 and not l.calls


def test_qolony_companion_endpoint_requires_pinned_primary_db_revision_and_authorized_operator(
    linked,
):
    l = linked
    endpoint = "/api/companions/" + l.db.name + "/tasks/" + l.task
    initial = l.app.get(endpoint, params={"user_id": l.user}).json()
    data = {
        "user_id": l.user,
        "field": "name",
        "value": "New",
        "expected_revision": initial["revision"],
    }
    assert (
        l.app.get(
            endpoint.replace(l.db.name, "other.db"), params={"user_id": l.user}
        ).status_code
        == 409
    )
    assert (
        l.app.get(
            endpoint.replace(l.task, "not-found"), params={"user_id": l.user}
        ).status_code
        == 404
    )
    assert l.app.get(endpoint, params={"user_id": "missing"}).status_code == 403
    outsider = next(u for u in l.rt.repository.list_users() if u.Id != l.user)
    assert l.app.get(endpoint, params={"user_id": outsider.Id}).status_code == 403
    assert (
        l.app.patch(endpoint, json={**data, "user_id": outsider.Id}).status_code == 403
    )
    assert l.app.patch(endpoint, json={**data, "user_id": "missing"}).status_code == 403
    assert (
        l.app.patch(endpoint, json={**data, "expected_revision": ""}).status_code == 422
    )
    assert (
        l.app.patch(endpoint, json={**data, "value": "  Invalid "}).status_code == 422
    )
    assert (
        l.app.patch(endpoint, json={**data, "expected_revision": "stale"}).status_code
        == 409
    )
    assert l.app.patch(endpoint, json=data).status_code == 200
    assert l.app.patch(endpoint, json={**data, "value": "lost"}).status_code == 409
    assert l.rt.repository.get_task(l.task).Name == "New"


@pytest.mark.parametrize("provider", ["azure-boards", "openproject"])
def test_cli_two_way_vendor_contracts(linked, capsys, provider):
    l = linked
    p = {"provider": provider, "token_env": "QOLONY_SYNC_TEST_TOKEN"}
    p.update(
        {"organization": "example", "project": "Pilot"}
        if provider == "azure-boards"
        else {"url": "https://project.example", "project_id": "7"}
    )
    l.config["connections"] = {"P": p}
    l.config["pairs"]["test"]["external_task"] = "27"
    l.path.write_text(json.dumps(l.config), encoding="utf-8")
    remote = {"title": "First", "note": "Note", "rev": 1}

    def route(req):
        if req.url.host == "127.0.0.1":
            return l.client.send(req)
        if provider == "azure-boards":
            if req.method == "GET":
                return httpx.Response(
                    200,
                    json={
                        "id": 27,
                        "rev": remote["rev"],
                        "fields": {
                            "System.Title": remote["title"],
                            "System.TeamProject": "Pilot",
                        },
                    },
                )
            test, field = json.loads(req.content)
            assert test == {"op": "test", "path": "/rev", "value": remote["rev"]}
            assert field["path"] == "/fields/System.Title"
            remote["title"] = field["value"]
        else:
            if req.method == "GET":
                return httpx.Response(
                    200,
                    json={
                        "id": 27,
                        "lockVersion": remote["rev"],
                        "subject": remote["title"],
                        "description": {"format": "markdown", "raw": remote["note"]},
                        "_links": {"project": {"href": "/api/v3/projects/7"}},
                    },
                )
            data = json.loads(req.content)
            assert data["lockVersion"] == remote["rev"]
            if "subject" in data:
                remote["title"] = data["subject"]
            else:
                remote["note"] = data["description"]["raw"]
        remote["rev"] += 1
        return httpx.Response(200, json={})

    with httpx.Client(transport=httpx.MockTransport(route)) as client:
        assert run(l.args, client=client) == 0
        ticket = json.loads(capsys.readouterr().out)["ticket"]
        assert run(l.args + ["--apply", ticket], client=client) == 0
        remote.update(title="External update", rev=2)
        assert run(l.args + ["--sync-once"], client=client) == 0
        assert l.rt.repository.get_task(l.task).Name == "External update"
        l.rt.service.rename_task(l.task, "QOLONY edit", operator_user_id=l.user)
        assert run(l.args + ["--sync-once"], client=client) == 0
        assert remote["title"] == "QOLONY edit"
        if provider == "openproject":
            l.rt.service.set_task_memo(l.task, "**source**", operator_user_id=l.user)
            assert run(l.args + ["--sync-once"], client=client) == 0
            assert remote["note"] == "**source**"
