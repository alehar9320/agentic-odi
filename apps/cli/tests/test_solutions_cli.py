"""Tests for the ``solutions`` CLI group (issue #990)."""

from __future__ import annotations

import json

from agentic_odi_cli.backend import LocalBackend
from agentic_odi_cli.cli import app
from agentic_odi_core import CandidateSolution
from typer.testing import CliRunner


def _seed(db: str) -> tuple[str, str]:
    """A job, an outcome, and one proposed solution serving it."""
    service = LocalBackend(db_path=db).service
    job = service.add_job("Onboard a customer")
    outcome = service.add_outcome(
        job.id, "Minimize the time it takes to onboard when a customer signs up"
    )
    solution = service.repo.add_candidate(
        CandidateSolution(
            title="Guided setup",
            hypothesis="A guided path removes setup guesswork",
            outcome_ids=[outcome.id],
        )
    )
    return job.id, solution.id


def test_list_narrows_by_job_and_emits_json(tmp_path):
    db = str(tmp_path / "odi.db")
    job_id, solution_id = _seed(db)
    runner = CliRunner()

    listed = runner.invoke(app, ["--db", db, "solutions", "list", "--job-id", job_id, "--json"])
    assert listed.exit_code == 0, listed.output
    assert [row["id"] for row in json.loads(listed.output)] == [solution_id]

    elsewhere = runner.invoke(
        app, ["--db", db, "solutions", "list", "--job-id", "missing-job", "--json"]
    )
    assert json.loads(elsewhere.output) == []


def test_list_renders_a_table_and_an_empty_state(tmp_path):
    db = str(tmp_path / "odi.db")
    runner = CliRunner()

    empty = runner.invoke(app, ["--db", db, "solutions", "list"])
    assert empty.exit_code == 0, empty.output
    assert "No solutions found." in empty.output

    _seed(db)
    table = runner.invoke(app, ["--db", db, "solutions", "list"])
    assert table.exit_code == 0, table.output
    assert "Guided setup" in table.output
    assert "proposed" in table.output


def test_update_persists_the_transition_and_refuses_an_unknown_status(tmp_path):
    db = str(tmp_path / "odi.db")
    _, solution_id = _seed(db)
    runner = CliRunner()

    updated = runner.invoke(
        app, ["--db", db, "solutions", "update", solution_id, "--status", "accepted", "--json"]
    )
    assert updated.exit_code == 0, updated.output
    assert json.loads(updated.output)["status"] == "accepted"

    accepted = runner.invoke(
        app, ["--db", db, "solutions", "list", "--status", "accepted", "--json"]
    )
    assert [row["id"] for row in json.loads(accepted.output)] == [solution_id]

    refused = runner.invoke(
        app, ["--db", db, "solutions", "update", solution_id, "--status", "shipped"]
    )
    assert refused.exit_code != 0
    assert "accepted" in refused.output
