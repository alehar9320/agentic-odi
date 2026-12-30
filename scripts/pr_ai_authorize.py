"""Compute whether a pull request carries the ``ai-merge-authorized`` label.

The label marks a pull request as authorized for AI-agent auto-merge. It is
purely AND-gated: every condition below must hold, and any failure removes the
label.

Gates
-----
1. Trust label        — the PR carries ``ai-merge-safe``.
2. CI green           -- the head commit's check suite is complete and green.
3. No merge conflicts — the PR carries ``ready-for-merge``.
4. Hygiene            — open pull request, targets ``main``, not a draft.

Gate 2 is judged from the check runs GitHub Actions reports on the head commit.
It is deliberately *not* the legacy combined commit status: that endpoint only
carries the statuses third-party apps post (in this repository, Chromatic), so
it reads ``success`` while every Actions job is still queued. Reading it as "CI
green" armed auto-merge on #1100 about a minute after a push, before CI had run
(ADR 0009).

Every function here is pure: give it facts about a pull request, get the label
back (or an empty set). The workflow gathers the facts with ``gh``; this module
never touches the network, so its behaviour can be pinned by tests.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess  # nosec B404 - fixed argv, no shell (see B603 notes)
import sys
from dataclasses import dataclass

from pr_ai_merge import compute_ai_merge_label

LABEL = "ai-merge-authorized"

# The branch every merge candidate must target.
MERGE_BASE = "main"

# Labels a human applies to stop the autopilot touching a pull request.
OVERRIDE_LABELS: frozenset[str] = frozenset({"do-not-merge", "needs human review"})

# Labels the PR must carry to be authorized for AI merge.
REQUIRED_LABELS = frozenset({"ai-merge-safe", "ready-for-merge"})

# The only label this system may add or remove. It deliberately excludes the
# risk tiers and the merge-state labels: those are produced by the pr-ai-merge
# and label-merge-conflicts workflows, and removing them here would fight those
# jobs.
MANAGED_LABELS: frozenset[str] = frozenset({LABEL})

# The checks the ``main-requires-ci-green`` ruleset requires by name. A head
# commit is green only when both are present and successful; absent is pending,
# never green.
REQUIRED_CHECKS: tuple[str, ...] = ("CI green", "PR guardrails")

# Checks allowed to be red without blocking a merge. The browser suite is
# advisory until ``AGENTIC_ODI_E2E_BLOCKING`` turns it into a gate -- the same
# repository variable ``.github/workflows/ci.yml`` reads. One switch means the
# merge path and the aggregate cannot disagree about the policy.
ADVISORY_CHECKS: frozenset[str] = frozenset({"End-to-end"})

# Conclusions that mean a check ran and failed. ``cancelled``, ``skipped``,
# ``neutral`` and ``stale`` are not failures: a cancelled run was superseded,
# and a cancelled CI run cannot produce a green ``CI green`` aggregate anyway.
BLOCKING_CONCLUSIONS: frozenset[str] = frozenset(
    {"failure", "timed_out", "action_required", "startup_failure"}
)
NON_BLOCKING_CONCLUSIONS: frozenset[str] = frozenset(
    {"success", "neutral", "skipped", "stale", "cancelled"}
)

# Check runs from other GitHub Apps (CodeRabbit, Cloudflare, Chromatic) are
# reported by the summary but do not gate: they are not required checks, and a
# vendor outage must not stop merges.
ACTIONS_APP = "github-actions"

# The check runs the merge-control workflows own. A workflow cannot judge a head
# commit while its own job is still running: the check-runs API returns that job
# on the same SHA with `status: in_progress`, so counting it would call every
# candidate pending and would never authorize or arm a merge. These runs are the
# machinery, not evidence about the change. The names are the `jobs.<id>.name`
# values of pr-ai-authorize.yml (``Label pull request``) and
# pr-ai-merge-act.yml (``Auto-merge authorized PR``); a test reads those files
# so a rename cannot quietly bring the deadlock back.
CONTROL_CHECKS: frozenset[str] = frozenset(
    {"Auto-merge authorized PR", "Decide and arm", "Label pull request"}
)


def advisory_checks() -> frozenset[str]:
    """The advisory set, honouring the repository's e2e policy switch."""
    if os.environ.get("AGENTIC_ODI_E2E_BLOCKING", "").strip().lower() == "true":
        return frozenset()
    return ADVISORY_CHECKS


