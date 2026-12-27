"""Tests for the PR Ship auto-merge engine (``scripts/pr_ship.py``).

Covers risk classification (diff-first, immune to stripped labels), per-PR
gating (CI, review threads, conflicts, hygiene, overrides), serial merge-train
planning (circuit breaker on red main, single-car branch updates, anti-starvation
ordering), and CLI/Markdown rendering.
"""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

import pr_ship
import pytest
from pr_ship import (
    HIGH_RISK_LABEL,
    _fetch_open_prs,
    _needs_rest_files,
    check_main_health,
    classify_risk,
    evaluate_pr,
    main,
    plan_train,
    render_high_risk_comment,
    render_summary,
    run_live,
)

PROTECTED_TEXT = """\
# Protected files
.github/workflows/ci.yml
website/tools/build_site.py
"""


def check(
    name: str,
    *,
    status: str = "completed",
    conclusion: str | None = "success",
    app: str = "github-actions",
) -> dict:
    return {
        "name": name,
        "status": status,
        "conclusion": conclusion,
        "app": {"slug": app},
    }


def green_checks() -> list[dict]:
    return [
        check("CI green"),
        check("PR guardrails"),
        check("lint"),
        check("test (3.12)"),
    ]


def green_main() -> dict:
    return check_main_health([check("CI green")])


def base_facts(**overrides: object) -> dict:
    facts: dict = {
        "number": 100,
        "title": "fix(core): validate input threshold",
        "state": "OPEN",
        "draft": False,
        "is_fork": False,
        "base": "main",
        "head_ref": "fix/validate-threshold",
        "head_sha": "abc1234567890",
        "mergeable": "MERGEABLE",
        "merge_state": "CLEAN",
        "review_decision": "",
        "unresolved_review_threads": 0,
        "auto_merge_armed": False,
        "labels": ["area/core", "size/S"],
        "files": [
            {
                "filename": "packages/core/src/agentic_odi_core/services.py",
                "status": "modified",
                "additions": 20,
                "deletions": 5,
            },
            {
                "filename": "packages/core/tests/test_services.py",
                "status": "modified",
                "additions": 40,
                "deletions": 0,
            },
        ],
        "checks": green_checks(),
    }
    facts.update(overrides)
    return facts


# ---------------------------------------------------------------------------
# Risk classification
# ---------------------------------------------------------------------------


def test_standard_code_and_test_change_is_not_high_risk():
    result = classify_risk(base_facts(), protected_files_text=PROTECTED_TEXT)
    assert result["risk"] == "standard"
    assert result["reasons"] == []


def test_medium_and_large_non_critical_prs_are_standard_risk():
    files = [
        {
            "filename": "packages/core/src/agentic_odi_core/services.py",
            "status": "modified",
            "additions": 900,
            "deletions": 200,
        }
    ]
    result = classify_risk(
        base_facts(files=files, labels=["needs a look", "size/L", "Needs Polish"]),
        protected_files_text=PROTECTED_TEXT,
    )
    assert result["risk"] == "standard"
    assert result["reasons"] == []


def test_stripped_risk_label_does_not_block_standard_pr():
    """External bots (e.g. kilo-code-bot) can strip `safe to merge`; risk is diff-computed."""
    result = classify_risk(
        base_facts(labels=["area/core", "Needs Polish"]),
        protected_files_text=PROTECTED_TEXT,
    )
    assert result["risk"] == "standard"


def test_scripts_bugfix_is_standard_risk():
    files = [
        {
            "filename": "scripts/release_instructions.py",
            "status": "modified",
            "additions": 15,
            "deletions": 3,
        }
    ]
    result = classify_risk(
        base_facts(files=files, labels=["area/release"]),
        protected_files_text=PROTECTED_TEXT,
    )
    assert result["risk"] == "standard"


