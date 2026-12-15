"""`GET /api/data/export` returns a downloadable SQLite snapshot (#1184).

The endpoint streams a consistent copy of the selected sidecar store taken
through SQLite's online backup API, names the download, and refuses an unknown
store without leaving a partial file behind. The model key lives outside the
database, so an exported store can never contain it.
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

from agentic_odi_core.sqlite_repository import SQLiteRepository
from agentic_odi_studio_api.app import create_app
from agentic_odi_studio_api.studio.memory import StudioMemory
from agentic_odi_studio_api.studio.secrets import set_model_key
from fastapi.testclient import TestClient

SQLITE_MEDIA_TYPE = "application/vnd.sqlite3"


def _make_database(path: Path, value: int) -> None:
    conn = sqlite3.connect(str(path))
    try:
        conn.execute("CREATE TABLE t (x INTEGER)")
        conn.execute("INSERT INTO t VALUES (?)", (value,))
        conn.commit()
    finally:
        conn.close()


def _make_client(tmp_path: Path, monkeypatch, *, odi_path=None, studio_path=None) -> TestClient:
    odi_path = odi_path or tmp_path / "odi.db"
    studio_path = studio_path or tmp_path / "studio.db"
    _make_database(odi_path, 1)
    _make_database(studio_path, 2)
    monkeypatch.setenv("AGENTIC_ODI_DB", str(odi_path))
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_DB", str(studio_path))
    repo = SQLiteRepository(str(odi_path))
    memory = StudioMemory(str(studio_path))
    return TestClient(create_app(repo, memory=memory, backend="local"))


def _open_snapshot(content: bytes, tmp_path: Path) -> sqlite3.Connection:
    snapshot = tmp_path / "downloaded.db"
    snapshot.write_bytes(content)
    return sqlite3.connect(str(snapshot))


def test_export_returns_a_downloadable_sqlite_file(tmp_path: Path, monkeypatch) -> None:
    client = _make_client(tmp_path, monkeypatch)

    response = client.get("/api/data/export", params={"store": "odi"})

    assert response.status_code == 200
    assert response.headers["content-type"].startswith(SQLITE_MEDIA_TYPE)
    assert "odi.db" in response.headers["content-disposition"]
    conn = _open_snapshot(response.content, tmp_path)
    try:
        assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        assert conn.execute("SELECT x FROM t").fetchall() == [(1,)]
    finally:
        conn.close()


def test_export_studio_store_snapshot_opens_independently(tmp_path: Path, monkeypatch) -> None:
    client = _make_client(tmp_path, monkeypatch)

    response = client.get("/api/data/export", params={"store": "studio"})

    assert response.status_code == 200
    assert "studio.db" in response.headers["content-disposition"]
    conn = _open_snapshot(response.content, tmp_path)
    try:
        assert conn.execute("SELECT x FROM t").fetchall() == [(2,)]
    finally:
        conn.close()


def test_export_rejects_unknown_store(tmp_path: Path, monkeypatch) -> None:
    client = _make_client(tmp_path, monkeypatch)

    response = client.get("/api/data/export", params={"store": "nope"})

    assert response.status_code == 400
    assert "nope" in response.text


def test_export_missing_source_is_a_named_error(tmp_path: Path, monkeypatch) -> None:
    client = _make_client(tmp_path, monkeypatch)
    (tmp_path / "odi.db").unlink()

    response = client.get("/api/data/export", params={"store": "odi"})

    assert response.status_code == 404
    assert "no database" in response.text.lower()


def test_export_does_not_include_the_model_key(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    client = _make_client(tmp_path, monkeypatch)
    secret = "sk-super-secret-model-key"
    set_model_key(secret)

    response = client.get("/api/data/export", params={"store": "studio"})

    assert response.status_code == 200
    assert secret.encode() not in response.content