def _is_actions_check(run: dict) -> bool:
    """True when the run came from GitHub Actions (or names no app at all)."""
    app = run.get("app")
    if isinstance(app, dict) and app.get("slug"):
        return str(app["slug"]) == ACTIONS_APP
    return True


def _run_state(run: dict) -> str:
    """Classify one check run as ``blocking``, ``pending`` or ``ok``.

    An unrecognised conclusion is treated as pending, so a new GitHub verdict
    cannot silently pass the gate.
    """
    if str(run.get("status") or "").strip().lower() != "completed":
        return "pending"
    conclusion = str(run.get("conclusion") or "").strip().lower()
    if conclusion in BLOCKING_CONCLUSIONS:
        return "blocking"
    if conclusion in NON_BLOCKING_CONCLUSIONS:
        return "ok"
    return "pending"


def compute_ci_state(facts: dict) -> dict:
    """Judge the head commit from its check runs, fail-closed.

    Returns ``state`` (``green``, ``pending`` or ``red``) plus the names behind
    the verdict: ``blocking`` (ran and failed), ``pending`` (not finished),
    ``missing`` (required check never reported), ``advisory`` (failed but
    allowed) and ``control`` (the merge workflows' own in-progress runs, which
    never affect the verdict). Only ``green`` may authorize a merge.
    """
    checks = [run for run in facts.get("checks") or [] if isinstance(run, dict)]
    required = tuple(facts.get("required") or REQUIRED_CHECKS)
    advisory = advisory_checks()

    runs_by_name: dict[str, list[dict]] = {}
    control: list[str] = []
    for run in checks:
        if not _is_actions_check(run):
            continue
        name = str(run.get("name") or "")
        if not name:
            continue
        if name in CONTROL_CHECKS:
            control.append(name)
            continue
        runs_by_name.setdefault(name, []).append(run)

    blocking: list[str] = []
    pending: list[str] = []
    missing: list[str] = []
    unconfirmed: list[str] = []
    advisory_failed: list[str] = []

    # The required aggregates first: absent is pending, not green, and a
    # required check that never reported `success` is not green either -- a
    # cancelled `CI green` is not a passing CI.
    for name in required:
        runs = runs_by_name.get(name) or []
        if not runs:
            missing.append(name)
        elif any(_run_state(run) == "blocking" for run in runs):
            blocking.append(name)
        elif any(_run_state(run) == "pending" for run in runs):
            pending.append(name)
        elif not any(str(run.get("conclusion") or "").strip().lower() == "success" for run in runs):
            unconfirmed.append(name)

    # Everything else that Actions reports on the head commit.
    for name, runs in runs_by_name.items():
        if name in required:
            continue
        if any(_run_state(run) == "blocking" for run in runs):
            if name in advisory:
                advisory_failed.append(name)
            else:
                blocking.append(name)
        elif any(_run_state(run) == "pending" for run in runs):
            pending.append(name)

    has_main_checks = "main_checks" in facts
    main_checks = [run for run in facts.get("main_checks") or [] if isinstance(run, dict)]
    main_checks_error = bool(facts.get("main_checks_error"))
    main_ci_green = [
        run
        for run in main_checks
        if _is_actions_check(run) and str(run.get("name") or "") == "CI green"
    ]
    completed_main = [
        run for run in main_ci_green if str(run.get("status") or "").strip().lower() == "completed"
    ]
    completed_main.sort(
        key=lambda r: (
            str(r.get("completed_at") or r.get("started_at") or ""),
            int(r.get("id") or 0),
        ),
        reverse=True,
    )
    latest_main = completed_main[0] if completed_main else None
    main_red = latest_main is not None and _run_state(latest_main) == "blocking"
    main_unconfirmed = has_main_checks and (
        latest_main is None
        or (str(latest_main.get("conclusion") or "").strip().lower() != "success" and not main_red)
    )
    unresolved_threads = int(facts.get("unresolved_review_threads") or 0)

    if blocking:
        state = "red"
        reason = "failing checks: " + ", ".join(sorted(set(blocking)))
    elif main_red:
        state = "red"
        reason = "base branch main is currently red; pausing auto-merge until main is green"
    elif main_checks_error or main_unconfirmed:
        state = "pending"
        reason = "could not verify base branch main CI status; pausing auto-merge until verified"
    elif unresolved_threads > 0:
        state = "pending"
        reason = f"{unresolved_threads} unresolved review thread(s) remain"
    elif missing:
        state = "pending"
        reason = "required checks not reported yet: " + ", ".join(sorted(set(missing)))
    elif unconfirmed:
        state = "pending"
        reason = "required checks never reported success: " + ", ".join(sorted(set(unconfirmed)))
    elif pending:
        state = "pending"
        reason = "checks still running: " + ", ".join(sorted(set(pending)))
    else:
        state = "green"
        reason = "every required check and every non-advisory check run is green"

    return {
        "state": state,
        "reason": reason,
        "blocking": sorted(set(blocking)),
        "pending": sorted(set(pending)),
        "missing": sorted(set(missing)),
        "unconfirmed": sorted(set(unconfirmed)),
        "advisory": sorted(set(advisory_failed)),
        "control": sorted(set(control)),
    }


