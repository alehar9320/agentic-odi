"""Tests for the links CLI group.

One end-to-end test per subcommand, exercising the local backend: add prints
an id, list shows it, remove removes it and list is empty, a duplicate add
surfaces an error and exits non-zero, and ``odi links --help`` lists all three.
"""

from __future__ import annotations

import json
from typing import Any

from agentic_odi_cli.cli import app
from typer.testing import CliRunner

runner = CliRunner()


def _json(args: list[str]) -> Any:
    result = runner.invoke(app, args)
    assert result.exit_code == 0, result.output
    return json.loads(result.output)


def test_links_help_lists_all_three_subcommands() -> None:
    result = runner.invoke(app, ["links", "--help"])
    assert result.exit_code == 0, result.output
    for name in ("add", "list", "remove"):
        assert name in result.output


def test_links_add_creates_a_link_against_the_local_backend(tmp_path) -> None:
    db = str(tmp_path / "odi.db")
    _json(["--db", db, "jobs", "add", "--name", "Reconcile invoices", "--json"])

    result = runner.invoke(
        app,
        [
            "--db",
            db,
            "links",
            "add",
            "--source-type",
            "outcome",
            "--source-id",
            "O-1",
            "--target-type",
            "job",
            "--target-id",
            "J-1",
            "--relationship-type",
            "outcome_of",
            "--json",
        ],
    )
    assert result.exit_code == 0, result.output
    payload = json.loads(result.output)
    assert payload["id"]
    assert payload["source_type"] == "outcome"
    assert payload["target_type"] == "job"
    assert payload["relationship_type"] == "outcome_of"


def test_links_list_shows_the_link_and_accepts_filters(tmp_path) -> None:
    db = str(tmp_path / "odi.db")
    created = _json(
        [
            "--db",
            db,
            "links",
            "add",
            "--source-type",
            "evidence",
            "--source-id",
            "E-1",
            "--target-type",
            "outcome",
            "--target-id",
            "O-1",
            "--relationship-type",
            "evidence_for",
            "--json",
        ]
    )

    listed = _json(["--db", db, "links", "list", "--json"])
    assert isinstance(listed, list)
    assert len(listed) == 1
    assert listed[0]["id"] == created["id"]

    filtered = _json(
        [
            "--db",
            db,
            "links",
            "list",
            "--source-id",
            "E-1",
            "--relationship-type",
            "evidence_for",
            "--json",
        ]
    )
    assert len(filtered) == 1

    empty = _json(
        [
            "--db",
            db,
            "links",
            "list",
            "--source-id",
            "nope",
            "--json",
        ]
    )
    assert empty == []


def test_links_list_renders_a_table_by_default(tmp_path) -> None:
    db = str(tmp_path / "odi.db")
    _json(
        [
            "--db",
            db,
            "links",
            "add",
            "--source-type",
            "evidence",
            "--source-id",
            "E-1",
            "--target-type",
            "outcome",
            "--target-id",
            "O-1",
            "--relationship-type",
            "evidence_for",
            "--json",
        ]
    )

    result = runner.invoke(app, ["--db", db, "links", "list"])
    assert result.exit_code == 0, result.output
    assert "evidence:E-1" in result.output
    assert "outcome:O-1" in result.output
    assert "evidence_for" in result.output


def test_links_remove_removes_the_link_and_list_is_empty(tmp_path) -> None:
    db = str(tmp_path / "odi.db")
    created = _json(
        [
            "--db",
            db,
            "links",
            "add",
            "--source-type",
            "evidence",
            "--source-id",
            "E-1",
            "--target-type",
            "outcome",
            "--target-id",
            "O-1",
            "--relationship-type",
            "evidence_for",
            "--json",
        ]
    )

    result = runner.invoke(
        app, ["--db", db, "links", "remove", "--link-id", created["id"], "--yes"]
    )
    assert result.exit_code == 0, result.output
    assert "Removed link" in result.output

    remaining = _json(["--db", db, "links", "list", "--json"])
    assert remaining == []


