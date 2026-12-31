"""Test the AI merge authorization and the check-suite gate it reads.

``pr_ai_authorize.py`` owns two things: the ``ai-merge-authorized`` label and
the CI verdict both merge workflows share. The gate is pinned against the
failure that merged #1100 -- a green legacy commit status standing in for a
check suite that had not reported yet (ADR 0009).
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))

from pr_ai_authorize import (  # noqa: E402
    BLOCKING_CONCLUSIONS,
    CONTROL_CHECKS,
    LABEL,
    MANAGED_LABELS,
    compute_ai_merge_authorized,
    compute_ai_merge_trust,
    compute_ci_state,
    compute_merge_readiness,
    decide,
    gather_facts,
    plan_actions,
)

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github" / "workflows"


def check(name, conclusion="success", status="completed", app="github-actions"):
    """One check run as the check-runs API reports it."""
    run = {"name": name, "status": status, "conclusion": conclusion}
    if app is not None:
        run["app"] = {"slug": app}
    return run


def green_checks():
    return [
        check("CI green"),
        check("PR guardrails"),
        check("lint"),
        check("test (3.10)"),
        check("test (3.11)"),
        check("test (3.12)"),
        check("End-to-end"),
    ]


def base_facts(**overrides):
    facts = {
        "author": {"login": "alehar9320", "type": "User"},
        "branch": "fix/a-small-typo",
        "commits": [],
        "body": "",
        "files": [],
        "labels": ["ai-merge-safe", "ready-for-merge"],
        "state": "open",
        "draft": False,
        "base": {"ref": "main"},
        "checks": green_checks(),
    }
    facts.update(overrides)
    return facts


# ---------------------------------------------------------------------------
# Gate 1 — trust label ("ai-merge-safe")
# ---------------------------------------------------------------------------


def test_requires_ai_merge_safe():
    facts = base_facts(labels=["ready-for-merge"])
    assert compute_ai_merge_authorized(facts) == set()


def test_ai_merge_safe_satisfies_gate_one():
    assert compute_ai_merge_authorized(base_facts()) == {LABEL}


# ---------------------------------------------------------------------------
# Gate 2 — CI green (the head commit's check suite)
# ---------------------------------------------------------------------------


def test_requires_a_green_check_suite():
    checks = green_checks()
    checks[0] = check("CI green", conclusion="failure")
    assert compute_ai_merge_authorized(base_facts(checks=checks)) == set()


def test_a_green_check_suite_satisfies_gate_two():
    assert compute_ai_merge_authorized(base_facts()) == {LABEL}


@pytest.mark.parametrize("conclusion", sorted(BLOCKING_CONCLUSIONS))
def test_a_blocking_conclusion_on_a_required_check_removes_the_label(conclusion):
    checks = green_checks()
    checks[0] = check("CI green", conclusion=conclusion)
    assert compute_ai_merge_authorized(base_facts(checks=checks)) == set()


def test_a_failing_non_advisory_job_removes_the_label():
    checks = green_checks() + [check("CodeQL", conclusion="failure")]
    assert compute_ai_merge_authorized(base_facts(checks=checks)) == set()


def test_a_failing_advisory_job_does_not_block():
    checks = [
        check("CI green"),
        check("PR guardrails"),
        check("End-to-end", conclusion="failure"),
    ]
    facts = base_facts(checks=checks)
    assert compute_ci_state(facts)["state"] == "green"
    assert compute_ai_merge_authorized(facts) == {LABEL}


def test_compute_ci_state_pauses_on_main_checks_lookup_error():
    facts = base_facts(checks=green_checks())
    facts["main_checks"] = []
    facts["main_checks_error"] = True
    state = compute_ci_state(facts)
    assert state["state"] == "pending"
    assert "main" in state["reason"].lower()
    assert compute_ai_merge_authorized(facts) == set()


def test_the_advisory_failure_is_reported():
    checks = [
        check("CI green"),
        check("PR guardrails"),
        check("End-to-end", conclusion="failure"),
    ]
    assert compute_ci_state(base_facts(checks=checks))["advisory"] == ["End-to-end"]


def test_the_e2e_switch_turns_the_advisory_lane_into_a_gate(monkeypatch):
    monkeypatch.setenv("AGENTIC_ODI_E2E_BLOCKING", "true")
    checks = [
        check("CI green"),
        check("PR guardrails"),
        check("End-to-end", conclusion="failure"),
    ]
    state = compute_ci_state(base_facts(checks=checks))
    assert state["state"] == "red"
    assert "End-to-end" in state["blocking"]
    assert compute_ai_merge_authorized(base_facts(checks=checks)) == set()


def test_a_pending_check_is_not_green():
    checks = green_checks() + [check("studio", status="in_progress", conclusion="")]
    facts = base_facts(checks=checks)
    assert compute_ci_state(facts)["state"] == "pending"
    assert compute_ai_merge_authorized(facts) == set()


def test_a_missing_required_check_is_not_green():
    facts = base_facts(checks=[check("lint"), check("End-to-end")])
    state = compute_ci_state(facts)
    assert state["state"] == "pending"
    assert state["missing"] == ["CI green", "PR guardrails"]
    assert compute_ai_merge_authorized(facts) == set()


def test_the_legacy_combined_status_cannot_make_a_red_suite_green():
    """#1100: `.status` read success while every Actions check was still queued."""
    facts = base_facts(
        status="success",
        checks=[check("CI green", conclusion="failure")],
    )
    assert compute_ai_merge_authorized(facts) == set()


