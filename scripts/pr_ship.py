"""Straightforward Claude-Ship-style PR auto-merge engine and serial merge train.

Ensures every non-high-risk pull request targeting ``main`` automatically
advances onto ``main`` and squash-merges once CI is green, without human
involvement, while holding high-risk pull requests clearly for human review.

Design
------
* **Diff-first risk classification** — computes high-risk signals directly from
  the PR's changed files, size, protected-file deletions, and explicit human
  override / high-risk labels. Never breaks if another bot strips advisory
  labels like ``safe to merge``.
* **One authoritative CI gate** — reuses ``pr_ai_authorize.compute_ci_state``
  (ADR 0009) for both the PR's head commit and the ``main`` circuit breaker.
* **Serial merge train** — ``main-requires-ci-green`` enforces up-to-date
  branches (``strict_required_status_checks_policy: true``). Merging a PR makes
  other open PRs ``BEHIND``. Rather than leaving them stuck or updating dozens
  in parallel, ``plan_train()`` merges at most ``max_merges`` (default 1)
  ``CLEAN`` green PR per run, or—when nothing is merging and no up-to-date
  eligible PR has CI actively running—updates at most ``max_updates`` (default
  1) ``BEHIND`` mergeable PR via GitHub's ``update-branch`` API.
* **Pure core + thin live runner** — all classification, gating, and scheduling
  functions are pure and deterministic (tested offline); ``--live`` talks to
  GitHub through ``gh`` and defaults to ``--dry-run`` unless ``--apply`` is
  passed.
"""

from __future__ import annotations

import argparse
import json
import logging
import subprocess  # nosec B404 - fixed argv, no shell (see B603 notes)
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from pr_ai_authorize import compute_ci_state
from pr_ai_merge import (
    _deleted_protected_file,
    _load_protected_files,
    _normalize_path,
)
from pr_labels import LARGEST_SIZE_LABEL, is_dependency_change, size_label

log = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Policy constants (single source of truth)
# ---------------------------------------------------------------------------

HIGH_RISK_LABEL = "ship:high-risk"
COMMENT_HEADER = "## PR Ship"

# Paths where any modification, addition, deletion, or rename requires human review.
CRITICAL_PREFIXES: tuple[str, ...] = (
    ".github/workflows/",
    ".github/actions/",
    ".ci/",
    "infra/",
    "auth/",
    "migrations/",
    "billing/",
)

# Governance or production-deployment root files that always require human review.
CRITICAL_EXACT_PATHS: frozenset[str] = frozenset(
    {
        "CONSTITUTION.md",
        "VISION.md",
        "wrangler.jsonc",
    }
)

# Explicit human stop / review-routing labels that always hold a PR.
HUMAN_HOLD_LABELS: frozenset[str] = frozenset(
    {
        "do-not-merge",
        "needs human review",
        "Needs Human",
        "deep dive",
    }
)

# Risk-tier / agent-telemetry labels that explicitly mark a PR as high risk.
HIGH_RISK_LABELS: frozenset[str] = frozenset(
    {
        "danger zone",
        "breaking change",
        "needs deep dive",
        "telemetry invalid",
    }
)

# Branch prefixes owned by dedicated automation (left untouched by PR Ship).
SKIP_BRANCH_PREFIXES: tuple[str, ...] = ("release-please--",)


# ---------------------------------------------------------------------------
# Pure risk classification & per-PR evaluation
# ---------------------------------------------------------------------------


def _extract_file_entry(entry: dict[str, Any]) -> dict[str, Any]:
    """Normalize REST or GraphQL file objects into one consistent shape."""
    filename = str(entry.get("filename") or entry.get("path") or "")
    previous = str(entry.get("previous_filename") or "")
    raw_status = str(entry.get("status") or entry.get("changeType") or "").lower()
    status_map = {
        "deleted": "removed",
        "removed": "removed",
        "renamed": "renamed",
        "added": "added",
        "modified": "modified",
        "changed": "modified",
        "copied": "copied",
    }
    return {
        "filename": filename,
        "previous_filename": previous,
        "status": status_map.get(raw_status, raw_status),
        "additions": int(entry.get("additions") or 0),
        "deletions": int(entry.get("deletions") or 0),
    }


def _base_branch(facts: dict[str, Any]) -> str:
    base = facts.get("base")
    if isinstance(base, dict):
        return str(base.get("ref") or "")
    if isinstance(base, str):
        return base
    return str(facts.get("base_ref") or "")


