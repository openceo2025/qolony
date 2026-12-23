"""ベンダーが公開している API のうち、更新前のバージョンを指定できるものだけを使用する。"""

from __future__ import annotations

import re
from ipaddress import ip_address
from urllib.parse import quote, urlsplit

import httpx

from .model import Snapshot, SyncError


def segment(value: str) -> str:
    if (
        not isinstance(value, str)
        or not value.strip()
        or value in {".", ".."}
        or any(c in "/\\?#%\r\n" for c in value)
    ):
        raise SyncError("識別子が空、または利用できない文字を含んでいます")
    return quote(value, safe="")


def numeric(value: str) -> str:
    if not isinstance(value, str) or not re.fullmatch(r"[1-9][0-9]*", value):
        raise SyncError("正の数値 ID が必要です")
    return value


def base_url(value: str, *, local: bool = False) -> str:
    u = urlsplit(value)
    if (
        not u.hostname
        or u.username is not None
        or u.password is not None
        or u.query
        or u.fragment
        or "\\" in value
    ):
        raise SyncError("URL に資格情報・クエリ等は指定できません")
    try:
        loopback = ip_address(u.hostname).is_loopback
    except ValueError:
        loopback = u.hostname == "localhost"
    if u.scheme != "https" and not (local and loopback and u.scheme == "http"):
        raise SyncError("HTTPS が必要です（QOLONY のループバックだけ HTTP 可）")
    return value.rstrip("/")


def text(obj: dict, key: str) -> str:
    value = obj.get(key)
    if not isinstance(value, str):
        raise SyncError("必須テキストが応答にありません: " + key)
    return value


def version(obj: dict, key: str):
    v = obj.get(key)
    if type(v) is not int or v < 0:
        raise SyncError("更新版番号を検証できません")
    return v


class Gateway:
    def __init__(self, client: httpx.Client):
        self.client = client

    def request(self, method, url, **kwargs):
        try:
            response = self.client.request(
                method, url, follow_redirects=False, **kwargs
            )
        except httpx.RequestError as e:
            raise SyncError(
                "通信結果を確認できません。書き込みの再送前に再プレビューしてください"
            ) from e
        if not 200 <= response.status_code < 300:
            detail = {
                404: "対応先がありません。削除は伝播しません",
                403: "権限または対象範囲を確認してください",
                401: "認証を確認してください",
                409: "競合しました。再プレビューしてください",
                412: "版が変わりました。再プレビューしてください",
                429: "利用制限です。時間を置いて再プレビューしてください",
            }.get(response.status_code, "処理を中断しました")
            raise SyncError(f"HTTP {response.status_code}: {detail}")
        return response

    def get(self, url, **kwargs):
        try:
            result = self.request("GET", url, **kwargs).json()
        except ValueError as e:
            if isinstance(e, SyncError):
                raise
            raise SyncError("JSON 応答ではありません") from e
        if not isinstance(result, dict):
            raise SyncError("想定外の応答です")
        return result


class Qolony(Gateway):
    def __init__(self, client, url, database, task, user):
        super().__init__(client)
        self.task, self.user = task, user
        self.url = f"{base_url(url, local=True)}/api/companions/{segment(database)}/tasks/{segment(task)}"
        segment(user)

    def read(self):
        d = self.get(self.url, params={"user_id": self.user})
        if d.get("id") != self.task or not text(d, "revision"):
            raise SyncError("QOLONY の対応先を確認できません")
        return Snapshot(
            {f: text(d, f) for f in ("name", "memo")}, {"task": d["revision"]}
        )

    def write(self, current, field, value):
        self.request(
            "PATCH",
            self.url,
            json={
                "user_id": self.user,
                "expected_revision": current.versions["task"],
                "field": field,
                "value": value,
            },
        )


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


class Planner(Gateway):
    def __init__(self, client, task, plan, token):
        super().__init__(client)
        self.url = f"https://graph.microsoft.com/v1.0/planner/tasks/{segment(task)}"
        self.task, self.plan, self.headers = task, plan, bearer(token)

    def read(self):
        t = self.get(self.url, headers=self.headers)
        if t.get("id") != self.task or t.get("planId") != self.plan:
            raise SyncError("Planner のタスクまたはプランが設定と異なります")
        d = self.get(self.url + "/details", headers=self.headers)
        if d.get("id") != self.task:
            raise SyncError("Planner の詳細 ID が一致しません")
        versions = {"name": text(t, "@odata.etag"), "memo": text(d, "@odata.etag")}
        if any(not v or v == "*" for v in versions.values()):
            raise SyncError("Planner の個別の ETag が必要です")
        return Snapshot(
            {"name": text(t, "title"), "memo": text(d, "description")}, versions
        )

    def write(self, current, field, value):
        url, attr = (
            (self.url, "title")
            if field == "name"
            else (self.url + "/details", "description")
        )
        self.request(
            "PATCH",
            url,
            headers={**self.headers, "If-Match": current.versions[field]},
            json={attr: value},
        )


class AzureBoards(Gateway):
    def __init__(self, client, task, organization, project, token):
        super().__init__(client)
        self.url = f"https://dev.azure.com/{segment(organization)}/{segment(project)}/_apis/wit/workitems/{numeric(task)}"
        self.task, self.project, self.headers = task, project, bearer(token)

    def read(self):
        t = self.get(
            self.url,
            params={"api-version": "7.1", "fields": "System.TeamProject,System.Title"},
            headers=self.headers,
        )
        fields = t.get("fields")
        if (
            str(t.get("id")) != self.task
            or not isinstance(fields, dict)
            or fields.get("System.TeamProject") != self.project
        ):
            raise SyncError("Azure Boards の ID またはプロジェクトが一致しません")
        return Snapshot(
            {"name": text(fields, "System.Title")}, {"task": version(t, "rev")}
        )

    def write(self, current, field, value):
        if field != "name":
            raise SyncError("Azure Boards は名称のみ対応しています")
        self.request(
            "PATCH",
            self.url,
            params={"api-version": "7.1"},
            headers={**self.headers, "Content-Type": "application/json-patch+json"},
            json=[
                {"op": "test", "path": "/rev", "value": current.versions["task"]},
                {"op": "add", "path": "/fields/System.Title", "value": value},
            ],
        )


class OpenProject(Gateway):
    def __init__(self, client, task, url, project, token):
        super().__init__(client)
        self.url = f"{base_url(url)}/api/v3/work_packages/{numeric(task)}"
        self.task, self.project, self.auth = (
            task,
            numeric(project),
            httpx.BasicAuth("apikey", token),
        )

    def read(self):
        p = self.get(self.url, auth=self.auth)
        link = p.get("_links", {}).get("project", {}).get("href", "")
        if (
            str(p.get("id")) != self.task
            or not isinstance(link, str)
            or not urlsplit(link).path.endswith("/api/v3/projects/" + self.project)
        ):
            raise SyncError("OpenProject の ID またはプロジェクトが一致しません")
        d = p.get("description")
        if not isinstance(d, dict) or d.get("format") not in {"markdown", "plain"}:
            raise SyncError("OpenProject の説明文形式は対応外です")
        return Snapshot(
            {"name": text(p, "subject"), "memo": text(d, "raw")},
            {"task": version(p, "lockVersion"), "format": d["format"]},
        )

    def write(self, current, field, value):
        payload = (
            {"subject": value}
            if field == "name"
            else {"description": {"raw": value, "format": current.versions["format"]}}
        )
        self.request(
            "PATCH",
            self.url,
            auth=self.auth,
            json={"lockVersion": current.versions["task"], **payload},
        )
