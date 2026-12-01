from __future__ import annotations

import pytest

from app.db_files import CHOICE_FILE, describe, list_db_files, normalize_db_name, read_choice, write_choice


@pytest.mark.parametrize(
    ("raw", "expected"),
    [("試し", "試し.db"), ("trial-2026_12", "trial-2026_12.db"), (" 練習用.db ", "練習用.db"), ("A B", "A B.db")],
)
def test_normalize_db_name_accepts_plain_names(raw, expected) -> None:
    assert normalize_db_name(raw) == expected


@pytest.mark.parametrize("raw", ["", "  ", "../x", "a/b", "a\\b", "C:x", ".hidden", "x" * 61, "a.b"])
def test_normalize_db_name_rejects_paths_and_odd_names(raw) -> None:
    with pytest.raises(ValueError):
        normalize_db_name(raw)


def test_choice_is_remembered_only_for_existing_files(tmp_path) -> None:
    assert read_choice(tmp_path) is None
    db = tmp_path / "試し.db"
    db.write_bytes(b"")
    write_choice(tmp_path, db)
    assert (tmp_path / CHOICE_FILE).read_text(encoding="utf-8") == "試し.db"
    assert read_choice(tmp_path) == db
    db.unlink()
    assert read_choice(tmp_path) is None
    # フォルダーの外を指す書き込みは無視する
    (tmp_path / CHOICE_FILE).write_text("../outside.db", encoding="utf-8")
    assert read_choice(tmp_path) is None


def test_listing_marks_current_and_primary(tmp_path) -> None:
    for name in ("b.db", "a.db", "notes.txt"):
        (tmp_path / name).write_bytes(b"x")
    files = list_db_files(tmp_path)
    assert [p.name for p in files] == ["a.db", "b.db"]
    info = describe(files[0], current=files[0], primary=files[1])
    assert info["Name"] == "a.db" and info["IsCurrent"] and not info["IsPrimary"]
    assert list_db_files(tmp_path / "missing") == []