def classify_risk(
    facts: dict[str, Any],
    *,
    protected_files_text: str | None = None,
) -> dict[str, Any]:
    """Classify a PR as ``high`` or ``standard`` risk from diff + metadata.

    Returns ``{"risk": "high" | "standard", "reasons": list[str]}``.
    """
    if protected_files_text is None:
        protected_files_text = _load_protected_files()

    raw_files = [e for e in (facts.get("files") or []) if isinstance(e, dict)]
    files = [_extract_file_entry(e) for e in raw_files]
    labels = {str(lbl) for lbl in (facts.get("labels") or []) if lbl}

    reasons: list[str] = []

    all_paths: list[str] = []
    for entry in files:
        for key in ("filename", "previous_filename"):
            raw_path = entry.get(key, "")
            if raw_path:
                all_paths.append(_normalize_path(raw_path))

    # 1. Critical prefixes and exact governance/infra paths.
    seen_critical: set[str] = set()
    for path in all_paths:
        if path in seen_critical:
            continue
        if path in CRITICAL_EXACT_PATHS:
            reasons.append(f"touches governance/critical file: {path}")
            seen_critical.add(path)
        elif path.startswith(CRITICAL_PREFIXES):
            reasons.append(f"touches critical path: {path}")
            seen_critical.add(path)

    # 2. Protected-file deletion or rename.
    if _deleted_protected_file(files, protected_files_text):
        reasons.append("deletes or renames protected file (.ci/protected-files.txt)")

    # 3. Supply-chain / dependency manifest changes.
    if is_dependency_change(all_paths):
        reasons.append("modifies dependency manifest or lockfile")

    # 4. XL diff size (>= 2000 lines).
    additions = sum(entry["additions"] for entry in files)
    deletions = sum(entry["deletions"] for entry in files)
    if size_label(additions, deletions) == LARGEST_SIZE_LABEL:
        reasons.append(f"diff size is XL ({additions + deletions} lines >= 2000)")

    # 5. Explicit human-hold and high-risk labels.
    for label in sorted(labels & HUMAN_HOLD_LABELS):
        reasons.append(f"human hold label present: {label}")
    for label in sorted(labels & HIGH_RISK_LABELS):
        reasons.append(f"high-risk label present: {label}")

    return {
        "risk": "high" if reasons else "standard",
        "reasons": reasons,
    }


def check_main_health(
    main_checks: list[dict[str, Any]],
    *,
    main_checks_error: bool = False,
) -> dict[str, Any]:
    """Evaluate the ``main`` branch circuit breaker using ``compute_ci_state``."""
    synthetic_green = [
        {"name": "CI green", "status": "completed", "conclusion": "success"},
        {"name": "PR guardrails", "status": "completed", "conclusion": "success"},
    ]
    verdict = compute_ci_state(
        {
            "checks": synthetic_green,
            "main_checks": main_checks,
            "main_checks_error": main_checks_error,
        }
    )
    return {
        "healthy": verdict["state"] == "green",
        "state": verdict["state"],
        "reason": verdict["reason"],
    }