def test_a_cancelled_superseded_check_is_not_a_failure():
    """Label workflows cancel each other; a cancelled run is not a red test."""
    checks = green_checks() + [check("Label pull request", conclusion="cancelled")]
    assert compute_ci_state(base_facts(checks=checks))["state"] == "green"


def test_a_cancelled_required_check_is_not_green():
    """`CI green` must report success, not merely avoid reporting failure."""
    checks = green_checks()
    checks[0] = check("CI green", conclusion="cancelled")
    facts = base_facts(checks=checks)
    state = compute_ci_state(facts)
    assert state["state"] == "pending"
    assert state["unconfirmed"] == ["CI green"]
    assert compute_ai_merge_authorized(facts) == set()


def test_a_third_party_check_run_does_not_gate():
    """A vendor outage is not a failing test and is not a required check."""
    checks = [
        check("CI green"),
        check("PR guardrails"),
        check(
            "Workers Builds: agentic-odi",
            conclusion="failure",
            app="cloudflare-workers-and-pages",
        ),
    ]
    assert compute_ci_state(base_facts(checks=checks))["state"] == "green"


def test_the_control_jobs_do_not_judge_themselves():
    """The workflow that asks is a check run on the same head it is judging."""
    checks = green_checks() + [
        check("Label pull request", status="in_progress", conclusion=""),
        check("Auto-merge authorized PR", status="in_progress", conclusion=""),
    ]
    state = compute_ci_state(base_facts(checks=checks))
    assert state["state"] == "green"
    assert state["pending"] == []
    assert state["control"] == ["Auto-merge authorized PR", "Label pull request"]
    assert compute_ai_merge_authorized(base_facts(checks=checks)) == {LABEL}


def test_a_failed_control_run_does_not_block_a_merge():
    """A control run's failure is its own bug, not evidence about the change."""
    checks = green_checks() + [
        check("Auto-merge authorized PR", conclusion="failure"),
        check("Label pull request", conclusion="cancelled"),
    ]
    assert compute_ci_state(base_facts(checks=checks))["state"] == "green"


def _job_names(path: Path) -> set[str]:
    """The ``name:`` of every job in a workflow file."""
    names: set[str] = set()
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith("    name: "):
            names.add(line.split("name: ", 1)[1].strip())
    return names


def test_the_control_check_names_are_the_workflow_job_names():
    """A renamed job would count its own run and never turn green again."""
    names = (
        _job_names(WORKFLOWS / "pr-ai-authorize.yml")
        | _job_names(WORKFLOWS / "pr-ai-merge-act.yml")
        | _job_names(WORKFLOWS / "pr-merge-autopilot.yml")
    )
    assert "Decide and arm" in CONTROL_CHECKS
    assert CONTROL_CHECKS <= names, (
        f"the verdict ignores {sorted(CONTROL_CHECKS)}, but the workflows name "
        f"{sorted(names)}; the gate would count its own running job"
    )


def test_an_unrecognised_conclusion_is_not_green():
    checks = [check("CI green"), check("PR guardrails"), check("lint", conclusion="")]
    assert compute_ci_state(base_facts(checks=checks))["state"] == "pending"


