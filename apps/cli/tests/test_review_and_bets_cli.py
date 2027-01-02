"""Tests for `odi review show` and `odi bets` (C8/E1.2, ALH-39/ALH-159).

Pinned choices:

* ``review show`` renders the same bytes as the shared ``render_review``; it
  does not recompute a delta or a day count.
* ``--today`` pins the clock so the day count is reproducible.
* A missing measurement stays ``no evidence``, never ``no change``; a deleted
  outcome is ``orphaned``.
* ``bets add`` captures the baseline at creation; the CLI never recomputes it.
* ``bets advance`` refuses an illegal transition and names the legal ones.
* A malformed ``--today`` and an unknown decision exit nonzero, no traceback.
"""

from __future__ import annotations

import json

from agentic_odi_cli.cli import app
from typer.testing import CliRunner

runner = CliRunner()


def _seed(db: str) -> tuple[str, list[str]]:
    job = runner.invoke(app, ["--db", db, "jobs", "add", "--name", "Publish a plugin", "--json"])
    assert job.exit_code == 0, job.output
    job_id = json.loads(job.output)["id"]
    ids = []
    for statement, importance, satisfaction in (
        ("Minimize the time it takes to publish a plugin when a release is ready", 9, 3),
        ("Minimize the cost of supporting a plugin when it ships", 5, 7),
    ):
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
                statement,
                "--importance",
                str(importance),
                "--satisfaction",
                str(satisfaction),
                "--at",
                "2026-01-01T00:00:00Z",
                "--json",
            ],
        )
        assert outcome.exit_code == 0, outcome.output
        ids.append(json.loads(outcome.output)["id"])
    return job_id, ids


def _decide(db: str, job_id: str, outcome_id: str, decided_at: str = "2026-11-15T00:00:00Z") -> str:
    result = runner.invoke(
        app,
        [
            "--db",
            db,
            "decide",
            "record",
            "--job-id",
            job_id,
            "--choose",
            outcome_id,
            "--rationale",
            "The publishing path blocks every release.",
            "--decided-by",
            "dana",
            "--decided-at",
            decided_at,
            "--json",
        ],
    )
    assert result.exit_code == 0, result.output
    return json.loads(result.output)["id"]


def _rescore(db: str, outcome_id: str, satisfaction: float, at: str) -> None:
    result = runner.invoke(
        app,
        [
            "--db",
            db,
            "desired-outcomes",
            "update",
            outcome_id,
            "--satisfaction",
            str(satisfaction),
            "--at",
            at,
            "--json",
        ],
    )
    assert result.exit_code == 0, result.output


def test_review_show_reports_a_rise_and_the_elapsed_days(tmp_path) -> None:
    db = str(tmp_path / "studio.db")
    job_id, ids = _seed(db)
    decision_id = _decide(db, job_id, ids[0])
    _rescore(db, ids[0], 5.1, "2026-12-01T00:00:00Z")

    result = runner.invoke(
        app,
        ["--db", db, "review", "show", "--decision-id", decision_id, "--today", "2027-01-30"],
    )

    assert result.exit_code == 0, result.output
    assert "# Decision review" in result.output
    assert "improved" in result.output
    assert "+2.1" in result.output
    assert "76 day(s) ago" in result.output


def test_review_show_json_emits_the_projection(tmp_path) -> None:
    db = str(tmp_path / "studio.db")
    job_id, ids = _seed(db)
    decision_id = _decide(db, job_id, ids[0])

    result = runner.invoke(
        app,
        [
            "--db",
            db,
            "review",
            "show",
            "--decision-id",
            decision_id,
            "--today",
            "2027-01-30",
            "--json",
        ],
    )

    assert result.exit_code == 0, result.output
    payload = json.loads(result.output)
    assert payload["decision_id"] == decision_id
    assert payload["days_elapsed"] == 76
    # No snapshot since the decision: no evidence, never a standstill.
    assert payload["outcomes"][0]["state"] == "no_evidence"


