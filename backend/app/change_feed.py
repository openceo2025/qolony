"""データが変わったことを、開いている画面へ知らせる（2026-12-10 社長要望）。

以前の画面は、編集していなくても 5〜15 秒ごとにサーバーへ問い合わせていた
（ヘルス 10 秒・同期の状態 5 秒・競合 5 秒・巣の外ではタスク全件 15 秒・本日の集計 5 秒）。
1台で毎分 40 回ほどになり、何百人で開くとサーバーが問い合わせに答えるだけで埋まる。

今の流れ:
- SQLite へ書いて確定（commit）したときだけ、変わった表から「種類（topic）」の番号を1つ進める。
  書き込みは SQLAlchemy のエンジンの段で拾う（INSERT / UPDATE / DELETE の表名）。サービス層の書き方に
  依らず、夜間同期などのバックグラウンド処理の書き込みも拾える。確定しなかった書き込み（rollback）は知らせない。
- 画面は Server-Sent Events（/api/changes/stream）を1本だけ開いて待つ。種類の番号が変わったら知らせが届き、
  その種類のデータだけ読み直す。何も変わらなければ、25 秒ごとの ping（同じ線の中の数十バイト）のほかは
  何も流れない。ping は、途中の中継（開発用の Vite など）が線を半開きのまま残しても、画面が 70 秒の無音で
  サーバーが止まったことに気づくためのもの。
- タスク一覧は TaskViewCache が組み立てた結果を全員で使い回し、前回からの差分だけを返す（/api/tasks/delta）。
  1人が1件完了しても、ほかの画面へ流れるのは変わった数件だけ（以前は全員が全件を取り直していた）。
- 別のプロセス（手で動かす同期 CLI など）の書き込みは、ExternalWriteWatch が SQLite の data_version で気づく。
- 日付が変わったら DayChangeWatch が知らせる（期日までの日数や「本日のタスク」は書き込みが無くても変わる）。
  組み立て直したら知らせの無い変更が見つかったとき（拾えなかった書き込み・「更新」ボタン）も、全員へ知らせる。

落とし穴: 画面を開いただけで DB へ書く処理があると、書く → 知らせる → 全員が読み直す → また書く、と回り続ける。
読むときに作り直すだけの記録（進捗の履歴）は知らせない表にしてある。読むだけの API で番号が動かないことは
tests/api/test_change_feed.py が確かめる。
"""

from __future__ import annotations

import asyncio
from collections import deque
from dataclasses import dataclass
from datetime import date
import json
import random
import re
import threading
import time
from typing import Any, AsyncIterator, Callable, Iterable
import uuid

from sqlalchemy import event
from sqlalchemy.engine import Engine

TOPICS: tuple[str, ...] = ("tasks", "members", "colony", "work", "sync", "meta")

# 表 → 知らせる種類。ここに無い表は念のため全部の種類を進める。
TABLE_TOPICS: dict[str, tuple[str, ...]] = {
    "Tasks": ("tasks",),
    # 見積を直した記録。必ず Tasks と同時に書くので、知らせはタスクと同じ。
    "TaskEstimateChanges": ("tasks",),
    # 担当を替えた記録。必ず Tasks と同時に書く。
    "TaskAssigneeChanges": ("tasks",),
    # 担当者名はタスク一覧にも出る。役職は巣にも出る。
    "Users": ("tasks", "members", "colony", "meta"),
    "MemberProfiles": ("members",),
    "MemberDayConfigs": ("members", "work"),
    # CrashZonePct はタスクの信号に効く。
    "Projects": ("tasks", "meta"),
    "TimerSessions": ("work",),
    "RawWorklogs": ("work",),
    "DailyTaskActuals": ("work",),
    "DailyAttendances": ("work",),
    "MonthlyEducationRates": ("members",),
    "ColonyTeams": ("colony",),
    "ColonyTeamMembers": ("colony",),
    "ColonyPlacements": ("colony",),
    "ColonyPolicies": ("colony",),
    # 進捗の履歴は画面を開いたときにも作り直す（読むと書く）。元になるタスクの変更は "tasks" で知らせる。
    "DailyProgressSnapshots": (),
    "ProgressRateHistories": (),
    # 画面に出ない内部の表（送信待ちの同期ジョブ・合意記録・マイグレーション）。
    "IQuavisSyncJobs": (),
    "IQuavisTaskBaselines": (),
    "alembic_version": (),
}