def compute_ai_merge_authorized(facts: dict) -> set[str]:
    """Return ``{ai-merge-authorized}`` iff every gate passes, else ``set()``."""
    labels = set(facts.get("labels") or [])

    # Gate 1: trust label.
    if "ai-merge-safe" not in labels:
        return set()
    # Gate 2: CI green — the head commit's check suite, never the legacy
    # combined commit status (see compute_ci_state).
    if compute_ci_state(facts)["state"] != "green":
        return set()
    # Gate 3: no merge conflicts.
    if "ready-for-merge" not in labels:
        return set()
    # Gate 4: hygiene — open, targets main, not a draft.
    if str(facts.get("state") or "").lower() != "open":
        return set()
    if facts.get("draft") is True:
        return set()
    base = facts.get("base")
    if isinstance(base, dict):
        base = base.get("ref")
    if base is None or base != "main":
        return set()

    return {LABEL}


def _normalise_mergeable(value) -> bool | None:
    """``gh pr view --json mergeable`` as ``True``/``False``/``None``.

    GitHub reports ``MERGEABLE``, ``CONFLICTING`` or ``UNKNOWN``; anything else
    (including a missing key) is unknown, so the caller fails closed.
    """
    if isinstance(value, bool):
        return value
    text = str(value or "").strip().upper()
    if text == "MERGEABLE":
        return True
    if text == "CONFLICTING":
        return False
    return None


@dataclass(frozen=True)
class MergeReadiness:
    """Whether branch protection would accept a pull request, and why.

    ``reasons`` block arming. ``notes`` are advisory facts recorded for the
    summary and never gate: a red ``End-to-end`` is a note, not a reason.
    """

    ready: bool
    state: str
    reasons: tuple[str, ...]
    notes: tuple[str, ...]
    checks: dict

    def as_dict(self) -> dict:
        return {
            "ready": self.ready,
            "state": self.state,
            "reasons": list(self.reasons),
            "notes": list(self.notes),
            "checks": self.checks,
        }


def compute_merge_readiness(facts: dict) -> MergeReadiness:
    """Decide readiness from facts alone, failing closed on anything unknown.

    Readiness is computed, never an input: no label event, no human action and
    no ``ready-for-merge`` label is required. A pull request that branch
    protection would accept is ready, and an advisory red check cannot make it
    unready -- that was the bug that left ``ready-for-merge`` unreachable,
    because GitHub reports ``UNSTABLE`` while ``End-to-end`` is red.
    """
    reasons: list[str] = []
    notes: list[str] = []
    checks = compute_ci_state(facts)

    labels = set(facts.get("labels") or [])
    overrides = sorted(labels & OVERRIDE_LABELS)
    if overrides:
        reasons.append("human override label present: " + ", ".join(overrides))

    state = str(facts.get("state") or "").strip().lower()
    if state != "open":
        reasons.append(f"pull request is not open (state: {state or 'unknown'})")

    if facts.get("draft") is True:
        reasons.append("pull request is a draft")

    base = facts.get("base")
    if isinstance(base, dict):
        base = base.get("ref")
    if base is None:
        base = facts.get("base_ref")
    if base != MERGE_BASE:
        reasons.append(f"pull request targets {base or 'an unknown branch'}, not {MERGE_BASE}")

    mergeable = _normalise_mergeable(facts.get("mergeable"))
    if mergeable is None:
        reasons.append("mergeability is unknown; GitHub has not finished computing it")
    elif mergeable is False:
        reasons.append("pull request has merge conflicts")

    checks_error = facts.get("checks_error")
    if checks_error:
        reasons.append(f"check-runs lookup failed: {checks_error}")
    elif checks["state"] != "green":
        reasons.append("checks are " + checks["state"] + ": " + checks["reason"])

    if checks["advisory"]:
        notes.append("advisory checks failed (not blocking): " + ", ".join(checks["advisory"]))

    ready = not reasons
    if ready:
        verdict = "ready"
    elif checks["state"] == "pending":
        verdict = "pending"
    else:
        verdict = "blocked"
    return MergeReadiness(
        ready=ready,
        state=verdict,
        reasons=tuple(reasons),
        notes=tuple(notes),
        checks=checks,
    )