def test_review_show_refuses_a_malformed_today(tmp_path) -> None:
    db = str(tmp_path / "studio.db")
    job_id, ids = _seed(db)
    decision_id = _decide(db, job_id, ids[0])

    result = runner.invoke(
        app,
        ["--db", db, "review", "show", "--decision-id", decision_id, "--today", "soon"],
    )

    assert result.exit_code != 0
    assert "Traceback" not in result.output
    assert "ISO-8601" in result.output


def test_review_show_unknown_decision_exits_nonzero(tmp_path) -> None:
    db = str(tmp_path / "studio.db")
    result = runner.invoke(
        app, ["--db", db, "review", "show", "--decision-id", "DEC-NOPE", "--today", "2027-01-30"]
    )
    assert result.exit_code != 0
    assert "Traceback" not in result.output
    assert "DEC-NOPE" in result.output


def test_bets_add_captures_the_baseline_and_advances(tmp_path) -> None:
    db = str(tmp_path / "studio.db")
    job_id, ids = _seed(db)
    decision_id = _decide(db, job_id, ids[0])

    added = runner.invoke(
        app,
        [
            "--db",
            db,
            "bets",
            "add",
            "--decision-id",
            decision_id,
            "--outcome-id",
            ids[0],
            "--hypothesis",
            "Publishing gets under five minutes",
            "--target",
            "6.0",
            "--measure-by",
            "2026-04-01",
            "--json",
        ],
    )
    assert added.exit_code == 0, added.output
    bet = json.loads(added.output)
    assert bet["baseline"] == 15.0
    assert bet["status"] == "planned"

    _rescore(db, ids[0], 9.0, "2026-12-01T00:00:00Z")
    shown = runner.invoke(app, ["--db", db, "bets", "show", "--bet-id", bet["id"], "--json"])
    assert json.loads(shown.output)["baseline"] == 15.0

    disprove = runner.invoke(
        app,
        [
            "--db",
            db,
            "bets",
            "disprove",
            "--bet-id",
            bet["id"],
            "--metric",
            "opportunity",
            "--op",
            "at_or_below",
            "--threshold",
            "11",
            "--by",
            "2026-04-01",
            "--rationale",
            "no movement would disprove it",
        ],
    )
    assert disprove.exit_code == 0, disprove.output
    running = runner.invoke(
        app, ["--db", db, "bets", "advance", "--bet-id", bet["id"], "--status", "running"]
    )
    assert running.exit_code == 0, running.output
    assert "running" in running.output

    listed = runner.invoke(app, ["--db", db, "bets", "list", "--job-id", job_id])
    assert listed.exit_code == 0, listed.output
    assert bet["id"] in listed.output


def test_bets_list_reports_the_empty_state(tmp_path) -> None:
    db = str(tmp_path / "studio.db")
    result = runner.invoke(app, ["--db", db, "bets", "list"])
    assert result.exit_code == 0, result.output
    assert "No bets recorded yet." in result.output


def test_bets_advance_refuses_an_illegal_transition(tmp_path) -> None:
    db = str(tmp_path / "studio.db")
    job_id, ids = _seed(db)
    decision_id = _decide(db, job_id, ids[0])
    bet = json.loads(
        runner.invoke(
            app,
            [
                "--db",
                db,
                "bets",
                "add",
                "--decision-id",
                decision_id,
                "--outcome-id",
                ids[0],
                "--hypothesis",
                "h",
                "--target",
                "6.0",
                "--measure-by",
                "2026-04-01",
                "--json",
            ],
        ).output
    )

    result = runner.invoke(
        app, ["--db", db, "bets", "advance", "--bet-id", bet["id"], "--status", "measured"]
    )
    assert result.exit_code != 0
    assert "Traceback" not in result.output
    assert "running" in result.output and "abandoned" in result.output


