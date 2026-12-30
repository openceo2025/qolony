"""例: python -m app.companions.cli sync.json design --state ./sync-state.sqlite"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sqlite3
import sys
import time
from contextlib import contextmanager
from dataclasses import asdict
from pathlib import Path

import httpx

from .model import Pair, SyncError, execute, preview
from .providers import AzureBoards, OpenProject, Planner, Qolony, segment

APP_ID = 0x514F504D


def build_pair(config, alias, client):
    q, links, providers = config["qolony"], config["pairs"], config["connections"]
    if (
        not isinstance(links, dict)
        or not isinstance(providers, dict)
        or alias not in links
    ):
        raise SyncError("対象の pair が構成にありません")
    seen_local, seen_remote = set(), set()
    for item in links.values():
        p = providers[item["connection"]]
        origin = target(p)
        # 別名の接続を使って同じ相手を誤って二重登録しない。
        left, right = (origin, item["qolony_task"]), (origin, item["external_task"])
        if left in seen_local or right in seen_remote:
            raise SyncError("同じ接続先で重複したペア ID があります")
        seen_local.add(left)
        seen_remote.add(right)
    item = links[alias]
    p = providers[item["connection"]]
    var = p["token_env"]
    if not re.fullmatch(r"QOLONY_SYNC_[A-Z0-9_]+", var) or not os.environ.get(var):
        raise SyncError("token_env で指定した環境変数がありません")
    task, token, provider = item["external_task"], os.environ[var], p["provider"]
    if provider == "planner":
        remote = Planner(client, task, p["plan_id"], token)
    elif provider == "azure-boards":
        remote = AzureBoards(client, task, p["organization"], p["project"], token)
    else:
        remote = OpenProject(client, task, p["url"], p["project_id"], token)
    local = Qolony(client, q["url"], q["database"], item["qolony_task"], q["user_id"])
    identity = (local.url, q["user_id"], target(p), task)
    key = hashlib.sha256(
        json.dumps(identity, ensure_ascii=False, separators=(",", ":")).encode()
    ).hexdigest()
    return Pair(key, local, remote)


def target(p):
    kind = p["provider"]
    if kind == "planner":
        return (kind, segment(p["plan_id"]))
    if kind == "azure-boards":
        return (kind, segment(p["organization"]).lower(), segment(p["project"]))
    if kind == "openproject":
        return (kind, p["url"].rstrip("/"), segment(p["project_id"]))
    raise SyncError("未対応の provider です")


@contextmanager
def state(path, *, write=False):
    # 会社のタスク本文も基準値に含まれる。専用ファイル以外には一切書かない。
    path = Path(path).resolve()
    created = False
    if not path.exists():
        if not write:
            yield None
            return
        try:
            fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            os.close(fd)
            created = True
        except FileExistsError:
            pass
    db = sqlite3.connect(
        path.as_uri() + ("?mode=rw" if write else "?mode=ro"), uri=True, timeout=3
    )
    try:
        if write:
            db.execute("BEGIN IMMEDIATE")
        if created:
            db.execute(f"PRAGMA application_id={APP_ID}")
            db.execute(
                "CREATE TABLE links (pair TEXT PRIMARY KEY, fields TEXT NOT NULL)"
            )
            # 外部通信の失敗でも、初回に作成した空の専用DBは再利用できるようにする。
            db.commit()
            db.execute("BEGIN IMMEDIATE")
        elif db.execute("PRAGMA application_id").fetchone()[0] != APP_ID:
            raise SyncError(
                "専用の同期状態ファイルではありません。QOLONY のDBは指定しないでください"
            )
        yield db
        if write:
            db.commit()
    finally:
        db.close()


def load(db, key):
    row = (
        db.execute("SELECT fields FROM links WHERE pair=?", (key,)).fetchone()
        if db is not None
        else None
    )
    result = json.loads(row[0]) if row else {}
    if not isinstance(result, dict) or any(
        k not in ("name", "memo") or not isinstance(v, str) for k, v in result.items()
    ):
        raise SyncError("同期状態が壊れています。コピーを保全してください")
    return result


def choice(value):
    if value not in {
        f"{f}={s}" for f in ("name", "memo") for s in ("qolony", "external")
    }:
        raise argparse.ArgumentTypeError(
            "name=qolony または memo=external 等を指定してください"
        )
    return value.split("=")


def main(argv=None, *, client=None):
    parser = argparse.ArgumentParser(
        description="指定ペアを項目単位で比較します。既定は読み取りのみ。"
    )
    parser.add_argument("config", type=Path)
    parser.add_argument("pair", help="設定内のペア名")
    parser.add_argument(
        "--state",
        type=Path,
        required=True,
        help="専用のローカル SQLite、QOLONY DB とは別",
    )
    parser.add_argument(
        "--choose",
        type=choice,
        action="append",
        default=[],
        help="競合の採用元。プレビューと適用の両方に指定",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--apply", metavar="SHA256", help="直前に表示した同一プレビューに限って適用"
    )
    mode.add_argument(
        "--sync-once",
        action="store_true",
        help="初回確認済みペアだけ、安全な差分を1回同期",
    )
    mode.add_argument(
        "--watch",
        type=int,
        metavar="SECONDS",
        help="初回確認済みペアだけ周期同期（30秒以上）",
    )
    args = parser.parse_args(argv)
    client_owned = client is None
    if client_owned:
        client = httpx.Client(timeout=12, trust_env=False, follow_redirects=False)
    try:
        conf = json.loads(args.config.read_text(encoding="utf-8-sig"))
        pair = build_pair(conf, args.pair, client)
        choices = dict(args.choose)
        if len(choices) != len(args.choose):
            raise SyncError("採用元が二重に指定されています")
        auto = args.sync_once or args.watch is not None
        if auto and choices:
            raise SyncError("自動同期では競合の採用元を指定できません")
        if args.watch is not None and args.watch < 30:
            raise SyncError("監視間隔は30秒以上にしてください")
        while True:
            with state(args.state) as db:
                baseline = load(db, pair.key)
            plan = preview(pair, baseline, choices)
            conflicts = [c.field for c in plan.changes if c.action == "conflict"]
            if auto and baseline.keys() != plan.remote.fields.keys():
                raise SyncError(
                    "このペアの全項目を確認した基準値がありません。先にプレビューと --apply を実行してください"
                )
            if not auto and args.apply is None:
                print(
                    json.dumps(
                        {
                            "pair": args.pair,
                            "target": target(
                                conf["connections"][
                                    conf["pairs"][args.pair]["connection"]
                                ]
                            ),
                            "qolony_task": conf["pairs"][args.pair]["qolony_task"],
                            "external_task": conf["pairs"][args.pair]["external_task"],
                            "changes": [asdict(c) for c in plan.changes],
                            "ticket": plan.ticket,
                        },
                        ensure_ascii=False,
                        indent=2,
                    )
                )
            elif not auto or any(
                c.action in {"pull", "push"}
                or baseline.get(c.field) != c.qolony
                and c.action == "same"
                for c in plan.changes
            ):
                if not auto and args.apply != plan.ticket:
                    raise SyncError(
                        "プレビュー後に値・版・対象が変わっています。書き込まず終了しました"
                    )
                with state(args.state, write=True) as db:
                    if load(db, pair.key) != baseline:
                        raise SyncError(
                            "別の同期が先に確定しました。再プレビューしてください"
                        )
                    confirmed = execute(pair, plan, baseline)
                    db.execute(
                        "INSERT INTO links VALUES (?,?) ON CONFLICT(pair) DO UPDATE SET fields=excluded.fields",
                        (pair.key, json.dumps(confirmed, ensure_ascii=False)),
                    )
                print(
                    json.dumps(
                        {
                            "pair": args.pair,
                            "verified": [
                                c.field for c in plan.changes if c.action != "conflict"
                            ],
                            "conflicts": conflicts,
                        },
                        ensure_ascii=False,
                    ),
                    flush=True,
                )
            if auto and conflicts:
                print(
                    "同じ項目が両側で変更されています。プレビューで確認してください: "
                    + ", ".join(conflicts),
                    file=sys.stderr,
                )
            if args.watch is None or conflicts:
                return 2 if conflicts else 0
            time.sleep(args.watch)
    except KeyboardInterrupt:
        return 130
    except SyncError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    except (
        OSError,
        ValueError,
        TypeError,
        KeyError,
        AttributeError,
        sqlite3.Error,
    ) as exc:
        print(
            f"構成・状態ファイル・API の応答を確認してください ({type(exc).__name__})",
            file=sys.stderr,
        )
        return 1
    finally:
        if client_owned:
            client.close()


if __name__ == "__main__":
    raise SystemExit(main())