def test_uppercase_conclusions_are_accepted():
    checks = [
        check("CI green", conclusion="SUCCESS"),
        check("PR guardrails", conclusion="SUCCESS"),
    ]
    assert compute_ai_merge_authorized(base_facts(checks=checks)) == {LABEL}


# ---------------------------------------------------------------------------
# Gate 3 — no merge conflicts ("ready-for-merge")
# ---------------------------------------------------------------------------


def test_requires_ready_for_merge():
    assert compute_ai_merge_authorized(base_facts(labels=["ai-merge-safe"])) == set()


# ---------------------------------------------------------------------------
# Gate 4 — hygiene
# ---------------------------------------------------------------------------


def test_closed_pr_removes_label():
    assert compute_ai_merge_authorized(base_facts(state="closed")) == set()


def test_draft_pr_removes_label():
    assert compute_ai_merge_authorized(base_facts(draft=True)) == set()


def test_pr_not_targeting_main_removes_label():
    assert compute_ai_merge_authorized(base_facts(base={"ref": "feature/x"})) == set()


def test_pr_not_targeting_main_removes_label_string_base():
    """The workflow passes ``base`` as a plain string (``baseRefName``)."""
    assert compute_ai_merge_authorized(base_facts(base="feature/x")) == set()


def test_missing_checks_are_fail_closed():
    """A missing CI signal must never allow the label."""
    facts = base_facts()
    del facts["checks"]
    assert compute_ai_merge_authorized(facts) == set()


def test_missing_state_is_fail_closed():
    facts = base_facts()
    del facts["state"]
    assert compute_ai_merge_authorized(facts) == set()


def test_missing_base_is_fail_closed():
    facts = base_facts()
    del facts["base"]
    assert compute_ai_merge_authorized(facts) == set()


# ---------------------------------------------------------------------------
# All gates pass
# ---------------------------------------------------------------------------


def test_all_gates_pass_applies_label():
    assert compute_ai_merge_authorized(base_facts()) == {LABEL}


# ---------------------------------------------------------------------------
# Tolerances
# ---------------------------------------------------------------------------


def test_missing_keys_are_fail_closed_not_errors():
    assert compute_ai_merge_authorized({}) == set()


def test_managed_label_owns_only_ai_merge_authorized():
    assert MANAGED_LABELS == frozenset({LABEL})


# ---------------------------------------------------------------------------
# The CLI both workflows call
# ---------------------------------------------------------------------------


def _run(*arguments, **kwargs):
    script = Path(__file__).resolve().parents[2] / "scripts" / "pr_ai_authorize.py"
    return subprocess.run(
        [sys.executable, str(script), *arguments],
        capture_output=True,
        text=True,
        check=False,
        **kwargs,
    )


def test_the_cli_prints_nothing_when_no_gate_passes():
    facts = base_facts(labels=["ready-for-merge"])
    result = _run(input=json.dumps(facts))
    assert result.returncode == 0, result.stderr
    assert result.stdout == ""


def test_the_cli_prints_the_label_when_all_gates_pass():
    result = _run(input=json.dumps(base_facts()))
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == LABEL


def test_the_cli_prints_the_ci_state_for_the_merge_workflow():
    result = _run("--ci-state", input=json.dumps(base_facts()))
    assert result.returncode == 0, result.stderr
    verdict = json.loads(result.stdout)
    assert verdict["state"] == "green"
    assert verdict["blocking"] == []
    assert verdict["missing"] == []


def test_the_ci_state_cli_reports_a_red_suite():
    checks = [check("CI green", conclusion="failure"), check("PR guardrails")]
    result = _run("--ci-state", input=json.dumps(base_facts(checks=checks)))
    assert result.returncode == 0, result.stderr
    verdict = json.loads(result.stdout)
    assert verdict["state"] == "red"
    assert verdict["blocking"] == ["CI green"]


def test_the_cli_fails_loudly_on_unreadable_input():
    result = _run(input="not json")
    assert result.returncode == 1
    assert "could not read" in result.stderr


def test_managed_cli_prints_only_ai_merge_authorized():
    result = _run("--managed")
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == LABEL


