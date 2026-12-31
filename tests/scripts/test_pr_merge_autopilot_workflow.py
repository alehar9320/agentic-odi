"""Pin the merge autopilot contract (#1267).

Each assertion is a way the previous four-workflow cascade silently failed:
a trigger GitHub never delivers, a concurrency group shared by every pull
request, a gate stricter than branch protection, and an unpaged sweep.
"""

from __future__ import annotations

import re
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / ".github" / "workflows" / "pr-merge-autopilot.yml"
TEXT = WORKFLOW.read_text(encoding="utf-8")
WORKFLOW_YAML = yaml.safe_load(TEXT)


def _triggers() -> dict:
    parsed = WORKFLOW_YAML
    return parsed[True] if True in parsed else parsed["on"]


def test_the_autopilot_exists():
    assert WORKFLOW.is_file()


def test_no_label_event_trigger():
    """GitHub creates no run for ``labeled`` events caused by ``GITHUB_TOKEN``,
    which is exactly why the label cascade never fired (RC1)."""
    triggers = _triggers()
    assert "pull_request" in triggers
    types = triggers["pull_request"].get("types") or []
    assert "labeled" not in types
    assert "unlabeled" not in types
    assert "types: [labeled" not in TEXT
    assert "  - labeled" not in TEXT


def test_it_wakes_on_pull_request_activity_and_finished_checks():
    triggers = _triggers()
    types = set(triggers["pull_request"].get("types") or [])
    assert {"opened", "synchronize", "reopened", "ready_for_review"} <= types
    assert set(triggers["workflow_run"]["workflows"]) == {"CI", "PR guardrails"}


def test_it_sweeps_on_a_schedule_and_offers_a_dry_run_dispatch():
    triggers = _triggers()
    assert triggers["schedule"]
    dry_run = triggers["workflow_dispatch"]["inputs"]["dry_run"]
    assert dry_run["type"] == "boolean"
    assert dry_run["default"] is True


def test_concurrency_is_per_pull_request_not_per_ref():
    """``github.ref`` is ``refs/heads/main`` for every ``workflow_run`` and
    ``schedule`` run, so a group keyed on it cancelled every run but one (RC2)."""
    concurrency = WORKFLOW_YAML["concurrency"]
    group = concurrency["group"]
    assert "github.ref" not in group
    assert "github.event.pull_request.number" in group
    assert "github.event.workflow_run.head_sha" in group
    assert concurrency["cancel-in-progress"] is False


def test_permissions_are_the_minimum_the_decision_needs():
    permissions = WORKFLOW_YAML["permissions"]
    assert permissions["contents"] == "read"
    assert permissions["pull-requests"] == "write"
    assert permissions["checks"] == "read"
    assert permissions["issues"] == "write"

    job_permissions = WORKFLOW_YAML["jobs"]["autopilot"]["permissions"]
    assert job_permissions["contents"] == "write"
    assert job_permissions["pull-requests"] == "write"
    assert job_permissions["checks"] == "read"
    assert job_permissions["issues"] == "write"


def test_every_pr_list_passes_a_limit():
    """``gh pr list`` caps at 30 rows without ``--limit``, so a six-hourly
    unpaged sweep never saw the whole queue (RC4)."""
    calls = TEXT.split("gh pr list")[1:]
    assert calls, "the autopilot sweeps the queue"
    for call in calls:
        assert "--limit" in call[:200], "a `gh pr list` is missing --limit"


def test_the_decision_is_computed_before_anything_is_written():
    assert "--decide" in TEXT
    assert TEXT.index("--decide") < TEXT.index("--add-label")


def test_writes_are_behind_a_dry_run_gate():
    assert "AGENTIC_ODI_MERGE_AUTOPILOT_WRITE" in TEXT
    assert (
        'if [ "$AUTOPILOT_WRITE" = "true" ]' in TEXT
        or 'elif [ "$AUTOPILOT_WRITE" = "true" ]' in TEXT
    )
    assert 'DRY_RUN="true"' in TEXT
    assert 'if [ "$DRY_RUN" != "true" ]' in TEXT


def test_label_initialization_respects_dry_run():
    steps = WORKFLOW_YAML["jobs"]["autopilot"]["steps"]
    label_step = next(s for s in steps if s.get("name") == "Ensure the merge labels exist")
    cond = label_step["if"]
    assert "inputs.dry_run" in cond
    assert "AGENTIC_ODI_MERGE_AUTOPILOT_WRITE" in cond


def test_self_edit_check_paginates_and_fails_closed():
    assert 'repos/$REPO/pulls/$PR_NUMBER/files?per_page=100" --paginate' in TEXT
    assert "2>/dev/null" not in TEXT
    assert "could not enumerate changed files" in TEXT


