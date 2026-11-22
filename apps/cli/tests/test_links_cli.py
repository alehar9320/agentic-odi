"""Tests for the links CLI group.

The links group is a thin client over the tool layer, so these tests drive the
real ``app`` against a temporary local store: add a link, list it, remove it.
"""

from __future__ import annotations

import json

from agentic_odi_cli.cli import app
from typer.testing import CliRunner


def _json(runner: CliRunner, args: list[str]) -> object:
    result = runner.invoke(app, args)
    assert result.exit_code == 0, result.output
    return json.loads(result.output)


def test_links_help_lists_all_three(tmp_path):
    runner = CliRunner()
    result = runner.invoke(app, ["links", "--help"])
    assert result.exit_code == 0, result.output
    assert "add" in result.output
    assert "list" in result.output
    assert "remove" in result.output


def test_add_list_remove_round_trip(tmp_path):
    db = str(tmp_path / "odi.db")
    runner = CliRunner()

    created = _json(
        runner,
        [
            "--db",
            db,
            "links",
            "add",
            "--source-type",
            "evidence",
            "--source-id",
            "EV-1",
            "--target-type",
            "outcome",
            "--target-id",
            "OUT-1",
            "--relationship-type",
            "evidence_for",
            "--json",
        ],
    )
    assert created["source_type"] == "evidence"  # type: ignore[index]
    assert created["target_type"] == "outcome"  # type: ignore[index]
    assert created["relationship_type"] == "evidence_for"  # type: ignore[index]
    link_id = str(created["id"])  # type: ignore[index]

    listed = _json(runner, ["--db", db, "links", "list", "--json"])
    assert isinstance(listed, list)
    assert len(listed) == 1
    assert listed[0]["id"] == link_id  # type: ignore[index]

    human = runner.invoke(app, ["--db", db, "links", "list"])
    assert human.exit_code == 0, human.output
    assert "evidence_for" in human.output
    assert "EV-1" in human.output
    assert "OUT-1" in human.output

    removed = _json(runner, ["--db", db, "links", "remove", "--link-id", link_id, "--json"])
    assert removed["deleted"] is True  # type: ignore[index]

    empty = _json(runner, ["--db", db, "links", "list", "--json"])
    assert empty == []


def test_list_filters_by_source_and_relationship(tmp_path):
    db = str(tmp_path / "odi.db")
    runner = CliRunner()

    _json(
        runner,
        [
            "--db",
            db,
            "links",
            "add",
            "--source-type",
            "evidence",
            "--source-id",
            "EV-1",
            "--target-type",
            "outcome",
            "--target-id",
            "OUT-1",
            "--relationship-type",
            "evidence_for",
            "--json",
        ],
    )
    _json(
        runner,
        [
            "--db",
            db,
            "links",
            "add",
            "--source-type",
            "outcome",
            "--source-id",
            "OUT-1",
            "--target-type",
            "step",
            "--target-id",
            "STEP-1",
            "--relationship-type",
            "outcome_of",
            "--json",
        ],
    )

    by_source = _json(
        runner,
        ["--db", db, "links", "list", "--source-type", "evidence", "--json"],
    )
    assert isinstance(by_source, list)
    assert len(by_source) == 1

    by_rel = _json(
        runner,
        ["--db", db, "links", "list", "--relationship-type", "outcome_of", "--json"],
    )
    assert isinstance(by_rel, list)
    assert len(by_rel) == 1


def test_duplicate_add_surfaces_an_error(tmp_path):
    db = str(tmp_path / "odi.db")
    runner = CliRunner()

    args = [
        "--db",
        db,
        "links",
        "add",
        "--source-type",
        "evidence",
        "--source-id",
        "EV-1",
        "--target-type",
        "outcome",
        "--target-id",
        "OUT-1",
        "--relationship-type",
        "evidence_for",
        "--json",
    ]
    assert runner.invoke(app, args).exit_code == 0

    duplicate = runner.invoke(app, args)
    assert duplicate.exit_code != 0
    assert "Error:" in duplicate.output


def test_remove_an_unknown_id_is_reported_and_exits_nonzero(tmp_path):
    db = str(tmp_path / "odi.db")
    runner = CliRunner()

    result = runner.invoke(app, ["--db", db, "links", "remove", "--link-id", "missing"])
    assert result.exit_code != 0
    assert "no link with id missing" in result.output


def test_add_rejects_a_bad_relationship_value(tmp_path):
    db = str(tmp_path / "odi.db")
    runner = CliRunner()

    result = runner.invoke(
        app,
        [
            "--db",
            db,
            "links",
            "add",
            "--source-type",
            "evidence",
            "--source-id",
            "EV-1",
            "--target-type",
            "outcome",
            "--target-id",
            "OUT-1",
            "--relationship-type",
            "not_a_relationship",
        ],
    )
    assert result.exit_code != 0