# AppState は鍵ごとに決める（日付の記録など内部の値で画面を読み直させない）。知らない鍵は STATE_DEFAULT。
STATE_TOPICS: dict[str, tuple[str, ...]] = {
    # 競合・同期対象外の印はタスク一覧にも出る。
    "IQuavisTaskConflictStateV1": ("tasks", "sync"),
    "IQuavisSyncExcludedRootTaskIdsV1": ("tasks", "sync"),
    "IQuavisLatestSyncEvent": ("sync",),
    "MembersRemovedInAppV1": ("members",),
    "IQuavisLastPullAt": (),
    "IQuavisEditorLastDailySyncDate": (),
    "LastDailyActualFinalizeDate": (),
    "LastDailySnapshotDate": (),
    "DemoSeedTasksV2": (),
    "DemoSeedAttendanceV1": (),
    "DemoSeedHistoryV1": (),
}
STATE_DEFAULT: tuple[str, ...] = ("tasks", "sync")

# 別のプロセスが書いたときに知らせる種類（中身が分からないので、同期 CLI が書くものを広めに）。
EXTERNAL_TOPICS: tuple[str, ...] = ("tasks", "sync", "members", "work")

_WRITE = re.compile(
    r'^\s*(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+["`\[]?(\w+)',
    re.IGNORECASE,
)
_PENDING = "qolony_changed_topics"


def topics_for_tables(tables: Iterable[str]) -> set[str]:
    found: set[str] = set()
    for table in tables:
        found.update(TABLE_TOPICS.get(table, TOPICS))
    return found


def written_table(statement: str) -> str | None:
    """書き込みの SQL なら表名を返す。読むだけの SQL は None。"""
    match = _WRITE.match(statement)
    return match.group(1) if match else None


def topics_for_state(parameters: Any) -> tuple[str, ...]:
    """AppState への書き込みの引数から鍵を探し、知らせる種類を決める。"""
    rows = parameters if isinstance(parameters, list) else [parameters]
    found: set[str] = set()
    known = False
    for row in rows:
        values = row.values() if isinstance(row, dict) else row if isinstance(row, (tuple, list)) else ()
        for value in values:
            if isinstance(value, str) and value in STATE_TOPICS:
                found.update(STATE_TOPICS[value])
                known = True
    return tuple(found) if known else STATE_DEFAULT


def topics_for_write(statement: str, parameters: Any) -> tuple[str, ...] | None:
    """書き込みなら知らせる種類（空もある）。読むだけなら None。"""
    table = written_table(statement)
    if table is None:
        return None
    if table == "AppState":
        return topics_for_state(parameters)
    return TABLE_TOPICS.get(table, TOPICS)