def test_bets_add_refuses_a_bet_for_an_unchosen_outcome(tmp_path) -> None:
    db = str(tmp_path / "studio.db")
    job_id, ids = _seed(db)
    decision_id = _decide(db, job_id, ids[0])

    result = runner.invoke(
        app,
        [
            "--db",
            db,
            "bets",
            "add",
            "--decision-id",
            decision_id,
            "--outcome-id",
            ids[1],
            "--hypothesis",
            "h",
            "--target",
            "6.0",
            "--measure-by",
            "2026-04-01",
        ],
    )
    assert result.exit_code != 0
    assert "not one the decision" in result.output


def test_bets_list_says_when_nothing_is_recorded_then_names_each_bet(tmp_path) -> None:
    db = str(tmp_path / "studio.db")
    job_id, ids = _seed(db)
    decision_id = _decide(db, job_id, ids[0])

    empty = runner.invoke(app, ["--db", db, "bets", "list"])
    assert empty.exit_code == 0, empty.output
    assert "No bets recorded yet." in empty.output

    added = runner.invoke(
        app,
        [
            "--db",
            db,
            "bets",
            "add",
            "--decision-id",
            decision_id,
            "--outcome-id",
            ids[0],
            "--hypothesis",
            "Publishing gets under five minutes",
            "--target",
            "6.0",
            "--measure-by",
            "2026-04-01",
            "--json",
        ],
    )
    assert added.exit_code == 0, added.output
    bet = json.loads(added.output)

    listed = runner.invoke(app, ["--db", db, "bets", "list", "--job-id", job_id])
    assert listed.exit_code == 0, listed.output
    assert bet["id"] in listed.output
    assert "baseline" in listed.output
    assert "Publishing gets under five minutes" in listed.output


def test_bets_show_prints_the_hypothesis_baseline_and_target(tmp_path) -> None:
    db = str(tmp_path / "studio.db")
    job_id, ids = _seed(db)
    decision_id = _decide(db, job_id, ids[0])
    added = runner.invoke(
        app,
        [
            "--db",
            db,
            "bets",
            "add",
            "--decision-id",
            decision_id,
            "--outcome-id",
            ids[0],
            "--hypothesis",
            "Publishing gets under five minutes",
            "--target",
            "6.0",
            "--measure-by",
            "2026-04-01",
            "--json",
        ],
    )
    assert added.exit_code == 0, added.output
    bet = json.loads(added.output)

    shown = runner.invoke(app, ["--db", db, "bets", "show", "--bet-id", bet["id"]])
    assert shown.exit_code == 0, shown.output
    assert bet["id"] in shown.output
    assert "Publishing gets under five minutes" in shown.output
    assert "Target: 6.0" in shown.output


def test_bets_list_and_show_emit_json(tmp_path) -> None:
    db = str(tmp_path / "studio.db")
    job_id, ids = _seed(db)
    decision_id = _decide(db, job_id, ids[0])

    empty = runner.invoke(app, ["--db", db, "bets", "list", "--json"])
    assert empty.exit_code == 0, empty.output
    assert json.loads(empty.output) == []

    added = runner.invoke(
        app,
        [
            "--db",
            db,
            "bets",
            "add",
            "--decision-id",
            decision_id,
            "--outcome-id",
            ids[0],
            "--hypothesis",
            "Publishing gets under five minutes",
            "--target",
            "6.0",
            "--measure-by",
            "2026-04-01",
            "--json",
        ],
    )
    assert added.exit_code == 0, added.output
    bet = json.loads(added.output)

    listed = runner.invoke(app, ["--db", db, "bets", "list", "--json"])
    assert listed.exit_code == 0, listed.output
    assert [item["id"] for item in json.loads(listed.output)] == [bet["id"]]

    shown = runner.invoke(app, ["--db", db, "bets", "show", "--bet-id", bet["id"], "--json"])
    assert shown.exit_code == 0, shown.output
    assert json.loads(shown.output)["id"] == bet["id"]