def evaluate_pr(
    facts: dict[str, Any],
    *,
    protected_files_text: str | None = None,
) -> dict[str, Any]:
    """Compute the deterministic ship decision for one pull request."""
    number = int(facts.get("number") or 0)
    title = str(facts.get("title") or "")
    head_sha = str(facts.get("head_sha") or "")
    head_ref = str(facts.get("head_ref") or "")
    state = str(facts.get("state") or "").lower()
    is_draft = bool(facts.get("draft"))
    is_fork = bool(facts.get("is_fork"))
    base = _base_branch(facts)
    mergeable = str(facts.get("mergeable") or "").upper()
    merge_state = str(facts.get("merge_state") or "").upper()
    review_decision = str(facts.get("review_decision") or "").upper()
    unresolved_threads = int(facts.get("unresolved_review_threads") or 0)
    auto_merge_armed = bool(facts.get("auto_merge_armed"))
    labels = {str(lbl) for lbl in (facts.get("labels") or []) if lbl}
    has_high_risk_label = HIGH_RISK_LABEL in labels
    recent_comment_bodies = [
        str(b) for b in (facts.get("recent_comment_bodies") or []) if b is not None
    ]

    raw_files = [e for e in (facts.get("files") or []) if isinstance(e, dict)]
    total_lines = sum(
        int(e.get("additions") or 0) + int(e.get("deletions") or 0) for e in raw_files
    )

    def _result(
        *,
        action: str,
        risk: str,
        reasons: list[str],
        should_disarm: bool,
        ci_state: str = "unknown",
        ci_active_pending: bool = False,
        update_priority: int = 9,
    ) -> dict[str, Any]:
        return {
            "number": number,
            "title": title,
            "head_sha": head_sha,
            "head_ref": head_ref,
            "merge_state": merge_state,
            "risk": risk,
            "action": action,
            "reasons": reasons,
            "should_disarm": should_disarm,
            "auto_merge_armed": auto_merge_armed,
            "has_high_risk_label": has_high_risk_label,
            "recent_comment_bodies": recent_comment_bodies,
            "ci_state": ci_state,
            "ci_active_pending": ci_active_pending,
            "total_lines": total_lines,
            "update_priority": update_priority,
        }

    # 1. Hygiene skips (out of scope for PR Ship).
    if state != "open":
        return _result(
            action="skip", risk="standard", reasons=[f"PR is {state}"], should_disarm=False
        )
    if is_fork:
        return _result(action="skip", risk="standard", reasons=["fork PR"], should_disarm=False)
    if base != "main":
        return _result(
            action="skip",
            risk="standard",
            reasons=[f"targets {base or 'unknown'}, not main"],
            should_disarm=False,
        )
    if head_ref.startswith(SKIP_BRANCH_PREFIXES):
        return _result(
            action="skip",
            risk="standard",
            reasons=["managed by release-please"],
            should_disarm=False,
        )
    if is_draft:
        return _result(
            action="skip",
            risk="standard",
            reasons=["draft PR"],
            should_disarm=True,
        )
    # 2. High-risk classification (diff-first, immune to stripped advisory labels).
    risk_info = classify_risk(facts, protected_files_text=protected_files_text)
    if not raw_files:
        return _result(
            action="skip",
            risk=str(risk_info["risk"]),
            reasons=["PR has no file changes (already merged or empty diff)"],
            should_disarm=True,
        )

    if risk_info["risk"] == "high":
        return _result(
            action="hold_high_risk",
            risk="high",
            reasons=risk_info["reasons"],
            should_disarm=True,
        )

    # 3. Review / conversation blocks.
    review_reasons: list[str] = []
    if review_decision == "CHANGES_REQUESTED":
        review_reasons.append("changes requested by reviewer")
    if unresolved_threads > 0:
        review_reasons.append(f"{unresolved_threads} unresolved review thread(s)")
    if bool(facts.get("review_threads_incomplete")):
        review_reasons.append("review threads could not be fully fetched")
    if review_reasons:
        return _result(
            action="hold_review",
            risk="standard",
            reasons=review_reasons,
            should_disarm=True,
        )

    # 4. Merge conflict blocks.
    if merge_state == "DIRTY" or mergeable == "CONFLICTING":
        return _result(
            action="hold_conflict",
            risk="standard",
            reasons=["merge conflict with main; rebase required"],
            should_disarm=True,
        )

    # 5. Head commit check suite (reusing ADR 0009's single source of truth).
    ci = compute_ci_state({"checks": facts.get("checks") or []})
    ci_state = str(ci["state"])
    ci_active_pending = bool(ci["pending"])

    if ci_state == "red":
        return _result(
            action="hold_ci_red",
            risk="standard",
            reasons=[str(ci["reason"])],
            should_disarm=True,
            ci_state=ci_state,
            ci_active_pending=ci_active_pending,
        )

    if ci_active_pending:
        return _result(
            action="wait_ci",
            risk="standard",
            reasons=[str(ci["reason"])],
            should_disarm=False,
            ci_state=ci_state,
            ci_active_pending=True,
        )

    # 6. Mergeability dispatch for standard-risk, non-conflicting, non-failing PRs.
    if merge_state == "CLEAN" and ci_state == "green":
        return _result(
            action="merge_now",
            risk="standard",
            reasons=["non-high-risk, up to date with main, and all required checks green"],
            should_disarm=False,
            ci_state=ci_state,
            ci_active_pending=False,
        )

    if merge_state == "BEHIND":
        priority = 0 if ci_state == "green" else 1
        reason = (
            "behind main with green checks; ready to update branch"
            if priority == 0
            else f"behind main ({ci['reason']}); ready to update branch and run fresh CI"
        )
        return _result(
            action="update_branch",
            risk="standard",
            reasons=[reason],
            should_disarm=False,
            ci_state=ci_state,
            ci_active_pending=False,
            update_priority=priority,
        )

    if merge_state == "UNKNOWN":
        return _result(
            action="wait_ci",
            risk="standard",
            reasons=["GitHub mergeability state is UNKNOWN; waiting"],
            should_disarm=False,
            ci_state=ci_state,
            ci_active_pending=False,
        )

    if merge_state == "BLOCKED" and ci_state == "green":
        return _result(
            action="hold_blocked",
            risk="standard",
            reasons=[
                "blocked by branch ruleset despite green CI (e.g. unattributed commit approval)"
            ],
            should_disarm=True,
            ci_state=ci_state,
            ci_active_pending=False,
        )

    return _result(
        action="wait_ci",
        risk="standard",
        reasons=[str(ci["reason"])],
        should_disarm=False,
        ci_state=ci_state,
        ci_active_pending=False,
    )


# ---------------------------------------------------------------------------
# Serial merge-train planner
# ---------------------------------------------------------------------------


def _update_priority(decision: dict[str, Any]) -> int:
    """The update ordering key, defaulting only when the field is absent.

    ``0`` is a real priority — the highest — so it must not fall through to the
    default the way a falsy ``or`` would.
    """
    value = decision.get("update_priority")
    return 9 if value is None else int(value)