def test_the_checkout_pins_main_not_the_pull_request_head():
    """The gate reads only repo scripts, so it must check out ``main``.

    The default ref for a ``pull_request`` event is the merge commit. When a
    branch carries a stray gitlink (mode 160000, no ``.gitmodules`` url),
    ``actions/checkout`` runs ``git submodule foreach`` while it strips its auth
    header and git exits 128, failing the step before any command runs. The
    script this job runs (``scripts/pr_ai_authorize.py``) lives on ``main`` but
    may not yet be on a stacked PR's base branch, so pinning ``main`` both
    avoids the merge-commit failure and guarantees the script is present.
    """
    workflow = yaml.safe_load((WORKFLOWS / "pr-ai-authorize.yml").read_text(encoding="utf-8"))
    checkouts = [
        step
        for step in workflow["jobs"]["labels"]["steps"]
        if (step.get("uses") or "").startswith("actions/checkout")
    ]
    assert checkouts, "the labeler runs scripts/pr_ai_authorize.py and needs a tree"
    for step in checkouts:
        assert step["with"]["ref"] == "main"


def test_red_main_circuit_breaker_blocks_green_pr() -> None:
    pr_checks = [
        {"name": "CI green", "status": "completed", "conclusion": "success"},
        {"name": "PR guardrails", "status": "completed", "conclusion": "success"},
    ]
    assert compute_ci_state({"checks": pr_checks})["state"] == "green"
    assert (
        compute_ci_state(
            {
                "checks": pr_checks,
                "main_checks": [
                    {"name": "CI green", "status": "completed", "conclusion": "success"}
                ],
            }
        )["state"]
        == "green"
    )
    red = compute_ci_state(
        {
            "checks": pr_checks,
            "main_checks": [{"name": "CI green", "status": "completed", "conclusion": "failure"}],
        }
    )
    assert red["state"] == "red"
    assert "main is currently red" in red["reason"]


# ---------------------------------------------------------------------------
# Merge readiness — computed, never an input (#1267)
# ---------------------------------------------------------------------------


def ready_facts(**overrides):
    """Facts for a pull request branch protection would accept."""
    facts = base_facts(labels=[], mergeable="MERGEABLE")
    facts.update(overrides)
    return facts


def test_green_and_mergeable_is_ready_without_any_label():
    """Readiness needs no ``ready-for-merge`` label and no human action."""
    readiness = compute_merge_readiness(ready_facts())
    assert readiness.ready is True
    assert readiness.state == "ready"
    assert readiness.reasons == ()


def test_a_red_advisory_check_is_a_note_never_a_reason():
    """``End-to-end`` red leaves GitHub's merge state ``UNSTABLE``; that is the
    bug that made ``ready-for-merge`` unreachable. It must not block."""
    checks = [c for c in green_checks() if c["name"] != "End-to-end"]
    checks.append(check("End-to-end", conclusion="failure"))
    readiness = compute_merge_readiness(ready_facts(checks=checks))
    assert readiness.ready is True
    assert any("End-to-end" in note for note in readiness.notes)
    assert readiness.reasons == ()


def test_a_required_check_pending_is_not_ready():
    checks = [check("CI green", status="in_progress", conclusion=None), check("PR guardrails")]
    readiness = compute_merge_readiness(ready_facts(checks=checks))
    assert readiness.ready is False
    assert readiness.state == "pending"


def test_a_failing_required_check_blocks():
    checks = [check("CI green", conclusion="failure"), check("PR guardrails")]
    readiness = compute_merge_readiness(ready_facts(checks=checks))
    assert readiness.ready is False
    assert readiness.state == "blocked"


def test_conflicting_pull_request_is_not_ready():
    readiness = compute_merge_readiness(ready_facts(mergeable="CONFLICTING"))
    assert readiness.ready is False
    assert any("conflict" in reason for reason in readiness.reasons)


def test_unknown_mergeability_fails_closed():
    """GitHub reports ``UNKNOWN`` while it computes mergeability."""
    assert compute_merge_readiness(ready_facts(mergeable="UNKNOWN")).ready is False
    missing = ready_facts()
    del missing["mergeable"]
    assert compute_merge_readiness(missing).ready is False


def test_a_draft_is_not_ready():
    assert compute_merge_readiness(ready_facts(draft=True)).ready is False


def test_a_non_main_base_is_not_ready():
    assert compute_merge_readiness(ready_facts(base={"ref": "release/1"})).ready is False


def test_a_human_override_blocks_readiness():
    readiness = compute_merge_readiness(ready_facts(labels=["do-not-merge"]))
    assert readiness.ready is False
    assert any("override" in reason for reason in readiness.reasons)


