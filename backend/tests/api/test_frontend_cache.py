from __future__ import annotations

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.main import FrontendFiles


def test_pages_are_rechecked_and_versioned_parts_are_kept(tmp_path) -> None:
    """古い index.html を使い続けると、更新で消えた部品を読みに行って画面が開けなくなる（2026-12-10）。"""
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<!doctype html><title>q</title>", encoding="utf-8")
    (tmp_path / "board.html").write_text("<!doctype html><title>b</title>", encoding="utf-8")
    (tmp_path / "assets" / "app-abc123.js").write_text("console.log(1)", encoding="utf-8")
    site = FastAPI()
    site.mount("/", FrontendFiles(directory=str(tmp_path), html=True), name="frontend")
    client = TestClient(site)

    page = client.get("/")
    assert page.status_code == 200
    assert page.headers["cache-control"] == "no-cache"
    assert client.get("/board.html").headers["cache-control"] == "no-cache"
    # 変わっていなければ 304 で済む（確かめるだけ）。
    again = client.get("/", headers={"If-None-Match": page.headers["etag"]})
    assert again.status_code == 304
    part = client.get("/assets/app-abc123.js")
    assert part.headers["cache-control"] == "public, max-age=31536000, immutable"
    assert client.get("/assets/app-gone.js").status_code == 404
