"""`odi data export` writes a consistent SQLite snapshot of one store (#1184).

The snapshot is taken through SQLite's online backup API, so the live database
stays usable; the destination is refused when it already exists and no partial
file is left behind when the source is missing.
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

from agentic_odi_cli.cli import app
from typer.testing import CliRunner

runner = CliRunner()


def _make_database(path: Path, value: int) -> None:
    conn = sqlite3.connect(str(path))
    try:
        conn.execute("CREATE TABLE t (x INTEGER)")
        conn.execute("INSERT INTO t VALUES (?)", (value,))
        conn.commit()
    finally:
        conn.close()


def _rows(path: Path) -> list[tuple[int]]:
    conn = sqlite3.connect(str(path))
    try:
        return conn.execute("SELECT x FROM t").fetchall()
    finally:
        conn.close()


def _configure_stores(monkeypatch, tmp_path: Path) -> tuple[Path, Path]:
    odi = tmp_path / "odi.db"
    studio = tmp_path / "studio.db"
    _make_database(odi, 1)
    _make_database(studio, 2)
    monkeypatch.setenv("AGENTIC_ODI_DB", str(odi))
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_DB", str(studio))
    return odi, studio


def test_data_export_odi_writes_a_reopenable_snapshot(monkeypatch, tmp_path: Path) -> None:
    _configure_stores(monkeypatch, tmp_path)
    dest = tmp_path / "export.db"

    result = runner.invoke(
        app, ["--no-update", "data", "export", "--store", "odi", "--out", str(dest)]
    )

    assert result.exit_code == 0, result.output
    assert dest.is_file()
    assert _rows(dest) == [(1,)]


def test_data_export_odi_honours_the_db_flag(monkeypatch, tmp_path: Path) -> None:
    _configure_stores(monkeypatch, tmp_path)
    custom = tmp_path / "custom.db"
    _make_database(custom, 3)
    dest = tmp_path / "export.db"

    result = runner.invoke(
        app,
        [
            "--no-update",
            "--db",
            str(custom),
            "data",
            "export",
            "--store",
            "odi",
            "--out",
            str(dest),
        ],
    )

    assert result.exit_code == 0, result.output
    assert _rows(dest) == [(3,)]


def test_data_export_odi_blank_db_flag_falls_back_to_env(monkeypatch, tmp_path: Path) -> None:
    _configure_stores(monkeypatch, tmp_path)
    dest = tmp_path / "export.db"

    result = runner.invoke(
        app, ["--no-update", "--db", "", "data", "export", "--store", "odi", "--out", str(dest)]
    )

    assert result.exit_code == 0, result.output
    assert _rows(dest) == [(1,)]


def test_data_export_studio_writes_a_reopenable_snapshot(monkeypatch, tmp_path: Path) -> None:
    _configure_stores(monkeypatch, tmp_path)
    dest = tmp_path / "export.db"

    result = runner.invoke(
        app, ["--no-update", "data", "export", "--store", "studio", "--out", str(dest)]
    )

    assert result.exit_code == 0, result.output
    assert _rows(dest) == [(2,)]


def test_data_export_refuses_existing_destination_untouched(monkeypatch, tmp_path: Path) -> None:
    _configure_stores(monkeypatch, tmp_path)
    dest = tmp_path / "export.db"
    dest.write_text("keep", encoding="utf-8")

    result = runner.invoke(
        app, ["--no-update", "data", "export", "--store", "odi", "--out", str(dest)]
    )

    assert result.exit_code != 0
    assert dest.read_text(encoding="utf-8") == "keep"


def test_data_export_rejects_unknown_store(monkeypatch, tmp_path: Path) -> None:
    _configure_stores(monkeypatch, tmp_path)
    dest = tmp_path / "export.db"

    result = runner.invoke(
        app, ["--no-update", "data", "export", "--store", "nope", "--out", str(dest)]
    )

    assert result.exit_code != 0
    assert not dest.exists()


def test_data_export_missing_source_leaves_no_destination(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("AGENTIC_ODI_DB", str(tmp_path / "missing.db"))
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_DB", str(tmp_path / "missing-studio.db"))
    dest = tmp_path / "export.db"

    result = runner.invoke(
        app, ["--no-update", "data", "export", "--store", "odi", "--out", str(dest)]
    )

    assert result.exit_code != 0
    assert not dest.exists()


def test_data_export_requires_out(monkeypatch, tmp_path: Path) -> None:
    _configure_stores(monkeypatch, tmp_path)

    result = runner.invoke(app, ["--no-update", "data", "export", "--store", "odi"])

    assert result.exit_code != 0


def test_data_export_leaves_live_database_usable(monkeypatch, tmp_path: Path) -> None:
    odi, _ = _configure_stores(monkeypatch, tmp_path)
    dest = tmp_path / "export.db"

    result = runner.invoke(
        app, ["--no-update", "data", "export", "--store", "odi", "--out", str(dest)]
    )

    assert result.exit_code == 0, result.output
    conn = sqlite3.connect(str(odi))
    try:
        conn.execute("INSERT INTO t VALUES (9)")
        conn.commit()
        rows = conn.execute("SELECT x FROM t ORDER BY x").fetchall()
    finally:
        conn.close()
    assert rows == [(1,), (9,)]