def test_empty_facts_fail_closed_without_raising():
    readiness = compute_merge_readiness({})
    assert readiness.ready is False
    assert readiness.reasons


# ---------------------------------------------------------------------------
# The label and arming plan
# ---------------------------------------------------------------------------


def test_a_ready_pull_request_gets_every_label_and_is_armed():
    actions = plan_actions(compute_merge_readiness(ready_facts()), [], armed=False, trust_safe=True)
    assert actions["add"] == ["ai-merge-authorized", "ai-merge-safe", "ready-for-merge"]
    assert actions["arm"] is True
    assert actions["disarm"] is False


def test_an_already_armed_ready_pull_request_is_not_rearmed():
    """Re-issuing ``--auto`` every run is noise; a green verdict never disarms."""
    actions = plan_actions(compute_merge_readiness(ready_facts()), [], armed=True, trust_safe=True)
    assert actions["arm"] is False
    assert actions["disarm"] is False


def test_a_blocked_pull_request_loses_the_merge_labels_and_is_disarmed():
    readiness = compute_merge_readiness(ready_facts(mergeable="CONFLICTING"))
    actions = plan_actions(readiness, ["ready-for-merge", "ai-merge-safe"], armed=True)
    assert "ready-for-merge" in actions["remove"]
    assert actions["disarm"] is True
    assert actions["add"] == ["merge-conflict"]


def test_a_human_override_is_never_fought():
    labels = ["do-not-merge", "ready-for-merge", "ai-merge-safe"]
    readiness = compute_merge_readiness(ready_facts(labels=labels))
    actions = plan_actions(readiness, labels, armed=True)
    assert actions["add"] == []
    assert actions["remove"] == []


# ---------------------------------------------------------------------------
# --decide performs no mutating call
# ---------------------------------------------------------------------------


def _fake_runner(commands, meta=None, checks=None, commits=None, files=None, compare=None):
    """A ``gh`` stand-in that records every command it is asked to run."""
    meta = (
        dict(meta)
        if meta is not None
        else {
            "author": {"login": "alehar9320"},
            "body": "",
            "headRefName": "fix/one-thing",
            "baseRefName": "main",
            "baseRefOid": "base000",
            "isDraft": False,
            "state": "OPEN",
            "labels": [{"name": "safe to merge"}],
            "mergeable": "MERGEABLE",
            "headRefOid": "abc123",
        }
    )
    meta.setdefault("baseRefOid", "base000")
    checks = (
        checks
        if checks is not None
        else [{"total_count": len(green_checks()), "check_runs": green_checks()}]
    )
    if compare is None:
        raw_commits = commits if commits is not None else [[{"sha": "abc123"}]]
        flat_commits = [
            item for page in raw_commits for item in (page if isinstance(page, list) else [page])
        ]
        raw_files = (
            files
            if files is not None
            else [
                [
                    {
                        "filename": "packages/core/foo.py",
                        "additions": 10,
                        "deletions": 2,
                        "status": "modified",
                    }
                ]
            ]
        )
        flat_files = [
            item for page in raw_files for item in (page if isinstance(page, list) else [page])
        ]
        compare = [
            {
                "base_commit": {"sha": meta.get("baseRefOid", "base000")},
                "total_commits": len(flat_commits),
                "commits": flat_commits,
                "files": flat_files,
            }
        ]

    def run(args):
        commands.append(list(args))
        if args[:2] == ["pr", "view"]:
            return json.dumps(meta)
        endpoint = args[1] if len(args) > 1 else ""
        if "/compare/" in endpoint:
            return json.dumps(compare)
        return json.dumps(checks)

    return run


def test_decide_writes_nothing_and_reads_only():
    commands = []
    decision = decide(42, "alehar9320/agentic-odi", run=_fake_runner(commands))
    assert decision["ready"] is True
    assert decision["actions"]["arm"] is True
    assert commands, "the decision must read facts"
    forbidden = {"edit", "merge", "comment", "close", "reopen", "label", "delete"}
    for args in commands:
        assert not (set(args) & forbidden), f"mutating call: {args}"


def test_decide_reports_a_blocked_pull_request():
    commands = []
    meta = {
        "author": {"login": "alehar9320"},
        "body": "",
        "headRefName": "fix/one-thing",
        "baseRefName": "main",
        "isDraft": False,
        "state": "OPEN",
        "labels": [],
        "mergeable": "CONFLICTING",
        "headRefOid": "abc123",
    }
    decision = decide(7, "alehar9320/agentic-odi", run=_fake_runner(commands, meta=meta))
    assert decision["ready"] is False
    assert decision["actions"]["arm"] is False


