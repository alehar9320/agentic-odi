"""Tests for the solutions CLI group."""

from __future__ import annotations

import json

from agentic_odi_cli.cli import app
from typer.testing import CliRunner


def _job_with_underserved_outcome(runner: CliRunner, db: str) -> tuple[str, str]:
    """Create a job and an underserved outcome (importance=9, satisfaction=2)."""
    job = runner.invoke(app, ["--db", db, "jobs", "add", "--name", "Onboard", "--json"])
    job_id = json.loads(job.output)["id"]

    outcome = runner.invoke(
        app,
        [
            "--db",
            db,
            "desired-outcomes",
            "add",
            "--job-id",
            job_id,
            "--statement",
            "Minimize the time to complete onboarding when a customer signs up",
            "--importance",
            "9",
            "--satisfaction",
            "2",
            "--json",
        ],
    )
    outcome_id = json.loads(outcome.output)["id"]
    return job_id, outcome_id


def _job_with_served_outcome(runner: CliRunner, db: str) -> tuple[str, str]:
    """Create a job and a served outcome (importance=5, satisfaction=8)."""
    job = runner.invoke(app, ["--db", db, "jobs", "add", "--name", "Onboard", "--json"])
    job_id = json.loads(job.output)["id"]

    outcome = runner.invoke(
        app,
        [
            "--db",
            db,
            "desired-outcomes",
            "add",
            "--job-id",
            job_id,
            "--statement",
            "Minimize the time to complete onboarding when a customer signs up",
            "--importance",
            "5",
            "--satisfaction",
            "8",
            "--json",
        ],
    )
    outcome_id = json.loads(outcome.output)["id"]
    return job_id, outcome_id


def test_add_then_list_and_update(tmp_path):
    db = str(tmp_path / "odi.db")
    runner = CliRunner()
    job_id, outcome_id = _job_with_underserved_outcome(runner, db)

    added = runner.invoke(
        app,
        [
            "--db",
            db,
            "solutions",
            "add",
            "--title",
            "Auto wizard",
            "--hypothesis",
            "Guided setup removes manual steps",
            "--outcome-id",
            outcome_id,
            "--json",
        ],
    )
    assert added.exit_code == 0, added.output
    solution = json.loads(added.output)
    assert solution["title"] == "Auto wizard"
    assert solution["hypothesis"] == "Guided setup removes manual steps"
    assert solution["outcome_ids"] == [outcome_id]
    assert solution["status"] == "proposed"
    solution_id = solution["id"]

    listed = runner.invoke(app, ["--db", db, "solutions", "list", "--job-id", job_id, "--json"])
    assert listed.exit_code == 0, listed.output
    solutions = json.loads(listed.output)
    assert len(solutions) == 1
    assert solutions[0]["id"] == solution_id

    updated = runner.invoke(
        app, ["--db", db, "solutions", "update", solution_id, "--status", "accepted", "--json"]
    )
    assert updated.exit_code == 0, updated.output
    updated_solution = json.loads(updated.output)
    assert updated_solution["id"] == solution_id
    assert updated_solution["status"] == "accepted"

    listed_again = runner.invoke(
        app, ["--db", db, "solutions", "list", "--job-id", job_id, "--json"]
    )
    assert listed_again.exit_code == 0
    solutions_after = json.loads(listed_again.output)
    assert solutions_after[0]["status"] == "accepted"


def test_add_with_served_outcome_fails(tmp_path):
    db = str(tmp_path / "odi.db")
    runner = CliRunner()
    job_id, outcome_id = _job_with_served_outcome(runner, db)

    added = runner.invoke(
        app,
        [
            "--db",
            db,
            "solutions",
            "add",
            "--title",
            "Auto wizard",
            "--hypothesis",
            "Guided setup removes manual steps",
            "--outcome-id",
            outcome_id,
            "--json",
        ],
    )
    # Should fail because the outcome is not underserved
    assert added.exit_code != 0, f"Expected failure but got: {added.output}"
    assert "underserved" in added.output.lower() or "opportunity" in added.output.lower()


def test_list_filters_by_status(tmp_path):
    db = str(tmp_path / "odi.db")
    runner = CliRunner()
    job_id, outcome_id = _job_with_underserved_outcome(runner, db)

    # Add two solutions
    sol1 = runner.invoke(
        app,
        [
            "--db",
            db,
            "solutions",
            "add",
            "--title",
            "Solution 1",
            "--hypothesis",
            "H1",
            "--outcome-id",
            outcome_id,
            "--json",
        ],
    )
    sol2 = runner.invoke(
        app,
        [
            "--db",
            db,
            "solutions",
            "add",
            "--title",
            "Solution 2",
            "--hypothesis",
            "H2",
            "--outcome-id",
            outcome_id,
            "--json",
        ],
    )
    id1 = json.loads(sol1.output)["id"]
    id2 = json.loads(sol2.output)["id"]

    # Update one to accepted
    runner.invoke(app, ["--db", db, "solutions", "update", id1, "--status", "accepted", "--json"])

    # Filter by proposed
    proposed = runner.invoke(
        app, ["--db", db, "solutions", "list", "--status", "proposed", "--json"]
    )
    assert proposed.exit_code == 0
    proposed_solutions = json.loads(proposed.output)
    assert len(proposed_solutions) == 1
    assert proposed_solutions[0]["id"] == id2
    assert proposed_solutions[0]["status"] == "proposed"

    # Filter by accepted
    accepted = runner.invoke(
        app, ["--db", db, "solutions", "list", "--status", "accepted", "--json"]
    )
    assert accepted.exit_code == 0
    accepted_solutions = json.loads(accepted.output)
    assert len(accepted_solutions) == 1
    assert accepted_solutions[0]["id"] == id1
    assert accepted_solutions[0]["status"] == "accepted"


def test_add_invalid_strategy_path_reports_error(tmp_path):
    db = str(tmp_path / "odi.db")
    runner = CliRunner()
    job_id, outcome_id = _job_with_underserved_outcome(runner, db)

    added = runner.invoke(
        app,
        [
            "--db",
            db,
            "solutions",
            "add",
            "--title",
            "Auto wizard",
            "--hypothesis",
            "Guided setup removes manual steps",
            "--outcome-id",
            outcome_id,
            "--strategy-path",
            "bogus",
        ],
    )
    assert added.exit_code != 0
    assert "strategy_path" in added.output.lower()
    assert "differentiated" in added.output.lower()


def test_update_invalid_status_reports_error(tmp_path):
    db = str(tmp_path / "odi.db")
    runner = CliRunner()
    job_id, outcome_id = _job_with_underserved_outcome(runner, db)

    added = runner.invoke(
        app,
        [
            "--db",
            db,
            "solutions",
            "add",
            "--title",
            "Auto wizard",
            "--hypothesis",
            "Guided setup removes manual steps",
            "--outcome-id",
            outcome_id,
            "--json",
        ],
    )
    solution_id = json.loads(added.output)["id"]

    updated = runner.invoke(
        app, ["--db", db, "solutions", "update", solution_id, "--status", "invalid-status"]
    )
    assert updated.exit_code != 0
    assert "error" in updated.output.lower() or "invalid" in updated.output.lower()