def plan_train(
    decisions: list[dict[str, Any]],
    *,
    main_health: dict[str, Any],
    max_merges: int = 1,
    max_updates: int = 1,
    max_in_flight: int = 1,
) -> dict[str, Any]:
    """Turn per-PR decisions into a bounded, serial merge-train action plan."""
    healthy = bool(main_health.get("healthy"))
    paused_reason = "" if healthy else str(main_health.get("reason") or "main is not green")

    disarm = [
        d
        for d in decisions
        if d.get("auto_merge_armed") and (d.get("should_disarm") or not healthy)
    ]
    label_high_risk = [
        d
        for d in decisions
        if d.get("action") == "hold_high_risk" and not d.get("has_high_risk_label")
    ]
    comment_high_risk = [
        d
        for d in decisions
        if d.get("action") == "hold_high_risk"
        and render_high_risk_comment(d).strip()
        not in {str(b).strip() for b in (d.get("recent_comment_bodies") or [])}
    ]
    unlabel_high_risk = [
        d for d in decisions if d.get("risk") == "standard" and d.get("has_high_risk_label")
    ]

    in_flight = [
        d
        for d in decisions
        if d.get("action") == "wait_ci"
        and d.get("ci_active_pending")
        and d.get("merge_state") != "BEHIND"
    ]

    merge: list[dict[str, Any]] = []
    update_branch: list[dict[str, Any]] = []

    if healthy:
        merge_candidates = sorted(
            (d for d in decisions if d.get("action") == "merge_now"),
            key=lambda d: (int(d.get("total_lines") or 0), int(d.get("number") or 0)),
        )
        merge = merge_candidates[: max(max_merges, 0)]

        # Only update a BEHIND branch when we are not moving `main` in this run
        # and the active up-to-date CI slot is free.
        if not merge and len(in_flight) < max(max_in_flight, 0):
            update_candidates = sorted(
                (d for d in decisions if d.get("action") == "update_branch"),
                key=lambda d: (
                    _update_priority(d),
                    int(d.get("total_lines") or 0),
                    int(d.get("number") or 0),
                ),
            )
            update_branch = update_candidates[: max(max_updates, 0)]

    counts: dict[str, int] = {}
    for d in decisions:
        act = str(d.get("action") or "unknown")
        counts[act] = counts.get(act, 0) + 1

    return {
        "main_health": main_health,
        "paused_reason": paused_reason,
        "merge": merge,
        "update_branch": update_branch,
        "in_flight": in_flight,
        "disarm": disarm,
        "label_high_risk": label_high_risk,
        "comment_high_risk": comment_high_risk,
        "unlabel_high_risk": unlabel_high_risk,
        "counts": counts,
        "decisions": decisions,
    }


# ---------------------------------------------------------------------------
# Rendering (PR comments & Actions step summary)
# ---------------------------------------------------------------------------


def render_high_risk_comment(decision: dict[str, Any]) -> str:
    """Render an idempotent comment explaining why PR Ship held a high-risk PR."""
    lines = [
        COMMENT_HEADER,
        "",
        "This PR is classified as **high risk** and will **not** auto-merge. "
        "A human review and merge is required.",
        "",
        "**Why it was held:**",
    ]
    for reason in decision.get("reasons") or []:
        lines.append(f"- {reason}")
    head = str(decision.get("head_sha") or "")[:12]
    if head:
        lines.extend(["", f"_Evaluated at `{head}`._"])
    return "\n".join(lines) + "\n"


def render_summary(plan: dict[str, Any]) -> str:
    """Render a concise Markdown summary for ``$GITHUB_STEP_SUMMARY``."""
    health = plan.get("main_health") or {}
    lines = [
        COMMENT_HEADER,
        "",
        f"- **Main branch:** {'green' if health.get('healthy') else 'PAUSED'} "
        f"({health.get('reason', 'unknown')})",
        f"- **Queue totals:** `{json.dumps(plan.get('counts') or {}, sort_keys=True)}`",
        "",
    ]

    def _section(title: str, items: list[dict[str, Any]]) -> None:
        if not items:
            return
        lines.append(f"### {title}")
        for item in items:
            num = item.get("number")
            pr_title = item.get("title") or ""
            why = "; ".join(item.get("reasons") or [])
            lines.append(f"- #{num} — {pr_title} ({why})")
        lines.append("")

    _section("Merging now", plan.get("merge") or [])
    _section("Updating branch (next train car)", plan.get("update_branch") or [])
    _section("In-flight CI", plan.get("in_flight") or [])
    _section("Disarming auto-merge", plan.get("disarm") or [])
    _section(
        "Held for human review (high risk)",
        [d for d in (plan.get("decisions") or []) if d.get("action") == "hold_high_risk"],
    )
    return "\n".join(lines).rstrip() + "\n"


# ---------------------------------------------------------------------------
# Live GitHub integration (thin shell around `gh`)
# ---------------------------------------------------------------------------