def plan_actions(
    readiness: MergeReadiness,
    labels,
    armed: bool,
    *,
    trust_safe: bool = False,
) -> dict:
    """The label and arming changes a ready/blocked decision implies.

    Pure, so the autopilot's write step can be pinned without a network. A
    human override is never fought: when one is present nothing is added and
    nothing is removed. Trust labels (``ai-merge-safe``, ``ai-merge-authorized``)
    and auto-merge arming require both ``readiness.ready`` and ``trust_safe``.
    """
    labels = set(labels or [])
    overridden = bool(labels & OVERRIDE_LABELS)

    if overridden:
        return {"add": [], "remove": [], "arm": False, "disarm": armed}

    if readiness.ready and trust_safe:
        wanted = {"ready-for-merge", "ai-merge-safe", "ai-merge-authorized"}
        return {
            "add": sorted(wanted - labels),
            "remove": sorted({"merge-conflict"} & labels),
            "arm": not armed,
            "disarm": False,
        }

    if readiness.ready:
        return {
            "add": sorted({"ready-for-merge"} - labels),
            "remove": sorted({"merge-conflict", "ai-merge-safe", "ai-merge-authorized"} & labels),
            "arm": False,
            "disarm": armed,
        }

    return {
        "add": sorted({"merge-conflict"} - labels)
        if any("conflict" in reason for reason in readiness.reasons)
        else [],
        "remove": sorted({"ready-for-merge", "ai-merge-safe", "ai-merge-authorized"} & labels),
        "arm": False,
        "disarm": armed,
    }


def _gh(args: list[str]) -> str:
    """Run one read-only ``gh`` command and return stdout."""
    completed = subprocess.run(  # nosec B603, B607 - fixed argv, no shell
        ["gh", *args], capture_output=True, text=True, check=False
    )
    if completed.returncode != 0:
        raise RuntimeError(completed.stderr.strip() or f"gh {' '.join(args)} failed")
    return completed.stdout


def _flatten_check_runs(payload) -> list[dict]:
    """Combine paginated ``check-runs`` pages and reject incomplete responses."""
    pages = payload if isinstance(payload, list) else [payload]
    runs: list[dict] = []
    expected_total: int | None = None
    for page in pages:
        if not isinstance(page, dict):
            raise ValueError("unexpected check-runs page shape")
        page_runs = page.get("check_runs")
        if not isinstance(page_runs, list) or any(not isinstance(r, dict) for r in page_runs):
            raise ValueError("check-runs page missing check_runs list")
        runs.extend(page_runs)
        total = page.get("total_count")
        if isinstance(total, int) and not isinstance(total, bool):
            expected_total = max(expected_total or 0, total)
    if expected_total is not None and len(runs) < expected_total:
        raise ValueError(f"incomplete check-runs pagination: got {len(runs)} of {expected_total}")
    return runs


def _valid_oid(value: object) -> str:
    """Return a safe commit OID/ref token or empty string if missing/unsafe."""
    oid = str(value or "").strip()
    if not oid or any(ch in oid for ch in ("/", "..", "?", "#")) or any(ch.isspace() for ch in oid):
        return ""
    return oid


