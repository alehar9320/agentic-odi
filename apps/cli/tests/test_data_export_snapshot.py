"""`data export` writes a restorable SQLite snapshot of one store."""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest
from agentic_odi_cli.cli import app
from agentic_odi_core import ODIService
from agentic_odi_core.sqlite_repository import SQLiteRepository
from typer.testing import CliRunner

runner = CliRunner()


def _seed_odi(db_path: Path) -> str:
    service = ODIService(SQLiteRepository(db_path=str(db_path)))
    job = service.add_job(name="Ship onboarding")
    service.add_outcome(
        job.id, "Minimize the time it takes to ship, when onboarding a new customer", 8, 4
    )
    return job.id


def _table_summary(db_path: Path) -> dict[str, int]:
    conn = sqlite3.connect(str(db_path))
    try:
        tables = [
            row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")
        ]
        return {
            table: conn.execute(f"SELECT count(*) FROM {table}").fetchone()[0] for table in tables
        }
    finally:
        conn.close()


def test_export_writes_a_snapshot_that_opens_independently(tmp_path, monkeypatch):
    odi = tmp_path / "odi.db"
    monkeypatch.setenv("AGENTIC_ODI_DB", str(odi))
    _seed_odi(odi)
    out = tmp_path / "snapshot.db"

    result = runner.invoke(app, ["data", "export", "--store", "odi", "--out", str(out)])

    assert result.exit_code == 0, result.output
    assert out.is_file()
    assert _table_summary(out) == _table_summary(odi)
    # The live store is untouched and still usable.
    assert sum(_table_summary(odi).values()) > 0


def test_export_refuses_an_unknown_store(tmp_path, monkeypatch):
    monkeypatch.setenv("AGENTIC_ODI_DB", str(tmp_path / "odi.db"))
    out = tmp_path / "snapshot.db"

    result = runner.invoke(app, ["data", "export", "--store", "nope", "--out", str(out)])

    assert result.exit_code == 1
    assert "unknown store" in result.output
    assert not out.exists()


def test_export_refuses_an_existing_destination_and_leaves_it_untouched(tmp_path, monkeypatch):
    odi = tmp_path / "odi.db"
    monkeypatch.setenv("AGENTIC_ODI_DB", str(odi))
    _seed_odi(odi)
    out = tmp_path / "snapshot.db"
    out.write_bytes(b"keep me")

    result = runner.invoke(app, ["data", "export", "--store", "odi", "--out", str(out)])

    assert result.exit_code == 1
    assert "already exists" in result.output
    assert out.read_bytes() == b"keep me"


def test_export_reports_a_missing_source(tmp_path, monkeypatch):
    monkeypatch.setenv("AGENTIC_ODI_DB", str(tmp_path / "missing.db"))
    out = tmp_path / "snapshot.db"

    result = runner.invoke(app, ["data", "export", "--store", "odi", "--out", str(out)])

    assert result.exit_code == 1
    assert "no database to export" in result.output
    assert not out.exists()


@pytest.mark.parametrize("store", ["odi", "studio"])
def test_export_works_for_both_stores(tmp_path, monkeypatch, store):
    odi = tmp_path / "odi.db"
    studio = tmp_path / "studio.db"
    monkeypatch.setenv("AGENTIC_ODI_DB", str(odi))
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_DB", str(studio))
    _seed_odi(odi)
    with sqlite3.connect(str(studio)) as conn:
        conn.execute("CREATE TABLE notes (id TEXT PRIMARY KEY)")
        conn.execute("INSERT INTO notes (id) VALUES ('n1')")
    out = tmp_path / f"{store}-snapshot.db"

    result = runner.invoke(app, ["data", "export", "--store", store, "--out", str(out)])

    assert result.exit_code == 0, result.output
    assert sqlite3.connect(str(out)).execute("PRAGMA integrity_check").fetchone()[0] == "ok"