def test_decide_combines_all_check_run_pages_and_blocks_on_page_two_failure():
    commands = []
    pages = [
        {"total_count": 3, "check_runs": [check("CI green"), check("PR guardrails")]},
        {"total_count": 3, "check_runs": [check("lint", conclusion="failure")]},
    ]
    decision = decide(42, "alehar9320/agentic-odi", run=_fake_runner(commands, checks=pages))
    assert decision["ready"] is False
    assert decision["state"] == "blocked"
    assert any(
        "--paginate" in cmd and "--slurp" in cmd
        for cmd in commands
        if "check-runs" in " ".join(cmd)
    )


def test_decide_combines_all_check_run_pages_and_finds_required_check_on_page_two():
    commands = []
    pages = [
        {"total_count": 2, "check_runs": [check("CI green")]},
        {"total_count": 2, "check_runs": [check("PR guardrails")]},
    ]
    decision = decide(42, "alehar9320/agentic-odi", run=_fake_runner(commands, checks=pages))
    assert decision["ready"] is True


def test_decide_fails_closed_when_check_runs_pagination_is_incomplete():
    commands = []
    pages = [
        {"total_count": 5, "check_runs": [check("CI green"), check("PR guardrails")]},
    ]
    decision = decide(42, "alehar9320/agentic-odi", run=_fake_runner(commands, checks=pages))
    assert decision["ready"] is False
    assert any("check-runs" in reason for reason in decision["reasons"])


def test_decide_fails_closed_when_check_runs_lookup_errors():
    def failing_run(args):
        if args[:2] == ["pr", "view"]:
            return json.dumps(
                {
                    "author": {"login": "alehar9320"},
                    "body": "",
                    "headRefName": "fix/one-thing",
                    "baseRefName": "main",
                    "isDraft": False,
                    "state": "OPEN",
                    "labels": [{"name": "safe to merge"}],
                    "mergeable": "MERGEABLE",
                    "headRefOid": "abc123",
                }
            )
        if any("check-runs" in arg for arg in args):
            raise RuntimeError("HTTP 502 Bad Gateway")
        return json.dumps([])

    decision = decide(42, "alehar9320/agentic-odi", run=failing_run)
    assert decision["ready"] is False
    assert any("check-runs" in reason for reason in decision["reasons"])


def test_a_ready_pull_request_failing_trust_gates_is_not_armed_and_loses_trust_labels():
    actions = plan_actions(
        compute_merge_readiness(ready_facts()),
        ["ai-merge-safe", "ai-merge-authorized"],
        armed=True,
        trust_safe=False,
    )
    assert actions["add"] == ["ready-for-merge"]
    assert actions["remove"] == ["ai-merge-authorized", "ai-merge-safe"]
    assert actions["arm"] is False
    assert actions["disarm"] is True


def test_decide_denies_trust_for_large_diff():
    commands = []
    large_files = [
        [
            {
                "filename": "packages/core/foo.py",
                "additions": 300,
                "deletions": 0,
                "status": "modified",
            }
        ]
    ]
    decision = decide(42, "alehar9320/agentic-odi", run=_fake_runner(commands, files=large_files))
    assert decision["ready"] is True
    assert decision["trust_safe"] is False
    assert decision["actions"]["add"] == ["ready-for-merge"]
    assert decision["actions"]["arm"] is False


def test_decide_denies_trust_for_sensitive_workflow_path():
    commands = []
    ci_files = [
        [
            {
                "filename": ".github/workflows/ci.yml",
                "additions": 2,
                "deletions": 1,
                "status": "modified",
            }
        ]
    ]
    decision = decide(42, "alehar9320/agentic-odi", run=_fake_runner(commands, files=ci_files))
    assert decision["ready"] is True
    assert decision["trust_safe"] is False
    assert decision["actions"]["arm"] is False


def test_decide_denies_trust_for_disqualifying_telemetry_or_missing_safe_to_merge():
    commands = []
    meta = {
        "author": {"login": "alehar9320"},
        "body": "",
        "headRefName": "fix/one-thing",
        "baseRefName": "main",
        "isDraft": False,
        "state": "OPEN",
        "labels": [{"name": "safe to merge"}, {"name": "breaking change"}],
        "mergeable": "MERGEABLE",
        "headRefOid": "abc123",
    }
    decision = decide(42, "alehar9320/agentic-odi", run=_fake_runner(commands, meta=meta))
    assert decision["ready"] is True
    assert decision["trust_safe"] is False
    assert decision["actions"]["arm"] is False