def _flatten_compare(
    payload,
    *,
    head: str,
    base_oid: str,
) -> tuple[list[dict], list[dict]]:
    """Combine paginated ``compare`` pages and verify they belong to ``head``."""
    pages = payload if isinstance(payload, list) else [payload]
    if not pages:
        raise ValueError("empty compare response")

    commits: list[dict] = []
    files: list[dict] = []
    expected_total_commits: int | None = None

    for index, page in enumerate(pages):
        if not isinstance(page, dict):
            raise ValueError("unexpected compare page shape")
        if index == 0:
            base_commit = page.get("base_commit")
            if isinstance(base_commit, dict) and base_commit.get("sha"):
                if str(base_commit["sha"]) != base_oid:
                    raise ValueError(
                        f"compare base commit {base_commit['sha']!r} does not match {base_oid!r}"
                    )

        page_commits = page.get("commits")
        if not isinstance(page_commits, list) or any(
            not isinstance(item, dict) for item in page_commits
        ):
            raise ValueError("compare page missing commits list")
        commits.extend(page_commits)

        if "files" in page or index == 0:
            page_files = page.get("files")
            if not isinstance(page_files, list) or any(
                not isinstance(item, dict) for item in page_files
            ):
                raise ValueError("compare page missing files list")
            files.extend(page_files)

        total_commits = page.get("total_commits")
        if isinstance(total_commits, int) and not isinstance(total_commits, bool):
            expected_total_commits = max(expected_total_commits or 0, total_commits)

    if expected_total_commits is not None and len(commits) < expected_total_commits:
        raise ValueError(
            f"incomplete compare commits pagination: got {len(commits)} of {expected_total_commits}"
        )
    if len(files) >= 300:
        raise ValueError(f"compare files reached truncation limit ({len(files)})")
    if not commits and files:
        raise ValueError("compare returned changed files with no commits")
    if commits:
        tip_sha = str(commits[-1].get("sha") or "")
        if tip_sha != head:
            raise ValueError(
                f"compare tip commit {tip_sha!r} does not match recorded head {head!r}"
            )

    return commits, files


def compute_ai_merge_trust(facts: dict, readiness: MergeReadiness) -> bool:
    """Apply the ``pr_ai_merge.py`` trust gates before granting trust or arming.

    Fails closed when readiness is false, when ``files``/``commits`` could not
    be enumerated, or when the trust inputs are not bound to the recorded
    ``head`` commit. Injects ``ready-for-merge`` into the evaluated label view
    so readiness stays computed rather than circularly required as an input label.
    """
    if not readiness.ready:
        return False
    if facts.get("files_error") or facts.get("commits_error"):
        return False
    head = str(facts.get("head") or "")
    if not head or facts.get("trust_head") != head:
        return False
    commits = facts.get("commits")
    if isinstance(commits, list) and commits:
        tip = commits[-1]
        if not isinstance(tip, dict) or str(tip.get("sha") or "") != head:
            return False
    eval_labels = sorted(set(facts.get("labels") or []) | {"ready-for-merge"})
    eval_facts = {**facts, "labels": eval_labels}
    return bool(compute_ai_merge_label(eval_facts))


def gather_facts(number: int, repo: str, run=_gh) -> dict:
    """Assemble the fact sheet ``compute_merge_readiness`` reads.

    Only read commands are issued. ``run`` is injectable so a test can prove
    ``--decide`` never calls a mutating ``gh`` subcommand.
    """
    meta = json.loads(
        run(
            [
                "pr",
                "view",
                str(number),
                "--repo",
                repo,
                "--json",
                "author,body,headRefName,baseRefName,baseRefOid,isDraft,state,labels,mergeable,headRefOid",
            ]
        )
    )
    head = _valid_oid(meta.get("headRefOid"))
    base_oid = _valid_oid(meta.get("baseRefOid"))

    check_runs: list = []
    checks_error: str | None = None
    if not head:
        checks_error = "missing head commit SHA"
    else:
        try:
            payload = json.loads(
                run(
                    [
                        "api",
                        f"repos/{repo}/commits/{head}/check-runs?per_page=100&filter=latest",
                        "--paginate",
                        "--slurp",
                    ]
                )
            )
            check_runs = _flatten_check_runs(payload)
        except (RuntimeError, json.JSONDecodeError, ValueError, TypeError) as error:
            check_runs = []
            checks_error = str(error)

    commits: list[dict] = []
    files: list[dict] = []
    commits_error: str | None = None
    files_error: str | None = None
    trust_head: str | None = None
    if not head or not base_oid:
        missing_oid = "missing head commit SHA" if not head else "missing base commit SHA"
        commits_error = missing_oid
        files_error = missing_oid
    else:
        try:
            compare_payload = json.loads(
                run(
                    [
                        "api",
                        f"repos/{repo}/compare/{base_oid}...{head}?per_page=100",
                        "--paginate",
                        "--slurp",
                    ]
                )
            )
            commits, files = _flatten_compare(compare_payload, head=head, base_oid=base_oid)
            trust_head = head
        except (RuntimeError, json.JSONDecodeError, ValueError, TypeError) as error:
            commits = []
            files = []
            commits_error = str(error)
            files_error = str(error)
            trust_head = None

    return {
        "author": meta.get("author"),
        "branch": meta.get("headRefName"),
        "body": meta.get("body"),
        "commits": commits,
        "commits_error": commits_error,
        "files": files,
        "files_error": files_error,
        "labels": [
            entry.get("name") for entry in meta.get("labels") or [] if isinstance(entry, dict)
        ],
        "state": meta.get("state"),
        "draft": meta.get("isDraft"),
        "base": meta.get("baseRefName"),
        "base_oid": base_oid,
        "mergeable": meta.get("mergeable"),
        "head": head,
        "trust_head": trust_head,
        "checks": check_runs,
        "checks_error": checks_error,
    }


