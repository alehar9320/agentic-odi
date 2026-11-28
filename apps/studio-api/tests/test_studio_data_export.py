"""`GET /api/data/export` downloads a consistent snapshot of one store.

The snapshot is taken through SQLite's online backup, so a running sidecar may
keep writing while it is copied, and the model key -- which never lives in a
database -- cannot appear in the file.
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

from agentic_odi_core import ODIService
from agentic_odi_core.sqlite_repository import SQLiteRepository
from agentic_odi_studio_api.app import create_app
from agentic_odi_studio_api.studio.memory import StudioMemory
from agentic_odi_studio_api.studio.secrets import set_model_key
from fastapi.testclient import TestClient


def _make_client(tmp_path: Path, monkeypatch) -> tuple[TestClient, str]:
    odi_path = tmp_path / "odi.db"
    studio_path = tmp_path / "studio.db"
    monkeypatch.setenv("AGENTIC_ODI_DB", str(odi_path))
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_DB", str(studio_path))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    repo = SQLiteRepository(str(odi_path))
    service = ODIService(repo)
    job = service.add_job(name="Ship onboarding")
    service.add_outcome(
        job.id, "Minimize the time it takes to ship, when onboarding a new customer", 8, 4
    )
    memory = StudioMemory(str(studio_path))
    memory.close()
    return TestClient(create_app(repo, memory=memory, backend="local")), job.id


def _table_summary(path: Path) -> dict[str, int]:
    conn = sqlite3.connect(str(path))
    try:
        tables = [
            row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")
        ]
        return {
            table: conn.execute(f"SELECT count(*) FROM {table}").fetchone()[0] for table in tables
        }
    finally:
        conn.close()


def test_export_returns_a_downloadable_snapshot(tmp_path: Path, monkeypatch) -> None:
    client, _ = _make_client(tmp_path, monkeypatch)

    response = client.get("/api/data/export", params={"store": "odi"})

    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/vnd.sqlite3"
    assert "attachment" in response.headers["content-disposition"]
    assert "odi-" in response.headers["content-disposition"]
    snapshot = tmp_path / "download.db"
    snapshot.write_bytes(response.content)
    assert sum(_table_summary(snapshot).values()) > 0


def test_export_works_for_the_studio_store(tmp_path: Path, monkeypatch) -> None:
    client, _ = _make_client(tmp_path, monkeypatch)

    response = client.get("/api/data/export", params={"store": "studio"})

    assert response.status_code == 200, response.text
    snapshot = tmp_path / "studio-download.db"
    snapshot.write_bytes(response.content)
    assert sqlite3.connect(str(snapshot)).execute("PRAGMA integrity_check").fetchone()[0] == "ok"


def test_export_refuses_an_unknown_store(tmp_path: Path, monkeypatch) -> None:
    client, _ = _make_client(tmp_path, monkeypatch)

    response = client.get("/api/data/export", params={"store": "cache"})

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation"
    assert "cache" in response.json()["error"]["message"]


def test_export_never_contains_the_model_key(tmp_path: Path, monkeypatch) -> None:
    client, _ = _make_client(tmp_path, monkeypatch)
    set_model_key("sk-test-secret-value")

    for store in ("odi", "studio"):
        body = client.get("/api/data/export", params={"store": store}).content
        assert b"sk-test-secret-value" not in body