def test_critical_prefix_forces_high_risk():
    for path in (
        ".github/workflows/ci.yml",
        "./.github/workflows/pr-ship.yml",
        ".github/actions/setup/action.yml",
        ".ci/protected-files.txt",
        "infra/worker.ts",
        "auth/session.py",
        "migrations/001_init.sql",
        "billing/stripe.py",
    ):
        files = [{"filename": path, "status": "modified", "additions": 5, "deletions": 1}]
        result = classify_risk(base_facts(files=files), protected_files_text=PROTECTED_TEXT)
        assert result["risk"] == "high", f"expected high risk for {path}"
        assert any("critical path" in r for r in result["reasons"])


def test_governance_and_config_exact_paths_force_high_risk():
    for path in ("CONSTITUTION.md", "VISION.md", "wrangler.jsonc"):
        files = [{"filename": path, "status": "modified", "additions": 2, "deletions": 1}]
        result = classify_risk(base_facts(files=files), protected_files_text=PROTECTED_TEXT)
        assert result["risk"] == "high", f"expected high risk for {path}"


def test_renaming_away_from_critical_path_still_triggers_high_risk():
    files = [
        {
            "filename": "docs/moved.yml",
            "previous_filename": ".github/workflows/ci.yml",
            "status": "renamed",
            "additions": 0,
            "deletions": 0,
        }
    ]
    result = classify_risk(base_facts(files=files), protected_files_text=PROTECTED_TEXT)
    assert result["risk"] == "high"


def test_deleting_protected_file_forces_high_risk():
    files = [
        {
            "filename": "website/tools/build_site.py",
            "status": "removed",
            "additions": 0,
            "deletions": 100,
        }
    ]
    result = classify_risk(base_facts(files=files), protected_files_text=PROTECTED_TEXT)
    assert result["risk"] == "high"
    assert any("protected file" in r for r in result["reasons"])


def test_dependency_manifest_change_forces_high_risk():
    files = [{"filename": "pyproject.toml", "status": "modified", "additions": 1, "deletions": 1}]
    result = classify_risk(base_facts(files=files), protected_files_text=PROTECTED_TEXT)
    assert result["risk"] == "high"
    assert any("dependency" in r for r in result["reasons"])


def test_xl_diff_forces_high_risk():
    files = [
        {
            "filename": "packages/core/src/agentic_odi_core/big.py",
            "status": "added",
            "additions": 2000,
            "deletions": 0,
        }
    ]
    result = classify_risk(base_facts(files=files), protected_files_text=PROTECTED_TEXT)
    assert result["risk"] == "high"
    assert any("XL" in r for r in result["reasons"])


def test_human_hold_and_high_risk_labels_force_high_risk():
    for label in (
        "do-not-merge",
        "needs human review",
        "Needs Human",
        "deep dive",
        "danger zone",
        "breaking change",
        "needs deep dive",
        "telemetry invalid",
    ):
        result = classify_risk(base_facts(labels=[label]), protected_files_text=PROTECTED_TEXT)
        assert result["risk"] == "high", f"expected high risk for label {label!r}"


# ---------------------------------------------------------------------------
# Per-PR evaluation
# ---------------------------------------------------------------------------


def test_clean_green_standard_pr_merges_now():
    decision = evaluate_pr(base_facts(), protected_files_text=PROTECTED_TEXT)
    assert decision["action"] == "merge_now"
    assert decision["risk"] == "standard"
    assert decision["should_disarm"] is False


def test_pr_with_no_file_changes_is_skipped_and_not_merged():
    decision = evaluate_pr(base_facts(files=[]), protected_files_text=PROTECTED_TEXT)
    assert decision["action"] == "skip"
    assert decision["risk"] == "standard"
    assert decision["should_disarm"] is True
    assert decision["reasons"] == ["PR has no file changes (already merged or empty diff)"]


def test_empty_pr_with_hold_label_preserves_high_risk_while_skipping_and_disarming():
    decision = evaluate_pr(
        base_facts(files=[], labels=["do-not-merge", "ship:high-risk"], auto_merge_armed=True),
        protected_files_text=PROTECTED_TEXT,
    )
    assert decision["action"] == "skip"
    assert decision["risk"] == "high"
    assert decision["should_disarm"] is True
    assert decision["has_high_risk_label"] is True

    plan = plan_train([decision], main_health=green_main())
    assert [d["number"] for d in plan["disarm"]] == [decision["number"]]
    assert plan["unlabel_high_risk"] == []