def test_links_remove_reports_an_unknown_id_and_exits_nonzero(tmp_path) -> None:
    db = str(tmp_path / "odi.db")
    result = runner.invoke(
        app, ["--db", db, "links", "remove", "--link-id", "no-such-link", "--yes"]
    )
    assert result.exit_code != 0
    assert "no link with that id" in result.output


def test_links_remove_requires_the_link_id_option(tmp_path) -> None:
    db = str(tmp_path / "odi.db")
    result = runner.invoke(app, ["--db", db, "links", "remove", "no-such-link", "--yes"])
    assert result.exit_code != 0


def test_links_add_duplicate_surfaces_an_error_and_exits_nonzero(tmp_path) -> None:
    db = str(tmp_path / "odi.db")
    args = [
        "--db",
        db,
        "links",
        "add",
        "--source-type",
        "evidence",
        "--source-id",
        "E-1",
        "--target-type",
        "outcome",
        "--target-id",
        "O-1",
        "--relationship-type",
        "evidence_for",
        "--json",
    ]
    first = runner.invoke(app, args)
    assert first.exit_code == 0, first.output

    second = runner.invoke(app, args)
    assert second.exit_code != 0
    assert "already connects" in second.output


def test_links_add_external_target_round_trips(tmp_path) -> None:
    db = str(tmp_path / "odi.db")
    created = _json(
        [
            "--db",
            db,
            "links",
            "add",
            "--source-type",
            "evidence",
            "--source-id",
            "E-1",
            "--target-type",
            "outcome",
            "--target-id",
            "O-1",
            "--relationship-type",
            "relates_to",
            "--external-system",
            "jira",
            "--external-id",
            "PROJ-456",
            "--json",
        ]
    )
    assert created["external_system"] == "jira"
    assert created["external_id"] == "PROJ-456"

    listed = _json(["--db", db, "links", "list", "--json"])
    assert listed[0]["external_system"] == "jira"


def test_links_add_rejects_invalid_relationship_type(tmp_path) -> None:
    db = str(tmp_path / "odi.db")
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
            "E-1",
            "--target-type",
            "outcome",
            "--target-id",
            "O-1",
            "--relationship-type",
            "bogus",
        ],
    )
    assert result.exit_code != 0


def test_links_resolve_through_the_backend_seam(monkeypatch) -> None:
    """The group must go through ``run_tool`` like every other command."""
    from agentic_odi_cli import backend as backend_module

    calls: list[tuple[str, dict]] = []
    link = {
        "id": "L-1",
        "source_type": "evidence",
        "source_id": "E-1",
        "target_type": "outcome",
        "target_id": "O-1",
        "relationship_type": "evidence_for",
        "external_system": None,
        "external_id": None,
        "preview": None,
        "created_at": "2026-01-01T00:00:00+00:00",
    }

    class _FakeBackend(backend_module.Backend):
        def call(self, tool_name: str, args: dict) -> object:
            calls.append((tool_name, args))
            if tool_name == "links_add":
                return link
            if tool_name == "links_list":
                return [link]
            if tool_name == "links_remove":
                return "L-1"
            raise AssertionError(tool_name)

    monkeypatch.setattr(backend_module, "require_backend", lambda: _FakeBackend())

    assert (
        runner.invoke(
            app,
            [
                "links",
                "add",
                "--source-type",
                "evidence",
                "--source-id",
                "E-1",
                "--target-type",
                "outcome",
                "--target-id",
                "O-1",
            ],
        ).exit_code
        == 0
    )
    assert runner.invoke(app, ["links", "list"]).exit_code == 0
    assert runner.invoke(app, ["links", "remove", "--link-id", "L-1", "--yes"]).exit_code == 0

    assert [name for name, _ in calls] == ["links_add", "links_list", "links_remove"]


def test_relationship_type_stays_in_lockstep_with_the_core_vocabulary() -> None:
    """The CLI declares the values locally for fast startup; pin them to core."""
    from agentic_odi_cli.links import RelationshipType as CliRelationshipType
    from agentic_odi_core import RelationshipType as CoreRelationshipType

    assert {member.value for member in CliRelationshipType} == {
        member.value for member in CoreRelationshipType
    }