class ChangeFeed:
    """種類ごとの変更番号。スレッドから進め、イベントループで待つ。"""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._versions = {topic: 0 for topic in TOPICS}
        # サーバーを起動し直したら変わる。画面は番号を比べ直す代わりに全部読み直す。
        self.boot = uuid.uuid4().hex
        # このプロセスが書いて確定した回数（知らせない表も数える）。ExternalWriteWatch が使う。
        self.own_writes = 0
        self._loop: asyncio.AbstractEventLoop | None = None
        self._wake: asyncio.Event | None = None
        self.closing = False

    def versions(self) -> dict[str, int]:
        with self._lock:
            return dict(self._versions)

    def bump(self, topics: Iterable[str]) -> None:
        picked = [topic for topic in topics if topic in self._versions]
        if not picked:
            return
        with self._lock:
            for topic in picked:
                self._versions[topic] += 1
        self._notify()

    def bump_all(self) -> None:
        self.bump(TOPICS)

    def close_streams(self) -> None:
        """サーバーを止めるとき、待っている知らせの流れを閉じる（閉じないと終了が待たされる）。"""
        self.closing = True
        self._notify()

    # --- イベントループ側 ---

    def waiter(self) -> asyncio.Event:
        """次の変更で立つ旗。番号を読む前に受け取り、読んでから待つ（その間の変更を取りこぼさない）。"""
        loop = asyncio.get_running_loop()
        if self._loop is not loop or self._wake is None:
            self._loop = loop
            self._wake = asyncio.Event()
        return self._wake

    def _notify(self) -> None:
        loop = self._loop
        if loop is None or loop.is_closed():
            return
        try:
            loop.call_soon_threadsafe(self._fire)
        except RuntimeError:
            # ループが止まった直後。知らせる相手がいない。
            pass

    def _fire(self) -> None:
        wake = self._wake
        self._wake = asyncio.Event()
        if wake is not None:
            wake.set()

    # --- エンジン側 ---

    def _after_execute(self, conn: Any, _cursor: Any, statement: str, parameters: Any, *_args: Any) -> None:
        topics = topics_for_write(statement, parameters)
        if topics is not None:
            conn.info.setdefault(_PENDING, set()).update(topics)

    def _on_commit(self, conn: Any) -> None:
        topics = conn.info.pop(_PENDING, None)
        if topics is None:
            return
        with self._lock:
            self.own_writes += 1
        self.bump(topics)

    def _on_rollback(self, conn: Any) -> None:
        conn.info.pop(_PENDING, None)

    def install(self) -> None:
        """すべてのエンジン（運用・試しの DB・テスト）の書き込みを拾う。何度呼んでも1回だけ付ける。"""
        if event.contains(Engine, "commit", self._on_commit):
            return
        event.listen(Engine, "after_cursor_execute", self._after_execute)
        event.listen(Engine, "commit", self._on_commit)
        event.listen(Engine, "rollback", self._on_rollback)


FEED = ChangeFeed()


class ExternalWriteWatch:
    """別のプロセス（手で動かす同期 CLI など）が同じ DB へ書いたことに気づく。

    SQLite の PRAGMA data_version は、ほかの接続が確定するたびに変わる（このプロセスの別の接続も含む）。
    直前の2回の間にこのプロセスが1回も書いていないのに変わったら、ほかのプロセスが書いたと分かる。
    2回分見るのは、確定の知らせ（commit の event）が実際の確定より少し先に来るため。
    このプロセスも同じころに書いていたら見分けられず、そのときは知らせない（自分の書き込みは知らせ済み）。
    """

    def __init__(self, feed: ChangeFeed = FEED) -> None:
        self.feed = feed
        self._engine: Engine | None = None
        self._conn: Any = None
        self._version: int | None = None
        self._own: int | None = None
        self._own_before: int | None = None

    def check(self, engine: Engine) -> bool:
        if engine is not self._engine:
            self.close()
            self._engine = engine
            self._conn = engine.raw_connection()
        cursor = self._conn.cursor()
        try:
            cursor.execute("PRAGMA data_version")
            version = int(cursor.fetchone()[0])
        finally:
            cursor.close()
        # 番号を読んでから自分の書き込み回数を読む（逆だと、その間の自分の確定を他人の書き込みと取り違える）。
        own = self.feed.own_writes
        quiet = own == self._own == self._own_before
        external = self._version is not None and version != self._version and quiet
        self._own_before, self._own, self._version = self._own, own, version
        if external:
            self.feed.bump(EXTERNAL_TOPICS)
        return external

    def close(self) -> None:
        if self._conn is not None:
            try:
                self._conn.close()
            except Exception:
                pass
        self._engine = None
        self._conn = None
        self._version = self._own = self._own_before = None


# 日付で中身が変わる種類。タスクの信号（期日まで何日か）と、今日の仕事・集計。
DAY_TOPICS = ("tasks", "work")