def test_behind_green_standard_pr_requests_branch_update_priority_0():
    decision = evaluate_pr(
        base_facts(merge_state="BEHIND"),
        protected_files_text=PROTECTED_TEXT,
    )
    assert decision["action"] == "update_branch"
    assert decision["update_priority"] == 0
    assert decision["should_disarm"] is False


def test_behind_unconfirmed_standard_pr_requests_branch_update_priority_1():
    decision = evaluate_pr(
        base_facts(
            merge_state="BEHIND",
            checks=[check("CI green", conclusion="cancelled"), check("PR guardrails")],
        ),
        protected_files_text=PROTECTED_TEXT,
    )
    assert decision["action"] == "update_branch"
    assert decision["update_priority"] == 1


def test_behind_with_actively_running_ci_waits():
    decision = evaluate_pr(
        base_facts(
            merge_state="BEHIND",
            checks=[check("CI green", status="in_progress", conclusion=None)],
        ),
        protected_files_text=PROTECTED_TEXT,
    )
    assert decision["action"] == "wait_ci"
    assert decision["ci_active_pending"] is True


def test_behind_with_red_ci_holds_and_does_not_waste_update():
    decision = evaluate_pr(
        base_facts(
            merge_state="BEHIND",
            checks=[check("CI green", conclusion="failure"), check("PR guardrails")],
        ),
        protected_files_text=PROTECTED_TEXT,
    )
    assert decision["action"] == "hold_ci_red"
    assert decision["should_disarm"] is True


def test_high_risk_pr_holds_and_disarms():
    decision = evaluate_pr(
        base_facts(
            files=[{"filename": ".github/workflows/ci.yml", "status": "modified", "additions": 1}],
            auto_merge_armed=True,
        ),
        protected_files_text=PROTECTED_TEXT,
    )
    assert decision["action"] == "hold_high_risk"
    assert decision["should_disarm"] is True


def test_unresolved_review_threads_hold_and_disarm():
    decision = evaluate_pr(
        base_facts(unresolved_review_threads=2),
        protected_files_text=PROTECTED_TEXT,
    )
    assert decision["action"] == "hold_review"
    assert decision["should_disarm"] is True


def test_changes_requested_holds_and_disarms():
    decision = evaluate_pr(
        base_facts(review_decision="CHANGES_REQUESTED"),
        protected_files_text=PROTECTED_TEXT,
    )
    assert decision["action"] == "hold_review"
    assert decision["should_disarm"] is True


def test_merge_conflict_holds_and_disarms():
    decision = evaluate_pr(
        base_facts(merge_state="DIRTY", mergeable="CONFLICTING"),
        protected_files_text=PROTECTED_TEXT,
    )
    assert decision["action"] == "hold_conflict"
    assert decision["should_disarm"] is True


def test_blocked_with_green_ci_holds_without_looping():
    decision = evaluate_pr(
        base_facts(merge_state="BLOCKED"),
        protected_files_text=PROTECTED_TEXT,
    )
    assert decision["action"] == "hold_blocked"
    assert decision["should_disarm"] is True


@pytest.mark.parametrize(
    "overrides",
    [
        {"draft": True},
        {"is_fork": True},
        {"base": "feature/x"},
        {"head_ref": "release-please--branches--main"},
    ],
    ids=["draft", "fork", "non-main-base", "release-please"],
)
def test_draft_fork_non_main_and_release_please_are_skipped(overrides: dict):
    assert (
        evaluate_pr(base_facts(**overrides), protected_files_text=PROTECTED_TEXT)["action"]
        == "skip"
    )


def test_advisory_e2e_failure_does_not_block_merge(monkeypatch):
    monkeypatch.delenv("AGENTIC_ODI_E2E_BLOCKING", raising=False)
    checks = green_checks() + [check("End-to-end", conclusion="failure")]
    decision = evaluate_pr(base_facts(checks=checks), protected_files_text=PROTECTED_TEXT)
    assert decision["action"] == "merge_now"


# ---------------------------------------------------------------------------
# Serial merge-train planning
# ---------------------------------------------------------------------------