def decide(number: int, repo: str, run=_gh, armed: bool = False) -> dict:
    """Compute the decision and the actions it implies, writing nothing."""
    facts = gather_facts(number, repo, run=run)
    readiness = compute_merge_readiness(facts)
    trust_safe = compute_ai_merge_trust(facts, readiness)
    labels = facts.get("labels") or []
    actions = plan_actions(readiness, labels, armed, trust_safe=trust_safe)
    return {
        "number": number,
        "head": facts.get("head"),
        "labels": labels,
        "trust_safe": trust_safe,
        "actions": actions,
        **readiness.as_dict(),
    }


def main(argv: list[str] | None = None) -> int:
    """Print the label for the workflow, or ``--managed`` to list owned labels."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--managed",
        action="store_true",
        help="print every label this system may add or remove, then exit",
    )
    parser.add_argument(
        "--facts",
        metavar="PATH",
        help=(
            "read a JSON object of pull request facts and print the computed "
            "label (or nothing when no gate fails)"
        ),
    )
    parser.add_argument(
        "--ci-state",
        action="store_true",
        help=(
            "print the check-suite verdict as JSON instead of the label; the "
            "merge-act workflow reads its state field before arming auto-merge"
        ),
    )
    parser.add_argument(
        "--decide",
        metavar="NUMBER",
        type=int,
        help=(
            "print the merge-readiness decision for one pull request and write "
            "nothing; the autopilot runs this before any mutating call"
        ),
    )
    parser.add_argument(
        "--repo",
        default=os.environ.get("GITHUB_REPOSITORY", ""),
        help="owner/name; defaults to GITHUB_REPOSITORY",
    )
    parser.add_argument(
        "--armed",
        action="store_true",
        help="with --decide: report the pull request as already armed for auto-merge",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="with --decide: print the decision as JSON instead of a table",
    )
    args = parser.parse_args(argv)

    if args.managed:
        print(LABEL)
        return 0

    if args.decide is not None:
        if not args.repo:
            print("--decide needs --repo or GITHUB_REPOSITORY", file=sys.stderr)
            return 2
        try:
            decision = decide(args.decide, args.repo, armed=args.armed)
        except (RuntimeError, json.JSONDecodeError) as error:
            print(f"could not gather pull request facts: {error}", file=sys.stderr)
            return 1
        if args.json:
            print(json.dumps(decision, indent=2, sort_keys=True))
            return 0
        print(
            f"PR #{decision['number']} ({decision['head'] or 'unknown head'}): {decision['state']}"
        )
        for reason in decision["reasons"]:
            print(f"  blocked: {reason}")
        for note in decision["notes"]:
            print(f"  note: {note}")
        if decision["ready"]:
            print("  ready: branch protection would accept this pull request")
        return 0

    if args.facts:
        try:
            with open(args.facts, encoding="utf-8") as handle:
                facts = json.load(handle)
        except (json.JSONDecodeError, OSError) as error:
            print(f"could not read pull request facts: {error}", file=sys.stderr)
            return 1
    else:
        try:
            facts = json.load(sys.stdin)
        except json.JSONDecodeError as error:
            print(f"could not read pull request facts: {error}", file=sys.stderr)
            return 1

    if args.ci_state:
        print(json.dumps(compute_ci_state(facts), indent=2, sort_keys=True))
        return 0

    result = compute_ai_merge_authorized(facts)
    for label in sorted(result):
        print(label)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