#: 25 PRs per page, not 50: each node carries up to 100 file entries and 50
#: review threads, so a 50-PR page asks GitHub for thousands of nodes and can
#: run past its GraphQL execution budget, which aborts the whole train.
_OPEN_PRS_QUERY = """
query($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(
      states: OPEN
      baseRefName: "main"
      first: 25
      after: $cursor
      orderBy: {field: CREATED_AT, direction: ASC}
    ) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number
        title
        state
        isDraft
        isCrossRepository
        baseRefName
        headRefName
        headRefOid
        mergeable
        mergeStateStatus
        reviewDecision
        autoMergeRequest { enabledAt }
        labels(first: 50) {
          pageInfo { hasNextPage }
          nodes { name }
        }
        reviewThreads(first: 50) {
          pageInfo { hasNextPage endCursor }
          nodes { isResolved isOutdated }
        }
        files(first: 100) {
          pageInfo { hasNextPage }
          nodes { path additions deletions changeType }
        }
      }
    }
  }
}
"""

_REVIEW_THREADS_QUERY = """
query($owner: String!, $name: String!, $number: Int!, $cursor: String!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes { isResolved isOutdated }
      }
    }
  }
}
"""


class GhCallError(subprocess.CalledProcessError):
    """A failed ``gh`` call whose message carries the command's stderr.

    ``CalledProcessError.__str__`` prints the command and exit code only, which
    left the train's failure logs with no word from GitHub about *why* a read
    failed. The stderr is the whole diagnosis, so it goes in the message.
    """

    def __str__(self) -> str:
        detail = (self.stderr or "").strip()
        base = f"gh exited {self.returncode}"
        return f"{base}: {detail}" if detail else base


#: Reads are retried this many times before the failure is real.
_GH_READ_ATTEMPTS = 3

#: First retry delay; each further attempt doubles it.
_GH_RETRY_SECONDS = 1.5

#: Substrings that mark a failure the next attempt can clear: GitHub aborts a
#: GraphQL query that runs past its server-side execution budget (``Something
#: went wrong while executing your query`` / a 502), rate limits a burst, and a
#: runner can lose the connection. Everything else is a real error and is
#: raised on the first attempt.
_TRANSIENT_GH_ERRORS = (
    "something went wrong",
    "timeout",
    "timed out",
    "bad gateway",
    "gateway timeout",
    "service unavailable",
    "connection reset",
    "connection refused",
    "temporary failure",
    "rate limit",
    "secondary rate",
    "http 502",
    "http 503",
    "http 504",
)


def _is_transient_gh_error(stderr: str | None) -> bool:
    text = (stderr or "").lower()
    return any(marker in text for marker in _TRANSIENT_GH_ERRORS)


def _gh_read(args: list[str]) -> subprocess.CompletedProcess[str]:
    """Run a read-only ``gh`` command, retrying the failures that clear on retry.

    Only reads go through here. Mutations stay on ``_gh_run``, where a blind
    retry could merge or label twice.
    """
    delay = _GH_RETRY_SECONDS
    for attempt in range(1, _GH_READ_ATTEMPTS + 1):
        proc = subprocess.run(  # nosec B603, B607 - fixed argv, no shell
            ["gh", *args],
            capture_output=True,
            text=True,
        )
        if proc.returncode == 0:
            return proc
        if attempt == _GH_READ_ATTEMPTS or not _is_transient_gh_error(proc.stderr):
            raise GhCallError(proc.returncode, proc.args, output=proc.stdout, stderr=proc.stderr)
        log.warning(
            "gh %s failed (attempt %d/%d), retrying in %.1fs: %s",
            " ".join(args[:2]),
            attempt,
            _GH_READ_ATTEMPTS,
            delay,
            (proc.stderr or "").strip().splitlines()[-1] if proc.stderr.strip() else "",
        )
        time.sleep(delay)
        delay *= 2
    raise AssertionError("unreachable: the loop either returns or raises")


def _gh_json(args: list[str]) -> Any:
    proc = _gh_read(args)
    return json.loads(proc.stdout) if proc.stdout.strip() else {}