def test_plan_merges_at_most_one_clean_pr_and_skips_updates_when_merging():
    d1 = evaluate_pr(
        base_facts(number=10, merge_state="CLEAN"),
        protected_files_text=PROTECTED_TEXT,
    )
    d2 = evaluate_pr(
        base_facts(number=11, merge_state="CLEAN"),
        protected_files_text=PROTECTED_TEXT,
    )
    d3 = evaluate_pr(
        base_facts(number=12, merge_state="BEHIND"),
        protected_files_text=PROTECTED_TEXT,
    )
    plan = plan_train([d2, d1, d3], main_health=green_main())
    assert [p["number"] for p in plan["merge"]] == [10]
    assert plan["update_branch"] == []


def test_plan_updates_one_behind_pr_preferring_green_then_smallest_then_oldest():
    behind_unconfirmed = evaluate_pr(
        base_facts(
            number=5,
            merge_state="BEHIND",
            checks=[check("CI green", conclusion="cancelled"), check("PR guardrails")],
        ),
        protected_files_text=PROTECTED_TEXT,
    )
    behind_green_large = evaluate_pr(
        base_facts(
            number=6,
            merge_state="BEHIND",
            files=[{"filename": "packages/core/a.py", "status": "modified", "additions": 300}],
        ),
        protected_files_text=PROTECTED_TEXT,
    )
    behind_green_small_newer = evaluate_pr(
        base_facts(
            number=9,
            merge_state="BEHIND",
            files=[{"filename": "packages/core/b.py", "status": "modified", "additions": 20}],
        ),
        protected_files_text=PROTECTED_TEXT,
    )
    behind_green_small_older = evaluate_pr(
        base_facts(
            number=7,
            merge_state="BEHIND",
            files=[{"filename": "packages/core/c.py", "status": "modified", "additions": 20}],
        ),
        protected_files_text=PROTECTED_TEXT,
    )
    plan = plan_train(
        [
            behind_unconfirmed,
            behind_green_large,
            behind_green_small_newer,
            behind_green_small_older,
        ],
        main_health=green_main(),
    )
    assert plan["merge"] == []
    assert [p["number"] for p in plan["update_branch"]] == [7]


def test_plan_waits_when_an_up_to_date_eligible_pr_has_active_ci():
    in_flight = evaluate_pr(
        base_facts(
            number=20,
            merge_state="BLOCKED",
            checks=[check("CI green", status="in_progress", conclusion=None)],
        ),
        protected_files_text=PROTECTED_TEXT,
    )
    behind = evaluate_pr(
        base_facts(number=21, merge_state="BEHIND"),
        protected_files_text=PROTECTED_TEXT,
    )
    plan = plan_train([in_flight, behind], main_health=green_main(), max_in_flight=1)
    assert plan["update_branch"] == []
    assert [p["number"] for p in plan["in_flight"]] == [20]


def test_stalled_missing_check_pr_does_not_starve_the_train():
    stalled = evaluate_pr(
        base_facts(number=30, merge_state="CLEAN", checks=[]),
        protected_files_text=PROTECTED_TEXT,
    )
    behind = evaluate_pr(
        base_facts(number=31, merge_state="BEHIND"),
        protected_files_text=PROTECTED_TEXT,
    )
    plan = plan_train([stalled, behind], main_health=green_main(), max_in_flight=1)
    assert plan["in_flight"] == []
    assert [p["number"] for p in plan["update_branch"]] == [31]


def test_red_main_circuit_breaker_pauses_merges_and_updates_and_disarms():
    red_main = check_main_health([check("CI green", conclusion="failure")])
    assert red_main["healthy"] is False

    clean_armed = evaluate_pr(
        base_facts(number=40, merge_state="CLEAN", auto_merge_armed=True),
        protected_files_text=PROTECTED_TEXT,
    )
    behind = evaluate_pr(
        base_facts(number=41, merge_state="BEHIND"),
        protected_files_text=PROTECTED_TEXT,
    )
    plan = plan_train([clean_armed, behind], main_health=red_main)
    assert plan["merge"] == []
    assert plan["update_branch"] == []
    assert [p["number"] for p in plan["disarm"]] == [40]
    assert plan["paused_reason"]