def test_decide_record_prints_the_choice_and_the_rejected_option(tmp_path) -> None:
    db = str(tmp_path / "studio.db")
    job_id, ids = _seed(db)

    result = runner.invoke(
        app,
        [
            "--db",
            db,
            "decide",
            "record",
            "--job-id",
            job_id,
            "--choose",
            ids[0],
            "--reject",
            f"{ids[1]}=Support cost is not the bottleneck.",
            "--rationale",
            "The publishing path blocks every release.",
            "--decided-by",
            "dana",
            "--decided-at",
            "2026-11-15T00:00:00Z",
        ],
    )

    assert result.exit_code == 0, result.output
    assert "Decision recorded:" in result.output
    assert f"Chose: {ids[0]}" in result.output


def test_decide_record_refuses_a_rejection_without_a_separator(tmp_path) -> None:
    db = str(tmp_path / "studio.db")
    job_id, ids = _seed(db)

    result = runner.invoke(
        app,
        [
            "--db",
            db,
            "decide",
            "record",
            "--job-id",
            job_id,
            "--choose",
            ids[0],
            "--reject",
            "no-separator-here",
            "--rationale",
            "The publishing path blocks every release.",
            "--decided-by",
            "dana",
        ],
    )

    assert result.exit_code != 0
    assert "Traceback" not in result.output
    assert "OUTCOME_ID=REASON" in result.output


def _bet_json(db: str, decision_id: str, outcome_id: str) -> dict:
    added = runner.invoke(
        app,
        [
            "--db",
            db,
            "bets",
            "add",
            "--decision-id",
            decision_id,
            "--outcome-id",
            outcome_id,
            "--hypothesis",
            "Publishing gets under five minutes",
            "--target",
            "6.0",
            "--measure-by",
            "2026-04-01",
            "--json",
        ],
    )
    assert added.exit_code == 0, added.output
    return json.loads(added.output)


def test_bets_advance_to_running_requires_a_disproof_condition(tmp_path) -> None:
    db = str(tmp_path / "studio.db")
    job_id, ids = _seed(db)
    decision_id = _decide(db, job_id, ids[0])
    bet = _bet_json(db, decision_id, ids[0])

    refused = runner.invoke(
        app, ["--db", db, "bets", "advance", "--bet-id", bet["id"], "--status", "running"]
    )
    assert refused.exit_code != 0
    assert "disproof" in refused.output.lower()
    assert "Traceback" not in refused.output


def test_bets_disprove_verdict_and_measure(tmp_path) -> None:
    db = str(tmp_path / "studio.db")
    job_id, ids = _seed(db)
    decision_id = _decide(db, job_id, ids[0])
    bet = _bet_json(db, decision_id, ids[0])

    added = runner.invoke(
        app,
        [
            "--db",
            db,
            "bets",
            "disprove",
            "--bet-id",
            bet["id"],
            "--metric",
            "opportunity",
            "--op",
            "at_or_below",
            "--threshold",
            "11",
            "--by",
            "2026-04-01",
            "--rationale",
            "no movement would disprove it",
        ],
    )
    assert added.exit_code == 0, added.output
    running = runner.invoke(
        app, ["--db", db, "bets", "advance", "--bet-id", bet["id"], "--status", "running"]
    )
    assert running.exit_code == 0, running.output

    report = json.loads(
        runner.invoke(app, ["--db", db, "bets", "verdict", "--bet-id", bet["id"], "--json"]).output
    )
    assert report["summary"] == {"disproved": 0, "holding": 0, "no_data": 1}
    verdict_text = runner.invoke(app, ["--db", db, "bets", "verdict", "--bet-id", bet["id"]]).output
    assert "no_data" in verdict_text

    measured = json.loads(
        runner.invoke(app, ["--db", db, "bets", "measure", "--bet-id", bet["id"], "--json"]).output
    )
    assert measured["result"] == "no_data"
    assert measured["disproof"][0]["verdict"] == "no_data"
    measured_text = runner.invoke(
        app, ["--db", db, "bets", "measure", "--bet-id", bet["id"]]
    ).output
    assert "Disproof conditions" in measured_text


