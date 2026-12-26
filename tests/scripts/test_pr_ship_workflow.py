"""Contract tests for the PR Ship workflow (``.github/workflows/pr-ship.yml``)."""

from __future__ import annotations

import re
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / ".github" / "workflows" / "pr-ship.yml"


def _parsed() -> dict:
    return yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))


def test_triggers_cover_ci_completion_main_push_schedule_and_dispatch():
    data = _parsed()
    # PyYAML parses bare `on:` as boolean True.
    triggers = data[True]
    assert "workflow_run" in triggers
    assert set(triggers["workflow_run"]["workflows"]) == {"CI", "PR guardrails"}
    assert "push" in triggers
    assert "main" in triggers["push"]["branches"]
    assert "schedule" in triggers
    assert "workflow_dispatch" in triggers
    # Never run on untrusted pull_request_target.
    assert "pull_request_target" not in triggers


def test_concurrency_serializes_train_without_cancelling_in_flight_merges():
    data = _parsed()
    assert data["concurrency"]["group"] == "pr-ship-train"
    assert data["concurrency"]["cancel-in-progress"] is False


def test_checkout_pins_main_and_never_runs_pr_code():
    data = _parsed()
    steps = data["jobs"]["ship"]["steps"]
    checkouts = [s for s in steps if (s.get("uses") or "").startswith("actions/checkout")]
    assert len(checkouts) == 1
    assert checkouts[0]["with"]["ref"] == "main"
    assert checkouts[0]["with"]["persist-credentials"] is False


def test_uses_github_app_token_with_graceful_fallback():
    text = WORKFLOW.read_text(encoding="utf-8")
    assert re.search(r"uses: actions/create-github-app-token@[0-9a-f]{40} # v3\b", text)
    assert "RELEASE_PLEASE_APP_CLIENT_ID" in text
    assert "RELEASE_PLEASE_APP_PRIVATE_KEY" in text
    assert "continue-on-error: true" in text
    assert "steps.app-token.outputs.token || github.token" in text


def test_calls_tested_python_entrypoint_with_summary():
    text = WORKFLOW.read_text(encoding="utf-8")
    assert "python3 scripts/pr_ship.py" in text
    assert "--summary-file" in text
    assert "python3 -c" not in text


def test_disables_branch_updates_when_app_token_unavailable():
    data = _parsed()
    steps = data["jobs"]["ship"]["steps"]
    run_steps = [s for s in steps if s.get("name") == "Run PR Ship train"]
    assert len(run_steps) == 1
    step = run_steps[0]
    assert step["env"]["HAS_APP_TOKEN"] == "${{ steps.app-token.outputs.token != '' }}"
    assert "--max-updates 0" in step["run"]
    assert 'HAS_APP_TOKEN" != "true"' in step["run"]