def test_plan_tracks_high_risk_label_sync():
    high_pr = evaluate_pr(
        base_facts(
            number=50,
            files=[{"filename": "CONSTITUTION.md", "status": "modified", "additions": 1}],
            labels=[],
        ),
        protected_files_text=PROTECTED_TEXT,
    )
    recovered_pr = evaluate_pr(
        base_facts(number=51, labels=[HIGH_RISK_LABEL]),
        protected_files_text=PROTECTED_TEXT,
    )
    plan = plan_train([high_pr, recovered_pr], main_health=green_main())
    assert [p["number"] for p in plan["label_high_risk"]] == [50]
    assert [p["number"] for p in plan["unlabel_high_risk"]] == [51]


# ---------------------------------------------------------------------------
# Rendering & CLI
# ---------------------------------------------------------------------------


def test_render_high_risk_comment():
    high_pr = evaluate_pr(
        base_facts(
            number=60,
            files=[{"filename": ".github/workflows/ci.yml", "status": "modified", "additions": 2}],
        ),
        protected_files_text=PROTECTED_TEXT,
    )
    comment = render_high_risk_comment(high_pr)
    assert comment.startswith("## PR Ship")
    assert "human review" in comment.lower()
    assert ".github/workflows/ci.yml" in comment


def test_render_summary():
    high_pr = evaluate_pr(
        base_facts(
            number=60,
            files=[{"filename": ".github/workflows/ci.yml", "status": "modified", "additions": 2}],
        ),
        protected_files_text=PROTECTED_TEXT,
    )
    plan = plan_train([high_pr], main_health=green_main())
    summary = render_summary(plan)
    assert "## PR Ship" in summary
    assert "#60" in summary


def test_cli_facts_mode(tmp_path: Path, capsys):
    payload = {
        "main_checks": [check("CI green")],
        "main_checks_error": False,
        "pull_requests": [base_facts(number=70, merge_state="CLEAN")],
    }
    facts_file = tmp_path / "queue.json"
    facts_file.write_text(json.dumps(payload), encoding="utf-8")

    rc = main(["--plan", str(facts_file)])
    assert rc == 0
    out = json.loads(capsys.readouterr().out)
    assert [p["number"] for p in out["merge"]] == [70]


# ---------------------------------------------------------------------------
# Review fixes (pagination, renames, comment sync, live safety)
# ---------------------------------------------------------------------------


def test_needs_rest_files_detects_renames_without_next_page():
    files_conn = {
        "pageInfo": {"hasNextPage": False},
        "nodes": [
            {"path": "docs/moved.yml", "changeType": "RENAMED"},
        ],
    }
    assert _needs_rest_files(files_conn) is True


def test_needs_rest_files_false_without_renames_or_next_page():
    files_conn = {
        "pageInfo": {"hasNextPage": False},
        "nodes": [
            {"path": "packages/core/services.py", "changeType": "MODIFIED"},
        ],
    }
    assert _needs_rest_files(files_conn) is False


def test_incomplete_review_threads_hold_and_disarm():
    decision = evaluate_pr(
        base_facts(unresolved_review_threads=0, review_threads_incomplete=True),
        protected_files_text=PROTECTED_TEXT,
    )
    assert decision["action"] == "hold_review"
    assert decision["should_disarm"] is True
    assert any("review threads" in r for r in decision["reasons"])


def test_plan_train_syncs_missing_high_risk_comment_even_when_labeled():
    high_pr = evaluate_pr(
        base_facts(
            number=80,
            files=[{"filename": "CONSTITUTION.md", "status": "modified", "additions": 1}],
            labels=[HIGH_RISK_LABEL],
            recent_comment_bodies=[],
        ),
        protected_files_text=PROTECTED_TEXT,
    )
    plan = plan_train([high_pr], main_health=green_main())
    assert plan["label_high_risk"] == []
    assert [p["number"] for p in plan["comment_high_risk"]] == [80]