def test_bets_undisprove_removes_a_condition_until_the_bet_is_measured(tmp_path) -> None:
    """Removal is reachable from the CLI, and the measured lock still applies."""
    db = str(tmp_path / "studio.db")
    job_id, ids = _seed(db)
    decision_id = _decide(db, job_id, ids[0])
    bet = _bet_json(db, decision_id, ids[0])

    for metric, op, threshold, rationale in (
        ("opportunity", "at_or_below", "11", "no movement would disprove it"),
        ("satisfaction", "above", "9", "a jump would disprove it"),
    ):
        added = runner.invoke(
            app,
            [
                "--db",
                db,
                "bets",
                "disprove",
                "--bet-id",
                bet["id"],
                "--metric",
                metric,
                "--op",
                op,
                "--threshold",
                threshold,
                "--by",
                "2026-04-01",
                "--rationale",
                rationale,
                "--json",
            ],
        )
        assert added.exit_code == 0, added.output
    assert len(json.loads(added.output)["disproof"]) == 2

    removed = runner.invoke(
        app, ["--db", db, "bets", "undisprove", "--bet-id", bet["id"], "--index", "0", "--json"]
    )
    assert removed.exit_code == 0, removed.output
    assert [c["metric"] for c in json.loads(removed.output)["disproof"]] == ["satisfaction"]

    text = runner.invoke(
        app, ["--db", db, "bets", "undisprove", "--bet-id", bet["id"], "--index", "0"]
    )
    assert text.exit_code == 0, text.output
    assert "now has 0 disproof condition(s)" in text.output

    out_of_range = runner.invoke(
        app, ["--db", db, "bets", "undisprove", "--bet-id", bet["id"], "--index", "4"]
    )
    assert out_of_range.exit_code != 0
    assert "no disproof condition at index 4" in out_of_range.output
    assert "Traceback" not in out_of_range.output

    readded = runner.invoke(
        app,
        [
            "--db",
            db,
            "bets",
            "disprove",
            "--bet-id",
            bet["id"],
            "--metric",
            "opportunity",
            "--op",
            "at_or_below",
            "--threshold",
            "11",
            "--by",
            "2026-04-01",
            "--rationale",
            "no movement would disprove it",
            "--json",
        ],
    )
    assert readded.exit_code == 0, readded.output
    assert len(json.loads(readded.output)["disproof"]) == 1

    for status in ("running", "measured"):
        moved = runner.invoke(
            app, ["--db", db, "bets", "advance", "--bet-id", bet["id"], "--status", status]
        )
        assert moved.exit_code == 0, moved.output
    locked = runner.invoke(
        app, ["--db", db, "bets", "undisprove", "--bet-id", bet["id"], "--index", "0"]
    )
    assert locked.exit_code != 0
    assert "locked" in locked.output
    assert "Traceback" not in locked.output


def test_bets_disprove_rejects_a_bad_date_or_metric(tmp_path) -> None:
    db = str(tmp_path / "studio.db")
    job_id, ids = _seed(db)
    decision_id = _decide(db, job_id, ids[0])
    bet = _bet_json(db, decision_id, ids[0])

    bad_date = runner.invoke(
        app,
        [
            "--db",
            db,
            "bets",
            "disprove",
            "--bet-id",
            bet["id"],
            "--metric",
            "opportunity",
            "--op",
            "below",
            "--threshold",
            "5",
            "--by",
            "not-a-date",
            "--rationale",
            "why",
        ],
    )
    assert bad_date.exit_code != 0
    assert "ISO date" in bad_date.output

    bad_metric = runner.invoke(
        app,
        [
            "--db",
            db,
            "bets",
            "disprove",
            "--bet-id",
            bet["id"],
            "--metric",
            "revenue",
            "--op",
            "below",
            "--threshold",
            "5",
            "--by",
            "2026-04-01",
            "--rationale",
            "why",
        ],
    )
    assert bad_metric.exit_code != 0
    assert "unsupported disproof metric" in bad_metric.output