class DayChangeWatch:
    """日付が変わったら、日付で中身が変わる種類を知らせる。

    画面は知らせが来たときしか読み直さない。知らせが無いと、開いたまま夜を越えた画面は、だれかが何かを
    変えるまで昨日の信号や昨日の「本日のタスク」を出し続ける（以前は数秒ごとに問い合わせていたので起きなかった）。
    """

    def __init__(self, feed: ChangeFeed = FEED, today: Callable[[], date] = date.today) -> None:
        self.feed = feed
        self._today = today
        self._day: date | None = None

    def check(self) -> bool:
        day = self._today()
        changed = self._day is not None and day != self._day
        self._day = day
        if changed:
            self.feed.bump(DAY_TOPICS)
        return changed


def _sse(kind: str, payload: dict[str, Any]) -> str:
    return f"event: {kind}\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"


async def event_stream(
    feed: ChangeFeed,
    database: Callable[[], str],
    *,
    keepalive: float = 25.0,
    gather: float = 0.15,
    lifetime: float = 60 * 60,
) -> AsyncIterator[str]:
    """知らせの流れ。最初に hello（今の番号）、変わるたびに change を送る。

    - gather: 続けて来る変更（1回の完了で親の集計まで書く等）を少し待ってまとめる。
    - keepalive: 何も無いときに ping を送る間隔（同じ線の中の数十バイト。新しい問い合わせではない）。
      画面はこれが届かなくなったら線が死んだとみなしてつなぎ直す（スリープ明け・途中の機器だけが切れた等）。
      コメント行（": ..."）はブラウザが画面へ渡さないので、名前付きの event にしている。
    - lifetime: 1本の流れの寿命。切れたら画面がつなぎ直し、hello で番号を比べ直す。
      つなぎ直すたびにサーバーの画面へ1行出るので、長めにしてある。
    """
    loop = asyncio.get_running_loop()
    deadline = loop.time() + lifetime
    # 切れたときにブラウザがつなぎ直すまでの待ち。サーバーを起動し直したとき何百台が一度に来ないよう、ばらす。
    yield f"retry: {random.randint(2000, 6000)}\n\n"
    wake = feed.waiter()
    sent = feed.versions()
    yield _sse("hello", {"boot": feed.boot, "db": database(), "versions": sent})
    while not feed.closing and loop.time() < deadline:
        try:
            await asyncio.wait_for(wake.wait(), timeout=keepalive)
        except asyncio.TimeoutError:
            yield "event: ping\ndata: {}\n\n"
            wake = feed.waiter()
            continue
        if feed.closing:
            break
        await asyncio.sleep(gather)
        wake = feed.waiter()
        current = feed.versions()
        if current == sent:
            continue
        changed = sorted(topic for topic in current if current[topic] != sent.get(topic))
        sent = current
        yield _sse("change", {"boot": feed.boot, "db": database(), "versions": current, "topics": changed})


def _dumps(value: Any) -> bytes:
    # FastAPI の JSONResponse と同じ書き方（NaN は通さない）。
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")


@dataclass
class _Entry:
    version: int
    changed: set[str]
    deleted: set[str]