def test_decide_fails_closed_on_trust_when_files_lookup_errors():
    def failing_files_run(args):
        if args[:2] == ["pr", "view"]:
            return json.dumps(
                {
                    "author": {"login": "alehar9320"},
                    "body": "",
                    "headRefName": "fix/one-thing",
                    "baseRefName": "main",
                    "baseRefOid": "base000",
                    "isDraft": False,
                    "state": "OPEN",
                    "labels": [{"name": "safe to merge"}],
                    "mergeable": "MERGEABLE",
                    "headRefOid": "abc123",
                }
            )
        endpoint = args[1] if len(args) > 1 else ""
        if "/compare/" in endpoint:
            raise RuntimeError("HTTP 500")
        return json.dumps([{"total_count": len(green_checks()), "check_runs": green_checks()}])

    decision = decide(42, "alehar9320/agentic-odi", run=failing_files_run)
    assert decision["ready"] is True
    assert decision["trust_safe"] is False
    assert decision["actions"]["arm"] is False


def test_decide_binds_trust_inputs_to_recorded_base_and_head_via_compare():
    """Trust inputs must come from ``compare/{baseRefOid}...{headRefOid}``, never PR-number endpoints."""
    commands = []
    decision = decide(42, "alehar9320/agentic-odi", run=_fake_runner(commands))
    assert decision["trust_safe"] is True
    api_endpoints = [cmd[1] for cmd in commands if cmd[0] == "api"]
    assert any(
        "repos/alehar9320/agentic-odi/compare/base000...abc123" in ep for ep in api_endpoints
    )
    assert not any("/pulls/42/files" in ep or "/pulls/42/commits" in ep for ep in api_endpoints)


def test_decide_denies_trust_when_compare_tip_commit_does_not_match_recorded_head():
    commands = []
    mismatched_compare = [
        {
            "base_commit": {"sha": "base000"},
            "total_commits": 1,
            "commits": [{"sha": "different-head-999"}],
            "files": [
                {
                    "filename": "packages/core/foo.py",
                    "additions": 2,
                    "deletions": 1,
                    "status": "modified",
                }
            ],
        }
    ]
    decision = decide(
        42,
        "alehar9320/agentic-odi",
        run=_fake_runner(commands, compare=mismatched_compare),
    )
    assert decision["ready"] is True
    assert decision["trust_safe"] is False
    assert decision["actions"]["arm"] is False


def test_decide_denies_trust_when_compare_base_commit_mismatches():
    commands = []
    mismatched_compare = [
        {
            "base_commit": {"sha": "wrong-base"},
            "total_commits": 1,
            "commits": [{"sha": "abc123"}],
            "files": [
                {
                    "filename": "packages/core/foo.py",
                    "additions": 2,
                    "deletions": 1,
                    "status": "modified",
                }
            ],
        }
    ]
    decision = decide(
        42,
        "alehar9320/agentic-odi",
        run=_fake_runner(commands, compare=mismatched_compare),
    )
    assert decision["ready"] is True
    assert decision["trust_safe"] is False
    assert decision["actions"]["arm"] is False


def test_decide_denies_trust_when_base_or_head_oid_is_missing():
    def missing_base_run(args):
        if args[:2] == ["pr", "view"]:
            return json.dumps(
                {
                    "author": {"login": "alehar9320"},
                    "body": "",
                    "headRefName": "fix/one-thing",
                    "baseRefName": "main",
                    "baseRefOid": "",
                    "isDraft": False,
                    "state": "OPEN",
                    "labels": [{"name": "safe to merge"}],
                    "mergeable": "MERGEABLE",
                    "headRefOid": "abc123",
                }
            )
        return json.dumps([{"total_count": len(green_checks()), "check_runs": green_checks()}])

    decision = decide(42, "alehar9320/agentic-odi", run=missing_base_run)
    assert decision["ready"] is True
    assert decision["trust_safe"] is False
    assert decision["actions"]["arm"] is False