def test_plan_train_skips_comment_when_recent_comment_matches():
    facts = base_facts(
        number=81,
        files=[{"filename": "CONSTITUTION.md", "status": "modified", "additions": 1}],
        labels=[HIGH_RISK_LABEL],
    )
    expected_comment = render_high_risk_comment(
        evaluate_pr(facts, protected_files_text=PROTECTED_TEXT)
    )
    high_pr = evaluate_pr(
        base_facts(
            number=81,
            files=[{"filename": "CONSTITUTION.md", "status": "modified", "additions": 1}],
            labels=[HIGH_RISK_LABEL],
            recent_comment_bodies=[expected_comment],
        ),
        protected_files_text=PROTECTED_TEXT,
    )
    plan = plan_train([high_pr], main_health=green_main())
    assert plan["label_high_risk"] == []
    assert plan["comment_high_risk"] == []


def test_fetch_open_prs_paginates_labels_and_fails_closed(monkeypatch):
    def fake_gh_json(args: list[str]):
        if args[:2] == ["api", "graphql"]:
            return {
                "data": {
                    "repository": {
                        "pullRequests": {
                            "pageInfo": {"hasNextPage": False, "endCursor": None},
                            "nodes": [
                                {
                                    "number": 90,
                                    "title": "test",
                                    "state": "OPEN",
                                    "isDraft": False,
                                    "isCrossRepository": False,
                                    "baseRefName": "main",
                                    "headRefName": "feat/x",
                                    "headRefOid": "deadbeef",
                                    "mergeable": "MERGEABLE",
                                    "mergeStateStatus": "CLEAN",
                                    "reviewDecision": "",
                                    "autoMergeRequest": None,
                                    "labels": {
                                        "pageInfo": {"hasNextPage": True},
                                        "nodes": [{"name": "area/core"}],
                                    },
                                    "reviewThreads": {
                                        "pageInfo": {"hasNextPage": False, "endCursor": None},
                                        "nodes": [],
                                    },
                                    "comments": {"nodes": []},
                                    "files": {
                                        "pageInfo": {"hasNextPage": False},
                                        "nodes": [],
                                    },
                                }
                            ],
                        }
                    }
                }
            }
        raise pr_ship.subprocess.CalledProcessError(1, ["gh", *args])

    monkeypatch.setattr(pr_ship, "_gh_json", fake_gh_json)
    prs = _fetch_open_prs("alehar9320/agentic-odi")
    assert len(prs) == 1
    assert "do-not-merge" in prs[0]["labels"]


def test_fetch_open_prs_marks_review_threads_incomplete_on_error(monkeypatch):
    def fake_gh_json(args: list[str]):
        if args[:2] == ["api", "graphql"] and "pullRequests(" in str(args):
            return {
                "data": {
                    "repository": {
                        "pullRequests": {
                            "pageInfo": {"hasNextPage": False, "endCursor": None},
                            "nodes": [
                                {
                                    "number": 91,
                                    "title": "test",
                                    "state": "OPEN",
                                    "isDraft": False,
                                    "isCrossRepository": False,
                                    "baseRefName": "main",
                                    "headRefName": "feat/y",
                                    "headRefOid": "deadbeef",
                                    "mergeable": "MERGEABLE",
                                    "mergeStateStatus": "CLEAN",
                                    "reviewDecision": "",
                                    "autoMergeRequest": None,
                                    "labels": {
                                        "pageInfo": {"hasNextPage": False},
                                        "nodes": [],
                                    },
                                    "reviewThreads": {
                                        "pageInfo": {"hasNextPage": True, "endCursor": "CUR1"},
                                        "nodes": [{"isResolved": True, "isOutdated": False}],
                                    },
                                    "comments": {"nodes": []},
                                    "files": {
                                        "pageInfo": {"hasNextPage": False},
                                        "nodes": [],
                                    },
                                }
                            ],
                        }
                    }
                }
            }
        raise pr_ship.subprocess.CalledProcessError(1, ["gh", *args])

    monkeypatch.setattr(pr_ship, "_gh_json", fake_gh_json)
    prs = _fetch_open_prs("alehar9320/agentic-odi")
    assert len(prs) == 1
    assert prs[0]["review_threads_incomplete"] is True


