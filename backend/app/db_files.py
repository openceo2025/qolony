"""使う DB（.db ファイル）を選ぶ・新しく作る（2026-12-01）。

DB は運用 DB（設定や QOLONY_DB_PATH で決めたもの）と同じフォルダーにだけ置く。どれを使うかはそのフォルダーの
qolony_active_db.txt に覚え、次に起動したときもその DB で始める。
運用 DB 以外では iQUAVIS との同期とサーバー保存を止める（試しの DB の中身を iQUAVIS へ送らないため）。
"""

from __future__ import annotations

import re
from datetime import datetime
from pathlib import Path
from typing import Any

CHOICE_FILE = "qolony_active_db.txt"
_NAME = re.compile(r"[\w\- ]{1,60}")


def normalize_db_name(name: str) -> str:
    """画面で入れた名前を「名前.db」にする。フォルダーの外を指す名前は受け付けない。"""
    stem = str(name or "").strip()
    if stem.lower().endswith(".db"):
        stem = stem[:-3].strip()
    if not stem or stem.startswith((".", " ")) or not _NAME.fullmatch(stem):
        raise ValueError("DB の名前は、60文字までの文字・数字・ハイフン・アンダーバーで付けてください")
    return f"{stem}.db"


def list_db_files(folder: Path) -> list[Path]:
    if not folder.is_dir():
        return []
    return sorted((p for p in folder.glob("*.db") if p.is_file()), key=lambda p: p.name.lower())


def describe(path: Path, *, current: Path, primary: Path) -> dict[str, Any]:
    stat = path.stat()
    return {
        "Name": path.name,
        "SizeBytes": stat.st_size,
        "UpdatedAt": datetime.fromtimestamp(stat.st_mtime).isoformat(timespec="seconds"),
        "IsCurrent": _same(path, current),
        "IsPrimary": _same(path, primary),
    }


def read_choice(folder: Path) -> Path | None:
    """覚えている DB。名前がおかしい・ファイルが無いときは無視する。"""
    marker = folder / CHOICE_FILE
    if not marker.is_file():
        return None
    try:
        name = normalize_db_name(marker.read_text(encoding="utf-8").strip())
    except (OSError, ValueError):
        return None
    path = folder / name
    return path if path.is_file() else None


def write_choice(folder: Path, path: Path) -> None:
    (folder / CHOICE_FILE).write_text(path.name, encoding="utf-8")


def _same(a: Path, b: Path) -> bool:
    try:
        return a.resolve() == b.resolve()
    except OSError:
        return str(a) == str(b)