def test_decide_denies_trust_on_unsafe_oid_token():
    commands = []
    meta = {
        "author": {"login": "alehar9320"},
        "body": "",
        "headRefName": "fix/one-thing",
        "baseRefName": "main",
        "baseRefOid": "base000/../evil",
        "isDraft": False,
        "state": "OPEN",
        "labels": [{"name": "safe to merge"}],
        "mergeable": "MERGEABLE",
        "headRefOid": "abc123",
    }
    decision = decide(42, "alehar9320/agentic-odi", run=_fake_runner(commands, meta=meta))
    assert decision["trust_safe"] is False
    assert decision["actions"]["arm"] is False
    assert not any("/compare/" in " ".join(cmd) for cmd in commands)


def test_decide_combines_multipage_compare_commits_without_double_counting_files():
    commands = []
    compare_pages = [
        {
            "base_commit": {"sha": "base000"},
            "total_commits": 2,
            "commits": [{"sha": "commit-1"}],
            "files": [
                {
                    "filename": "packages/core/foo.py",
                    "additions": 100,
                    "deletions": 50,
                    "status": "modified",
                }
            ],
        },
        {
            "base_commit": {"sha": "base000"},
            "total_commits": 2,
            "commits": [{"sha": "abc123"}],
            "files": [],
        },
    ]
    decision = decide(
        42,
        "alehar9320/agentic-odi",
        run=_fake_runner(commands, compare=compare_pages),
    )
    assert decision["ready"] is True
    assert decision["trust_safe"] is True
    assert decision["actions"]["arm"] is True


def test_decide_denies_trust_when_compare_commits_pagination_is_incomplete():
    commands = []
    incomplete_compare = [
        {
            "base_commit": {"sha": "base000"},
            "total_commits": 3,
            "commits": [{"sha": "abc123"}],
            "files": [
                {
                    "filename": "packages/core/foo.py",
                    "additions": 1,
                    "deletions": 0,
                    "status": "modified",
                }
            ],
        }
    ]
    decision = decide(
        42,
        "alehar9320/agentic-odi",
        run=_fake_runner(commands, compare=incomplete_compare),
    )
    assert decision["ready"] is True
    assert decision["trust_safe"] is False
    assert decision["actions"]["arm"] is False


def test_decide_denies_trust_when_compare_files_hit_truncation_limit():
    commands = []
    truncated_files = [
        {"filename": f"docs/f{i}.md", "additions": 0, "deletions": 0, "status": "modified"}
        for i in range(300)
    ]
    decision = decide(
        42,
        "alehar9320/agentic-odi",
        run=_fake_runner(commands, files=[truncated_files]),
    )
    assert decision["ready"] is True
    assert decision["trust_safe"] is False
    assert decision["actions"]["arm"] is False


def test_decide_denies_trust_when_compare_has_files_but_no_commits():
    commands = []
    bad_compare = [
        {
            "base_commit": {"sha": "base000"},
            "total_commits": 0,
            "commits": [],
            "files": [
                {
                    "filename": "packages/core/foo.py",
                    "additions": 1,
                    "deletions": 0,
                    "status": "modified",
                }
            ],
        }
    ]
    decision = decide(
        42,
        "alehar9320/agentic-odi",
        run=_fake_runner(commands, compare=bad_compare),
    )
    assert decision["ready"] is True
    assert decision["trust_safe"] is False
    assert decision["actions"]["arm"] is False


def test_compute_ai_merge_trust_fails_closed_without_matching_trust_head():
    facts = gather_facts(42, "alehar9320/agentic-odi", run=_fake_runner([]))
    readiness = compute_merge_readiness(facts)
    assert readiness.ready is True
    assert compute_ai_merge_trust(facts, readiness) is True

    unbound = dict(facts)
    unbound.pop("trust_head")
    assert compute_ai_merge_trust(unbound, readiness) is False

    mismatched_head = {**facts, "trust_head": "other-sha"}
    assert compute_ai_merge_trust(mismatched_head, readiness) is False

    mismatched_tip = {**facts, "commits": [{"sha": "other-sha"}]}
    assert compute_ai_merge_trust(mismatched_tip, readiness) is False


def test_in_progress_autopilot_control_check_does_not_block_readiness():
    checks = green_checks() + [check("Decide and arm", status="in_progress", conclusion="")]
    readiness = compute_merge_readiness(ready_facts(checks=checks))
    assert readiness.ready is True
    assert "Decide and arm" in readiness.checks["control"]