def _completed(returncode: int, stdout: str = "", stderr: str = "") -> SimpleNamespace:
    return SimpleNamespace(returncode=returncode, stdout=stdout, stderr=stderr, args=["gh"])


def test_gh_json_retries_a_transient_graphql_timeout(monkeypatch):
    """GitHub aborting a heavy query clears on the next attempt, so the read is retried."""
    calls: list[int] = []
    responses = [
        _completed(
            1,
            stderr="gh: Something went wrong while executing your query. "
            "Please include `ABCD:1234` when reporting this issue.",
        ),
        _completed(0, stdout=json.dumps({"data": {"ok": True}})),
    ]

    def fake_run(cmd, **kwargs):
        calls.append(1)
        return responses[len(calls) - 1]

    monkeypatch.setattr(pr_ship.subprocess, "run", fake_run)
    monkeypatch.setattr(pr_ship.time, "sleep", lambda seconds: None)

    assert pr_ship._gh_json(["api", "graphql", "-f", "query=..."]) == {"data": {"ok": True}}
    assert len(calls) == 2


def test_gh_json_gives_up_after_the_attempt_budget(monkeypatch):
    calls: list[int] = []

    def fake_run(cmd, **kwargs):
        calls.append(1)
        return _completed(1, stderr="gh: Something went wrong while executing your query.")

    monkeypatch.setattr(pr_ship.subprocess, "run", fake_run)
    monkeypatch.setattr(pr_ship.time, "sleep", lambda seconds: None)

    with pytest.raises(pr_ship.GhCallError):
        pr_ship._gh_json(["api", "graphql", "-f", "query=..."])
    assert len(calls) == pr_ship._GH_READ_ATTEMPTS


def test_gh_json_does_not_retry_a_permanent_error_and_names_the_cause(monkeypatch):
    """A bad cursor is not a transient failure: one attempt, and stderr is in the message."""
    calls: list[int] = []

    def fake_run(cmd, **kwargs):
        calls.append(1)
        return _completed(1, stderr="gh: Could not resolve to a node with the global id of 'CUR1'.")

    monkeypatch.setattr(pr_ship.subprocess, "run", fake_run)
    monkeypatch.setattr(pr_ship.time, "sleep", lambda seconds: None)

    with pytest.raises(pr_ship.GhCallError) as excinfo:
        pr_ship._gh_json(["api", "graphql", "-f", "query=..."])
    assert len(calls) == 1
    assert "Could not resolve to a node" in str(excinfo.value)


def test_gh_run_never_retries_a_mutation(monkeypatch):
    """Merging or labeling twice is worse than failing, so mutations stay single-shot."""
    calls: list[int] = []

    def fake_run(cmd, **kwargs):
        calls.append(1)
        raise pr_ship.subprocess.CalledProcessError(1, ["gh", *cmd[1:]])

    monkeypatch.setattr(pr_ship.subprocess, "run", fake_run)
    monkeypatch.setattr(pr_ship.time, "sleep", lambda seconds: None)

    with pytest.raises(pr_ship.subprocess.CalledProcessError):
        pr_ship._gh_run(["pr", "merge", "1", "--repo", "o/r"])
    assert len(calls) == 1


def test_the_open_prs_query_page_stays_below_the_graphql_budget():
    """A page of 50 PRs with 100 files each is what timed out; 25 halves the node count."""
    pr_page = pr_ship._OPEN_PRS_QUERY.split("pullRequests(", 1)[1].split(")", 1)[0]
    assert "first: 25" in pr_page