def _gh_run(args: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(  # nosec B603, B607 - fixed argv, no shell
        ["gh", *args],
        check=True,
        capture_output=True,
        text=True,
    )


def _needs_rest_files(files_conn: dict[str, Any]) -> bool:
    """Return True if GraphQL files are truncated or include a rename lacking previous_filename."""
    if (files_conn.get("pageInfo") or {}).get("hasNextPage"):
        return True
    for node in files_conn.get("nodes") or []:
        if isinstance(node, dict) and str(node.get("changeType") or "").upper() == "RENAMED":
            return True
    return False


def _fetch_pr_files_rest(repo: str, number: int) -> list[dict[str, Any]]:
    pages = _gh_json(
        ["api", f"repos/{repo}/pulls/{number}/files?per_page=100", "--paginate", "--slurp"]
    )
    files: list[dict[str, Any]] = []
    if isinstance(pages, list):
        for page in pages:
            if isinstance(page, list):
                files.extend(e for e in page if isinstance(e, dict))
            elif isinstance(page, dict):
                files.append(page)
    return files


def _fetch_pr_labels_rest(repo: str, number: int) -> list[str]:
    pages = _gh_json(
        ["api", f"repos/{repo}/issues/{number}/labels?per_page=100", "--paginate", "--slurp"]
    )
    labels: list[str] = []
    if isinstance(pages, list):
        for page in pages:
            if isinstance(page, list):
                for item in page:
                    if isinstance(item, dict) and item.get("name"):
                        labels.append(str(item["name"]))
            elif isinstance(page, dict) and page.get("name"):
                labels.append(str(page["name"]))
    return labels


def _fetch_remaining_review_threads(
    owner: str, name: str, number: int, cursor: str
) -> tuple[list[dict[str, Any]], bool]:
    threads: list[dict[str, Any]] = []
    next_cursor = cursor
    while next_cursor:
        try:
            data = _gh_json(
                [
                    "api",
                    "graphql",
                    "-F",
                    f"owner={owner}",
                    "-F",
                    f"name={name}",
                    "-F",
                    f"number={number}",
                    "-f",
                    f"cursor={next_cursor}",
                    "-f",
                    f"query={_REVIEW_THREADS_QUERY}",
                ]
            )
        except (subprocess.CalledProcessError, json.JSONDecodeError, OSError) as exc:
            log.warning(
                "fetch_remaining_review_threads failed for PR #%s: %s",
                number,
                type(exc).__name__,
            )
            return threads, False

        conn = (data.get("data") or {}).get("repository", {}).get("pullRequest", {}).get(
            "reviewThreads"
        ) or {}
        nodes = conn.get("nodes")
        if not isinstance(nodes, list):
            return threads, False
        threads.extend(t for t in nodes if isinstance(t, dict))
        page_info = conn.get("pageInfo") or {}
        if not page_info.get("hasNextPage"):
            return threads, True
        end_cursor = page_info.get("endCursor")
        if not end_cursor:
            return threads, False
        next_cursor = str(end_cursor)
    return threads, True


def _fetch_open_prs(repo: str, *, pr_number: int | None = None) -> list[dict[str, Any]]:
    owner, name = repo.split("/", 1)
    prs: list[dict[str, Any]] = []
    cursor: str | None = None

    while True:
        cmd = [
            "api",
            "graphql",
            "-F",
            f"owner={owner}",
            "-F",
            f"name={name}",
            "-f",
            f"query={_OPEN_PRS_QUERY}",
        ]
        if cursor:
            cmd.extend(["-F", f"cursor={cursor}"])
        data = _gh_json(cmd)
        conn = (data.get("data") or {}).get("repository", {}).get("pullRequests") or {}
        for node in conn.get("nodes") or []:
            if not isinstance(node, dict):
                continue
            num = int(node.get("number") or 0)
            if pr_number is not None and num != pr_number:
                continue
            files_conn = node.get("files") or {}
            if _needs_rest_files(files_conn):
                files = _fetch_pr_files_rest(repo, num)
            else:
                files = list(files_conn.get("nodes") or [])

            threads_conn = node.get("reviewThreads") or {}
            threads = list(threads_conn.get("nodes") or [])
            threads_page = threads_conn.get("pageInfo") or {}
            threads_incomplete = False
            if threads_page.get("hasNextPage"):
                end_cursor = threads_page.get("endCursor")
                if end_cursor:
                    extra_threads, complete = _fetch_remaining_review_threads(
                        owner, name, num, str(end_cursor)
                    )
                    threads.extend(extra_threads)
                    threads_incomplete = not complete
                else:
                    threads_incomplete = True

            unresolved = sum(
                1
                for t in threads
                if isinstance(t, dict) and not t.get("isResolved") and not t.get("isOutdated")
            )

            labels_conn = node.get("labels") or {}
            labels = [
                str(lbl.get("name"))
                for lbl in (labels_conn.get("nodes") or [])
                if isinstance(lbl, dict) and lbl.get("name")
            ]
            if (labels_conn.get("pageInfo") or {}).get("hasNextPage"):
                try:
                    labels = _fetch_pr_labels_rest(repo, num)
                except (subprocess.CalledProcessError, json.JSONDecodeError, OSError) as exc:
                    log.warning("fetch_pr_labels failed for PR #%s: %s", num, type(exc).__name__)
                    if "do-not-merge" not in labels:
                        labels.append("do-not-merge")

            prs.append(
                {
                    "number": num,
                    "title": str(node.get("title") or ""),
                    "state": str(node.get("state") or ""),
                    "draft": bool(node.get("isDraft")),
                    "is_fork": bool(node.get("isCrossRepository")),
                    "base": str(node.get("baseRefName") or ""),
                    "head_ref": str(node.get("headRefName") or ""),
                    "head_sha": str(node.get("headRefOid") or ""),
                    "mergeable": str(node.get("mergeable") or ""),
                    "merge_state": str(node.get("mergeStateStatus") or ""),
                    "review_decision": str(node.get("reviewDecision") or ""),
                    "unresolved_review_threads": unresolved,
                    "review_threads_incomplete": threads_incomplete,
                    "auto_merge_armed": node.get("autoMergeRequest") is not None,
                    "labels": labels,
                    "recent_comment_bodies": [],
                    "files": files,
                    "checks": [],
                }
            )
        page_info = conn.get("pageInfo") or {}
        if not page_info.get("hasNextPage") or not page_info.get("endCursor"):
            break
        cursor = str(page_info["endCursor"])
    return prs


def _fetch_check_runs(
    repo: str, ref: str, *, check_name: str | None = None
) -> tuple[list[dict[str, Any]], bool]:
    query = "per_page=100&filter=latest"
    if check_name:
        encoded = check_name.replace(" ", "%20")
        query = f"check_name={encoded}&per_page=5&filter=latest"
    try:
        payload = _gh_json(["api", f"repos/{repo}/commits/{ref}/check-runs?{query}"])
        runs = payload.get("check_runs") if isinstance(payload, dict) else []
        return (runs if isinstance(runs, list) else []), False
    except (subprocess.CalledProcessError, json.JSONDecodeError, OSError) as exc:
        log.warning("fetch_check_runs failed for %s: %s", ref, type(exc).__name__)
        return [], True


def _upsert_ship_comment(repo: str, number: int, body: str) -> None:
    try:
        comments = _gh_json(["api", f"repos/{repo}/issues/{number}/comments", "--paginate"])
    except (subprocess.CalledProcessError, json.JSONDecodeError, OSError) as exc:
        log.warning("fetch_comments failed for PR #%s: %s", number, type(exc).__name__)
        return

    existing_id: int | None = None
    existing_body = ""
    if isinstance(comments, list):
        for item in comments:
            if isinstance(item, dict) and str(item.get("body") or "").startswith(COMMENT_HEADER):
                existing_id = int(item["id"])
                existing_body = str(item.get("body") or "")
                break

    if existing_id is not None and existing_body.strip() == body.strip():
        return

    if existing_id is not None:
        _gh_run(
            [
                "api",
                "--method",
                "PATCH",
                f"repos/{repo}/issues/comments/{existing_id}",
                "-f",
                f"body={body}",
            ]
        )
    else:
        _gh_run(["pr", "comment", str(number), "--repo", repo, "--body", body])


def _needs_checks_fetch(facts: dict[str, Any], protected_text: str) -> bool:
    """Skip check-run API calls for PRs already skipped, high-risk, or conflicted."""
    if str(facts.get("state") or "").lower() != "open":
        return False
    if facts.get("draft") or facts.get("is_fork"):
        return False
    if _base_branch(facts) != "main":
        return False
    if str(facts.get("head_ref") or "").startswith(SKIP_BRANCH_PREFIXES):
        return False
    if str(facts.get("merge_state") or "").upper() == "DIRTY":
        return False
    if str(facts.get("mergeable") or "").upper() == "CONFLICTING":
        return False
    if int(facts.get("unresolved_review_threads") or 0) > 0:
        return False
    if facts.get("review_threads_incomplete"):
        return False
    if str(facts.get("review_decision") or "").upper() == "CHANGES_REQUESTED":
        return False
    if classify_risk(facts, protected_files_text=protected_text)["risk"] == "high":
        return False
    return True


def run_live(
    repo: str,
    *,
    apply: bool = False,
    max_merges: int = 1,
    max_updates: int = 1,
    max_in_flight: int = 1,
    pr_number: int | None = None,
) -> dict[str, Any]:
    """Fetch open PRs from GitHub, plan the merge train, and optionally execute it."""
    protected_text = _load_protected_files()
    main_runs, main_err = _fetch_check_runs(repo, "main", check_name="CI green")
    main_health = check_main_health(main_runs, main_checks_error=main_err)

    prs = _fetch_open_prs(repo, pr_number=pr_number)
    check_targets = [
        pr for pr in prs if _needs_checks_fetch(pr, protected_text) and pr.get("head_sha")
    ]
    if check_targets:
        with ThreadPoolExecutor(max_workers=8) as pool:
            results = list(
                pool.map(
                    lambda pr: _fetch_check_runs(repo, str(pr["head_sha"])),
                    check_targets,
                )
            )
        for pr, (runs, _) in zip(check_targets, results, strict=True):
            pr["checks"] = runs

    decisions = [evaluate_pr(pr, protected_files_text=protected_text) for pr in prs]
    plan = plan_train(
        decisions,
        main_health=main_health,
        max_merges=max_merges,
        max_updates=max_updates,
        max_in_flight=max_in_flight,
    )

    executed: list[dict[str, Any]] = []
    if apply:
        if plan["merge"] or plan["update_branch"]:
            refreshed_runs, refreshed_err = _fetch_check_runs(repo, "main", check_name="CI green")
            refreshed_health = check_main_health(refreshed_runs, main_checks_error=refreshed_err)
            if not refreshed_health.get("healthy"):
                plan = plan_train(
                    decisions,
                    main_health=refreshed_health,
                    max_merges=max_merges,
                    max_updates=max_updates,
                    max_in_flight=max_in_flight,
                )

        _gh_run(
            [
                "label",
                "create",
                HIGH_RISK_LABEL,
                "--color",
                "b60205",
                "--description",
                "High-risk PR; requires human review before merge",
                "--repo",
                repo,
                "--force",
            ]
        )

        for item in plan["label_high_risk"]:
            num = int(item["number"])
            _gh_run(["pr", "edit", str(num), "--repo", repo, "--add-label", HIGH_RISK_LABEL])
            executed.append({"number": num, "action": "labeled_high_risk"})

        if plan["comment_high_risk"]:
            with ThreadPoolExecutor(max_workers=8) as pool:
                list(
                    pool.map(
                        lambda item: _upsert_ship_comment(
                            repo, int(item["number"]), render_high_risk_comment(item)
                        ),
                        plan["comment_high_risk"],
                    )
                )
            for item in plan["comment_high_risk"]:
                executed.append({"number": int(item["number"]), "action": "commented_high_risk"})

        for item in plan["unlabel_high_risk"]:
            num = int(item["number"])
            try:
                _gh_run(["pr", "edit", str(num), "--repo", repo, "--remove-label", HIGH_RISK_LABEL])
                executed.append({"number": num, "action": "unlabeled_high_risk"})
            except subprocess.CalledProcessError as exc:
                log.warning("remove_high_risk_label failed for PR #%s: %s", num, type(exc).__name__)

        for item in plan["disarm"]:
            num = int(item["number"])
            _gh_run(["pr", "merge", "--disable-auto", str(num), "--repo", repo])
            executed.append({"number": num, "action": "disarmed"})

        for item in plan["merge"]:
            num = int(item["number"])
            sha = str(item["head_sha"])
            try:
                _gh_run(
                    [
                        "pr",
                        "merge",
                        str(num),
                        "--repo",
                        repo,
                        "--squash",
                        "--match-head-commit",
                        sha,
                    ]
                )
                executed.append({"number": num, "action": "merged", "head_sha": sha})
            except subprocess.CalledProcessError as exc:
                log.warning("merge failed for PR #%s: %s", num, type(exc).__name__)
                executed.append({"number": num, "action": "merge_failed", "head_sha": sha})

        for item in plan["update_branch"]:
            num = int(item["number"])
            sha = str(item["head_sha"])
            try:
                _gh_run(
                    [
                        "api",
                        "-X",
                        "PUT",
                        f"repos/{repo}/pulls/{num}/update-branch",
                        "-f",
                        f"expected_head_sha={sha}",
                    ]
                )
                executed.append({"number": num, "action": "updated_branch", "head_sha": sha})
            except subprocess.CalledProcessError as exc:
                log.warning("update_branch failed for PR #%s: %s", num, type(exc).__name__)
                executed.append({"number": num, "action": "update_branch_failed", "head_sha": sha})

    plan["applied"] = apply
    plan["executed"] = executed
    return plan


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument(
        "--plan",
        metavar="PATH",
        help="read a JSON snapshot ({main_checks, pull_requests}) and print the train plan",
    )
    mode.add_argument(
        "--live",
        action="store_true",
        help="query GitHub via `gh` (dry-run by default; pass --apply to execute mutations)",
    )
    parser.add_argument(
        "--repo",
        default="alehar9320/agentic-odi",
        help="GitHub repository in owner/name form (used with --live)",
    )
    parser.add_argument(
        "--apply",
        action="store_true",
        help="execute merges, branch updates, disarms, and high-risk labels (requires --live)",
    )
    parser.add_argument(
        "--pr",
        type=int,
        default=None,
        help="limit --live evaluation to a single PR number",
    )
    parser.add_argument("--max-merges", type=int, default=1)
    parser.add_argument("--max-updates", type=int, default=1)
    parser.add_argument("--max-in-flight", type=int, default=1)
    parser.add_argument(
        "--format",
        choices=("json", "markdown"),
        default="json",
        help="output format",
    )
    parser.add_argument(
        "--summary-file",
        metavar="PATH",
        help="optional path to append the Markdown summary (e.g. $GITHUB_STEP_SUMMARY)",
    )
    args = parser.parse_args(argv)

    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")

    if args.plan:
        try:
            payload = json.loads(Path(args.plan).read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            print(f"could not read plan input: {exc}", file=sys.stderr)
            return 1
        main_health = check_main_health(
            payload.get("main_checks") or [],
            main_checks_error=bool(payload.get("main_checks_error")),
        )
        decisions = [evaluate_pr(pr) for pr in (payload.get("pull_requests") or [])]
        plan = plan_train(
            decisions,
            main_health=main_health,
            max_merges=args.max_merges,
            max_updates=args.max_updates,
            max_in_flight=args.max_in_flight,
        )
    else:
        plan = run_live(
            args.repo,
            apply=args.apply,
            max_merges=args.max_merges,
            max_updates=args.max_updates,
            max_in_flight=args.max_in_flight,
            pr_number=args.pr,
        )

    if args.summary_file:
        with open(args.summary_file, "a", encoding="utf-8") as handle:
            handle.write(render_summary(plan))

    if args.format == "markdown":
        print(render_summary(plan), end="")
    else:
        print(json.dumps(plan, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
