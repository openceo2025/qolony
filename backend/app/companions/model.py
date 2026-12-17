from __future__ import annotations

import hashlib
import json
from dataclasses import asdict, dataclass
from typing import Protocol


class SyncError(ValueError):
    pass


@dataclass(frozen=True)
class Snapshot:
    fields: dict[str, str]
    versions: dict[str, str | int]


class Peer(Protocol):
    def read(self) -> Snapshot: ...
    def write(self, current: Snapshot, field: str, value: str) -> None: ...


@dataclass(frozen=True)
class Change:
    field: str
    base: str | None
    qolony: str
    external: str
    action: str


def compare(
    base: dict[str, str], local: Snapshot, remote: Snapshot, choices: dict[str, str]
) -> list[Change]:
    if (
        not remote.fields
        or not remote.fields.keys() <= local.fields.keys()
        or choices.keys() - remote.fields.keys()
    ):
        raise SyncError("対応していない項目があります")
    changes = []
    for field, rv in sorted(remote.fields.items()):
        lv, bv = local.fields[field], base.get(field)
        if lv == rv:
            action = "same"
        elif field in base and lv == bv:
            action = "pull"
        elif field in base and rv == bv:
            action = "push"
        else:
            action = {"qolony": "push", "external": "pull"}.get(
                choices.get(field), "conflict"
            )
        if field in choices and (lv == rv or field in base and bv in (lv, rv)):
            raise SyncError(
                f"{field}: この項目は競合ではありません。選択を外して再確認してください"
            )
        changes.append(Change(field, bv, lv, rv, action))
    return changes


@dataclass
class Pair:
    key: str
    local: Peer
    remote: Peer


@dataclass
class Plan:
    key: str
    local: Snapshot
    remote: Snapshot
    changes: list[Change]

    @property
    def ticket(self) -> str:
        value = json.dumps(
            asdict(self), ensure_ascii=False, sort_keys=True, separators=(",", ":")
        )
        return hashlib.sha256(value.encode()).hexdigest()


def preview(pair: Pair, baseline: dict[str, str], choices: dict[str, str]) -> Plan:
    local, remote = pair.local.read(), pair.remote.read()
    return Plan(pair.key, local, remote, compare(baseline, local, remote, choices))


def execute(pair: Pair, plan: Plan, baseline: dict[str, str]) -> dict[str, str]:
    # 項目別に直前の値を読み直す。直後の変更は各サービス自身のリビジョン検査で止める。
    for change in plan.changes:
        if change.action not in {"pull", "push"}:
            continue
        target, source = (
            (pair.local, pair.remote)
            if change.action == "pull"
            else (pair.remote, pair.local)
        )
        old, desired = (
            (change.qolony, change.external)
            if change.action == "pull"
            else (change.external, change.qolony)
        )
        source_now, target_now = source.read(), target.read()
        if (
            source_now.fields[change.field] != desired
            or target_now.fields[change.field] != old
        ):
            raise SyncError("処理中に値が変わりました。再プレビューしてください")
        target.write(target_now, change.field, desired)
    # 応答喪失・正規化・途中失敗時は未確認の値を基準にしない。再実行は新しい両端から計画する。
    left, right = pair.local.read(), pair.remote.read()
    next_base = dict(baseline)
    for change in plan.changes:
        if change.action == "conflict":
            continue
        wanted = change.external if change.action == "pull" else change.qolony
        if left.fields[change.field] != wanted or right.fields[change.field] != wanted:
            raise SyncError("両側で同じ値を確認できません。再プレビューしてください")
        next_base[change.field] = wanted
    return next_base