def test_run_live_refreshes_main_health_and_aborts_merge_when_red(monkeypatch):
    main_calls = 0
    gh_cmds: list[list[str]] = []

    def fake_fetch_check_runs(repo: str, ref: str, *, check_name: str | None = None):
        nonlocal main_calls
        if ref == "main":
            main_calls += 1
            if main_calls == 1:
                return [check("CI green", conclusion="success")], False
            return [check("CI green", conclusion="failure")], False
        return green_checks(), False

    def fake_fetch_open_prs(repo: str, *, pr_number: int | None = None):
        return [base_facts(number=101, merge_state="CLEAN", auto_merge_armed=True)]

    def fake_gh_run(args: list[str]):
        gh_cmds.append(args)
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    monkeypatch.setattr(pr_ship, "_load_protected_files", lambda: PROTECTED_TEXT)
    monkeypatch.setattr(pr_ship, "_fetch_check_runs", fake_fetch_check_runs)
    monkeypatch.setattr(pr_ship, "_fetch_open_prs", fake_fetch_open_prs)
    monkeypatch.setattr(pr_ship, "_gh_run", fake_gh_run)

    plan = run_live("alehar9320/agentic-odi", apply=True)
    assert main_calls == 2
    assert plan["merge"] == []
    assert plan["update_branch"] == []
    assert [p["number"] for p in plan["disarm"]] == [101]
    assert not any(cmd[:2] == ["pr", "merge"] and "--squash" in cmd for cmd in gh_cmds)
    assert any(cmd[:3] == ["pr", "merge", "--disable-auto"] for cmd in gh_cmds)


def test_run_live_merge_omits_delete_branch(monkeypatch):
    gh_cmds: list[list[str]] = []

    def fake_fetch_check_runs(repo: str, ref: str, *, check_name: str | None = None):
        if ref == "main":
            return [check("CI green", conclusion="success")], False
        return green_checks(), False

    def fake_fetch_open_prs(repo: str, *, pr_number: int | None = None):
        return [base_facts(number=102, merge_state="CLEAN")]

    def fake_gh_run(args: list[str]):
        gh_cmds.append(args)
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    monkeypatch.setattr(pr_ship, "_load_protected_files", lambda: PROTECTED_TEXT)
    monkeypatch.setattr(pr_ship, "_fetch_check_runs", fake_fetch_check_runs)
    monkeypatch.setattr(pr_ship, "_fetch_open_prs", fake_fetch_open_prs)
    monkeypatch.setattr(pr_ship, "_gh_run", fake_gh_run)

    plan = run_live("alehar9320/agentic-odi", apply=True)
    assert [p["number"] for p in plan["merge"]] == [102]
    merge_cmds = [cmd for cmd in gh_cmds if cmd[:2] == ["pr", "merge"] and "--squash" in cmd]
    assert len(merge_cmds) == 1
    assert "--delete-branch" not in merge_cmds[0]
    assert "--match-head-commit" in merge_cmds[0]


def test_open_prs_query_excludes_comments_connection():
    assert "comments(" not in pr_ship._OPEN_PRS_QUERY


def test_run_live_syncs_high_risk_comments_concurrently(monkeypatch):
    upserted: list[int] = []

    def fake_fetch_check_runs(repo: str, ref: str, *, check_name: str | None = None):
        return [check("CI green", conclusion="success")], False

    def fake_fetch_open_prs(repo: str, *, pr_number: int | None = None):
        return [
            base_facts(
                number=103,
                files=[{"filename": "CONSTITUTION.md", "status": "modified", "additions": 1}],
                labels=[HIGH_RISK_LABEL],
            ),
            base_facts(
                number=104,
                files=[{"filename": "VISION.md", "status": "modified", "additions": 1}],
                labels=[],
            ),
        ]

    def fake_gh_run(args: list[str]):
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    def fake_upsert(repo: str, number: int, body: str):
        upserted.append(number)

    monkeypatch.setattr(pr_ship, "_load_protected_files", lambda: PROTECTED_TEXT)
    monkeypatch.setattr(pr_ship, "_fetch_check_runs", fake_fetch_check_runs)
    monkeypatch.setattr(pr_ship, "_fetch_open_prs", fake_fetch_open_prs)
    monkeypatch.setattr(pr_ship, "_gh_run", fake_gh_run)
    monkeypatch.setattr(pr_ship, "_upsert_ship_comment", fake_upsert)

    plan = run_live("alehar9320/agentic-odi", apply=True)
    assert sorted(upserted) == [103, 104]
    commented = [e["number"] for e in plan["executed"] if e["action"] == "commented_high_risk"]
    assert sorted(commented) == [103, 104]