class TaskViewCache:
    """タスク一覧（/api/tasks の行）を組み立てて覚え、前回からの差分を返す。

    組み立て（1.1万件で約 0.3 秒）はタスクが変わったときに1回だけ。その後は全員が使い回す。
    全件の JSON も覚えておき、開いた直後の全件読み込みは組み立ても変換もせずに返す。
    version はこの覚えの番号（key ごと）。画面は key と version を持ち、差分だけを受け取る。
    """

    JOURNAL = 256
    # 同じ日でも、長く組み立て直していなければ念のため組み立て直す（拾えなかった変更への保険）。
    MAX_AGE = 600.0

    def __init__(self, owner: Any, build: Callable[[], list[dict[str, Any]]], feed: ChangeFeed = FEED) -> None:
        self.owner = owner
        self.key = uuid.uuid4().hex
        self._build = build
        self._feed = feed
        self._lock = threading.Lock()
        self._rows: dict[str, dict[str, Any]] = {}
        self._order: list[str] = []
        self._json: bytes | None = None
        self.version = 0
        self._seen_topic = -1
        self._day: date | None = None
        self._built_at = 0.0
        self._journal: deque[_Entry] = deque(maxlen=self.JOURNAL)

    def _stale(self) -> bool:
        return (
            self.version == 0
            or self._feed.versions()["tasks"] != self._seen_topic
            # 信号（期日まで何日か）は日付で変わる。
            or date.today() != self._day
            or time.monotonic() - self._built_at > self.MAX_AGE
        )

    def refresh(self, *, force: bool = False) -> None:
        if not force and not self._stale():
            return
        unannounced = False
        with self._lock:
            if not force and not self._stale():
                return
            # 組み立てを始める前の番号を覚える。組み立て中に書かれた変更は、次の問い合わせで拾い直す。
            topic = self._feed.versions()["tasks"]
            rows = self._build()
            fresh = {row["Id"]: row for row in rows}
            changed = {task_id for task_id, row in fresh.items() if self._rows.get(task_id) != row}
            deleted = {task_id for task_id in self._rows if task_id not in fresh}
            order = [row["Id"] for row in rows]
            moved = bool(changed or deleted or order != self._order)
            if moved or self.version == 0:
                # 知らせの無いまま変わっていた（日付が変わった・拾えなかった別のプロセスの書き込み・「更新」ボタン）
                # ときは、ほかの画面へも知らせる。知らせ済みの変更（番号が進んでいた）なら、もう読みに来る。
                unannounced = moved and self.version > 0 and topic == self._seen_topic
                self.version += 1
                self._journal.append(_Entry(self.version, changed, deleted))
                self._json = None
            self._rows = fresh
            self._order = order
            self._seen_topic = topic
            self._day = date.today()
            self._built_at = time.monotonic()
        if unannounced:
            self._feed.bump(("tasks",))

    def _full_json(self) -> bytes:
        if self._json is None:
            self._json = _dumps([self._rows[task_id] for task_id in self._order])
        return self._json

    def _needs_full(self, key: str | None, since: int | None) -> bool:
        oldest = self._journal[0].version - 1 if self._journal else self.version
        return key != self.key or since is None or since > self.version or since < oldest

    def _changes_since(self, since: int) -> tuple[list[dict[str, Any]], list[str]]:
        changed: set[str] = set()
        deleted: set[str] = set()
        for entry in self._journal:
            if entry.version > since:
                changed |= entry.changed
                deleted |= entry.deleted
        rows = [self._rows[task_id] for task_id in self._order if task_id in changed]
        gone = sorted(task_id for task_id in deleted | changed if task_id not in self._rows)
        return rows, gone

    def snapshot(self, *, force: bool = False) -> list[dict[str, Any]]:
        self.refresh(force=force)
        with self._lock:
            return [self._rows[task_id] for task_id in self._order]

    def snapshot_body(self, *, force: bool = False) -> bytes:
        self.refresh(force=force)
        with self._lock:
            return self._full_json()

    def delta(self, key: str | None, since: int | None, *, force: bool = False) -> dict[str, Any]:
        """since（画面が持っている version）からの差分。続きが分からなければ全件（full）。"""
        self.refresh(force=force)
        with self._lock:
            head = {"key": self.key, "version": self.version}
            if self._needs_full(key, since):
                return {**head, "full": True, "tasks": [self._rows[task_id] for task_id in self._order], "deleted": []}
            rows, gone = self._changes_since(since or 0)
            return {**head, "full": False, "tasks": rows, "deleted": gone}

    def delta_body(self, key: str | None, since: int | None, *, force: bool = False) -> bytes:
        """delta と同じ中身の JSON。全件のときは覚えている JSON をそのまま使う。"""
        self.refresh(force=force)
        with self._lock:
            if self._needs_full(key, since):
                head = _dumps({"key": self.key, "version": self.version, "full": True, "deleted": []})
                return head[:-1] + b',"tasks":' + self._full_json() + b"}"
            rows, gone = self._changes_since(since or 0)
            return _dumps({"key": self.key, "version": self.version, "full": False, "tasks": rows, "deleted": gone})