def test_self_editing_pr_is_disarmed_before_skipping():
    self_edit_section = TEXT.split(".github/workflows/pr-merge-autopilot.yml")[1].split(
        "decide_args="
    )[0]
    assert "autoMergeRequest" in self_edit_section
    assert 'disarm_pr "$PR_NUMBER"' in self_edit_section
    assert 'if [ "$DRY_RUN" = "true" ]' in self_edit_section


def test_a_failed_disarm_is_retried_and_never_reported_as_success():
    """``gh pr merge --disable-auto || true`` claimed a disarm that may not have
    happened, leaving the pull request armed."""
    assert "disarm_pr() {" in TEXT
    assert "for attempt in 1 2 3; do" in TEXT
    assert "DISARM FAILED" in TEXT
    assert not re.search(r"--disable-auto[^\n]*\|\| true", TEXT)


def test_a_failed_armed_state_read_is_not_treated_as_unarmed():
    assert 'if read_armed="$(gh pr view' in TEXT
    assert "arming state unreadable" in TEXT
    assert "ARMING STATE UNKNOWN" in TEXT


def test_non_self_edit_armed_state_read_fails_closed():
    """A failed ``autoMergeRequest`` read must skip the PR, never assume ``armed=no``."""
    section = TEXT.split("ARMING STATE UNKNOWN")[1].split("decide_args=")[0]
    assert 'armed="no"' not in section
    assert 'if ! armed="$(gh pr view' in section
    assert "could not read auto-merge state" in section
    assert "continue" in section


def test_arming_rereads_the_override_labels():
    """A human can add ``do-not-merge`` between the decision and the arm, and
    the head pin does not cover a label change."""
    arm_section = TEXT.split('if [ "$arm" = "true" ]')[1].split('if [ "$disarm"')[0]
    assert '"do-not-merge"' in arm_section
    assert "arm withheld" in arm_section
    assert arm_section.index("arm withheld") < arm_section.index("--auto --squash")


def test_arm_pins_judged_head_commit():
    assert 'head="$(jq -r \'.head // ""\' <<<"$decision")"' in TEXT
    assert '--match-head-commit "$head"' in TEXT


def test_it_never_arms_a_pull_request_that_edits_itself():
    assert ".github/workflows/pr-merge-autopilot.yml" in TEXT
    assert "skipped (edits the autopilot" in TEXT


def test_the_summary_reports_every_pull_request_it_considered():
    assert "GITHUB_STEP_SUMMARY" in TEXT
    assert re.search(r"\|\s*#\$PR_NUMBER\s*\|", TEXT), "the summary table has one row per PR"


# --- The whole merge path, not just the autopilot -------------------------
#
# #1267's requirements 4 and 7 are properties of the merge path, not of one
# file: a legacy workflow that is still reachable must obey them too, or the
# old cascade reintroduces the cancellation and the truncated sweep.

MERGE_PATH = [
    "pr-merge-autopilot.yml",
    "pr-ai-authorize.yml",
    "pr-ai-merge.yml",
    "pr-ai-merge-act.yml",
    "label-merge-conflicts.yml",
]


def _merge_path_workflows() -> list[tuple[str, str]]:
    return [
        (name, (ROOT / ".github" / "workflows" / name).read_text(encoding="utf-8"))
        for name in MERGE_PATH
    ]


def _concurrency_group(text: str) -> str:
    block = yaml.safe_load(text)["concurrency"]
    return block["group"] if isinstance(block, dict) else block


def _commands(text: str) -> list[str]:
    """One string per shell command, with backslash continuations joined."""
    return text.replace("\\\n", " ").splitlines()


def test_no_merge_path_workflow_keys_concurrency_on_the_ref_alone():
    """Requirement 4: ``github.ref`` is ``refs/heads/main`` for every
    ``workflow_run`` and scheduled sweep, so a group keyed on it alone cancels
    every pull request's run but one."""
    for name, text in _merge_path_workflows():
        group = _concurrency_group(text)
        if "github.ref" not in group:
            continue
        assert "github.event.pull_request.number" in group or "head_sha" in group, (
            f"{name} keys concurrency on github.ref without a per-PR or per-commit key"
        )


def test_every_pull_request_list_in_the_merge_path_passes_a_limit():
    """Requirement 7: ``gh pr list`` caps at 30 rows, so an unqualified call
    silently truncates the queue."""
    offenders = [
        (name, line.strip())
        for name, text in _merge_path_workflows()
        for line in _commands(text)
        if "gh pr list" in line
        and not line.strip().startswith("#")
        and "--limit" not in line
    ]
    assert not offenders, offenders
