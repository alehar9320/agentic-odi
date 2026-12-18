"""Rank the open PR queue and stale agent claims into ``factory-queue-v1``.

Reuses ``pr_sweep`` (fetch/bucketing), ``pr_triage`` (risk/size gate),
``pr_labels`` (AGENT_METADATA), and ``pr_provenance`` (vendor attribution).
Stdlib-only, offline by default (``--fixtures``), read-only under ``--live``.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import subprocess  # nosec B404 - subprocess is used with fixed argument lists only
from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from statistics import median
from typing import Any

from pr_labels import AGENT_METADATA_PATTERN
from pr_provenance import classify as classify_provenance
from pr_sweep import (
    DEFAULT_FIXTURES,
    SweepContext,
    _parse_time,
    fetch_merged_numbers,
    load_fixtures,
    load_merged_numbers,
    parse_payload,
)
from pr_sweep import (
    bucket as sweep_bucket,
)
from pr_triage import (
    DEEP_DIVE_LABEL,
    GATE_LABEL,
    HIGH_TIER,
    HUMAN_LABEL,
    LOW_TIER,
    MEDIUM_TIER,
)

SCHEMA_VERSION = "factory-queue-v1"
STALE_CLAIM_AGE = timedelta(hours=24)
# Whole-token issue references: "#12" in "#123"/"#123456" must not match.
_ISSUE_REF_RE = re.compile(r"(?<![\w#])#(\d+)(?!\w)")
_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


def _ts(value: object) -> datetime:
    return _parse_time(value) or _EPOCH


_SIZE_SCORES: dict[str, int] = {
    "size/XS": 20,
    "size/S": 20,
    "size/M": 10,
    "size/L": 0,
    "size/XL": -10,
}


@dataclass(frozen=True)
class PRCandidate:
    number: int
    title: str
    url: str
    created_at: datetime
    updated_at: datetime
    is_draft: bool
    merge_state: str
    ci_status: str
    labels: frozenset[str]
    files: tuple[str, ...]
    author_login: str
    head_ref: str
    body: str
    # The payload's author type ("Bot"/"User"/...). Defaults to "User" for
    # payloads that carry no type, preserving the previous classification.
    author_type: str = "User"


def _ci_status_from_rollup(rollup: Any) -> str:
    """Derive a simple CI status ('green', 'failing', 'pending', 'unknown') from statusCheckRollup."""
    if not isinstance(rollup, list) or not rollup:
        return "unknown"
    has_pending = False
    for check in rollup:
        if not isinstance(check, dict):
            continue
        conclusion = str(check.get("conclusion") or "").upper()
        state = str(check.get("state") or "").upper()
        status = str(check.get("status") or "").upper()
        if conclusion in {
            "FAILURE",
            "TIMED_OUT",
            "CANCELLED",
            "ACTION_REQUIRED",
            "STARTUP_FAILURE",
        }:
            return "failing"
        if state in {"FAILURE", "ERROR"}:
            return "failing"
        if status in {"IN_PROGRESS", "QUEUED", "PENDING", "WAITING"} or (
            not conclusion and state == "PENDING"
        ):
            has_pending = True
    return "pending" if has_pending else "green"


def _author_type(author_obj: object) -> str:
    """Derive REST-style author type from either ``type`` or GraphQL ``is_bot``."""
    if not isinstance(author_obj, dict):
        return "User"
    raw_type = author_obj.get("type")
    if isinstance(raw_type, str) and raw_type:
        return raw_type
    if author_obj.get("is_bot") is not None:
        return "Bot" if author_obj["is_bot"] else "User"
    return "User"


def parse_candidates(raw: object, repo: str | None = None) -> list[PRCandidate]:
    """Parse raw ``gh pr list`` JSON into PRCandidate records."""
    if not isinstance(raw, list):
        return []
    repo_slug = repo or "alehar9320/agentic-odi"
    out: list[PRCandidate] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        number = int(item.get("number", 0))
        labels = frozenset(
            str(lbl["name"])
            for lbl in (item.get("labels") or [])
            if isinstance(lbl, dict) and lbl.get("name")
        )
        files = tuple(
            str(f["path"])
            for f in (item.get("files") or [])
            if isinstance(f, dict) and f.get("path")
        )
        author_obj = item.get("author") or {}
        author_login = str(author_obj.get("login") or "") if isinstance(author_obj, dict) else ""
        author_type = _author_type(author_obj)
        merge_state = str(item.get("mergeStateStatus") or "UNKNOWN").upper()
        ci_status = _ci_status_from_rollup(item.get("statusCheckRollup"))
        out.append(
            PRCandidate(
                number=number,
                title=str(item.get("title") or ""),
                url=f"https://github.com/{repo_slug}/pull/{number}",
                created_at=(
                    _parse_time(str(item.get("createdAt") or ""))
                    or datetime(1970, 1, 1, tzinfo=timezone.utc)
                ),
                updated_at=_ts(str(item.get("updatedAt") or "1970-01-01T00:00:00Z")),
                is_draft=bool(item.get("isDraft", False)),
                merge_state=merge_state,
                ci_status=ci_status,
                labels=labels,
                files=files,
                author_login=author_login,
                author_type=author_type,
                head_ref=str(item.get("headRefName") or ""),
                body=str(item.get("body") or ""),
            )
        )
    return out


def _pick_size(labels: frozenset[str]) -> str:
    # Fail-safe: largest present wins, mirroring _pick_risk's HIGH-first.
    for s in ("size/XL", "size/L", "size/M", "size/S", "size/XS"):
        if s in labels:
            return s
    return "size/M"


def _pick_risk(labels: frozenset[str]) -> str:
    if HIGH_TIER in labels:
        return HIGH_TIER
    if MEDIUM_TIER in labels:
        return MEDIUM_TIER
    if LOW_TIER in labels:
        return LOW_TIER
    return MEDIUM_TIER


def is_eligible_for_human(pr: PRCandidate) -> bool:
    """True when a PR is clean/behind, non-draft, CI-green (or unknown in offline fixtures), and needs human action."""
    if pr.is_draft:
        return False
    if pr.merge_state not in {"CLEAN", "BEHIND"}:
        return False
    if pr.ci_status in {"failing", "pending"}:
        return False
    needs_human = (
        GATE_LABEL in pr.labels
        or HUMAN_LABEL in pr.labels
        or MEDIUM_TIER in pr.labels
        or HIGH_TIER in pr.labels
        or DEEP_DIVE_LABEL in pr.labels
        or "needs human review" in pr.labels
    )
    return needs_human


def rank_pr_actions(candidates: list[PRCandidate], now: datetime) -> list[dict[str, Any]]:
    """Score and sort eligible PRs to minimize cascading merge conflicts."""
    eligible = [pr for pr in candidates if is_eligible_for_human(pr)]

    # Approximate file-overlap count across eligible PRs (gh caps huge file lists).
    file_counts: Counter[str] = Counter()
    for pr in eligible:
        for path in set(pr.files):
            file_counts[path] += 1

    scored: list[dict[str, Any]] = []
    for pr in eligible:
        overlaps = sum(1 for path in set(pr.files) if file_counts[path] > 1)
        overlap_score = 30 if overlaps == 0 else max(-30, -10 * overlaps)

        size = _pick_size(pr.labels)
        size_score = _SIZE_SCORES.get(size, 0)

        risk = _pick_risk(pr.labels)
        deep_dive = risk == HIGH_TIER or DEEP_DIVE_LABEL in pr.labels
        priority_bonus = 25 if "priority/high" in pr.labels else 0
        risk_score = 15 if risk == LOW_TIER else (5 if risk == MEDIUM_TIER else 10)

        age_days = max(0, int((now - pr.updated_at).total_seconds() // 86400))
        age_score = min(15, age_days)

        behind_penalty = -5 if pr.merge_state == "BEHIND" else 0
        total_score = (
            overlap_score + size_score + priority_bonus + risk_score + age_score + behind_penalty
        )

        vendor = classify_provenance(
            pr_user_login=pr.author_login,
            pr_user_type=pr.author_type,
            branch=pr.head_ref,
            commit_identities=[],
        )
        match = AGENT_METADATA_PATTERN.search(pr.body)
        meta: dict[str, Any] = {}
        if match:
            try:
                parsed = json.loads(match.group(1))
                if isinstance(parsed, dict):
                    meta = parsed
            except ValueError:
                pass

        reasons = [
            "Clean & green" if pr.merge_state == "CLEAN" else "Behind main (1-click update)",
            size,
            f"{overlaps} file overlap{'s' if overlaps != 1 else ''} with other ready PRs",
        ]
        if deep_dive:
            reasons.append("Deep Dive required")
        if age_days > 0:
            reasons.append(f"waiting {age_days}d")

        scored.append(
            {
                "action_type": "pr_review",
                "number": pr.number,
                "title": pr.title,
                "url": pr.url,
                "author": pr.author_login,
                "vendor": vendor,
                "size": size,
                "risk_tier": risk,
                "deep_dive": deep_dive,
                "merge_state": pr.merge_state,
                "needs_branch_update": pr.merge_state == "BEHIND",
                "ci_status": pr.ci_status,
                "overlap_count": overlaps,
                "score": total_score,
                "why_now": ", ".join(reasons),
                "reported_cost_usd": meta.get("cost_usd"),
            }
        )

    scored.sort(key=lambda item: (-item["score"], item["number"]))
    return scored


def find_stale_claims(
    issues: list[dict[str, Any]],
    open_pr_bodies: list[str],
    now: datetime,
    repo: str | None = None,
) -> list[dict[str, Any]]:
    """Surface status/in-progress issues >24h old with no matching open PR."""
    repo_slug = repo or "alehar9320/agentic-odi"
    stale: list[dict[str, Any]] = []
    joined_bodies = "\n".join(open_pr_bodies)
    referenced = {int(m) for m in _ISSUE_REF_RE.findall(joined_bodies)}
    for issue in issues:
        if not isinstance(issue, dict):
            continue
        number = int(issue.get("number", 0))
        updated_at = _ts(str(issue.get("updatedAt") or "1970-01-01T00:00:00Z"))
        if now - updated_at <= STALE_CLAIM_AGE:
            continue
        if number in referenced:
            continue
        age_hours = int((now - updated_at).total_seconds() // 3600)
        stale.append(
            {
                "action_type": "stale_claim",
                "number": number,
                "title": str(issue.get("title") or ""),
                "url": f"https://github.com/{repo_slug}/issues/{number}",
                "score": 40,
                "why_now": f"Claimed >{age_hours}h ago with no open PR — release or reassign",
            }
        )
    return stale


def compute_velocity(merged_prs: list[dict[str, Any]], now: datetime) -> dict[str, Any]:
    """Compute 7d and 30d velocity & honest per-vendor cost telemetry."""

    def _window(days: int) -> dict[str, Any]:
        cutoff = now - timedelta(days=days)
        rows = []
        for pr in merged_prs:
            if not isinstance(pr, dict) or not pr.get("mergedAt"):
                continue
            merged_at = _ts(str(pr["mergedAt"]))
            # The window is [now - days, now]: a future-dated merge (clock
            # skew or malformed payload) is not yet velocity, however real
            # it will become when time catches up.
            if cutoff <= merged_at <= now:
                rows.append((pr, merged_at))

        durations: list[float] = []
        by_vendor: Counter[str] = Counter()
        reported_costs: list[float] = []
        for pr, merged_at in rows:
            created_at = _ts(str(pr.get("createdAt") or pr["mergedAt"]))
            durations.append(max(0.0, (merged_at - created_at).total_seconds() / 3600.0))
            author_value = pr.get("author")
            author_obj = author_value if isinstance(author_value, dict) else {}
            vendor = classify_provenance(
                pr_user_login=str(author_obj.get("login") or ""),
                pr_user_type=_author_type(author_obj),
                branch=str(pr.get("headRefName") or ""),
                commit_identities=[],
            )
            by_vendor[vendor] += 1
            match = AGENT_METADATA_PATTERN.search(str(pr.get("body") or ""))
            if match:
                try:
                    meta = json.loads(match.group(1))
                    if isinstance(meta, dict):
                        cost = meta.get("cost_usd")
                        # Self-reported telemetry: a bool is not a number, and
                        # negative/non-finite values are malformed, not spend.
                        if (
                            isinstance(cost, (int, float))
                            and not isinstance(cost, bool)
                            and math.isfinite(cost)
                            and cost >= 0
                        ):
                            reported_costs.append(float(cost))
                except ValueError:
                    pass

        return {
            "prs_merged": len(rows),
            "median_hours_to_merge": round(median(durations), 1) if durations else None,
            "by_vendor": dict(by_vendor),
            "reported_cost_usd": round(sum(reported_costs), 2) if reported_costs else None,
        }

    return {"7d": _window(7), "30d": _window(30)}


def build_factory_queue(
    *,
    raw_open_prs: object,
    merged_numbers: frozenset[int],
    merged_prs: list[dict[str, Any]] | None = None,
    in_progress_issues: list[dict[str, Any]] | None = None,
    now: datetime | None = None,
    repo: str | None = None,
) -> dict[str, Any]:
    """Assemble the complete ``factory-queue-v1`` payload."""
    now = now or datetime.now(timezone.utc)
    candidates = parse_candidates(raw_open_prs, repo=repo)
    pr_actions = rank_pr_actions(candidates, now=now)
    stale_actions = find_stale_claims(
        in_progress_issues or [],
        [c.body for c in candidates],
        now=now,
        repo=repo,
    )
    all_actions = sorted(pr_actions + stale_actions, key=lambda x: (-x["score"], x["number"]))

    # Bucket summary reusing pr_sweep.bucket
    sweep_prs = parse_payload(raw_open_prs)
    ctx = SweepContext(
        now=now,
        open_heads=frozenset(p.head_ref for p in sweep_prs if p.head_ref),
        merged_numbers=merged_numbers,
    )
    bucket_counts: Counter[str] = Counter()
    for p in sweep_prs:
        bucket_counts[sweep_bucket(p, ctx)] += 1
    bucket_counts["needs-rebase"] = sum(
        1 for c in candidates if c.merge_state in {"DIRTY", "BEHIND"}
    )

    return {
        "schema_version": SCHEMA_VERSION,
        "generated_at": now.isoformat(),
        "repo": repo or "alehar9320/agentic-odi",
        "total_open_prs": len(candidates),
        "top_3": all_actions[:3],
        "more": all_actions[3:],
        "buckets": dict(bucket_counts),
        "velocity": compute_velocity(merged_prs or [], now=now),
    }


def _fetch_live_issues(repo: str | None) -> list[dict[str, Any]]:
    cmd = [
        "gh",
        "issue",
        "list",
        "--state",
        "open",
        "--label",
        "status/in-progress",
        "--limit",
        "200",
        "--json",
        "number,title,updatedAt",
    ]
    if repo:
        cmd += ["--repo", repo]
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)  # nosec B603 - fixed argv, no shell, literal executable
    if res.returncode != 0:
        return []
    data = json.loads(res.stdout or "[]")
    return data if isinstance(data, list) else []


def _fetch_live_merged(repo: str | None) -> list[dict[str, Any]]:
    cmd = [
        "gh",
        "pr",
        "list",
        "--state",
        "merged",
        "--limit",
        "200",
        "--json",
        "number,createdAt,mergedAt,headRefName,author,body",
    ]
    if repo:
        cmd += ["--repo", repo]
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)  # nosec B603 - fixed argv, no shell, literal executable
    if res.returncode != 0:
        return []
    data = json.loads(res.stdout or "[]")
    return data if isinstance(data, list) else []


def _fetch_live_open_prs(
    repo: str | None, limit: int = 200, enrich_limit: int = 20
) -> list[dict[str, Any]]:
    """Two-stage live fetch: lightweight bulk list, then bounded enrichment for eligible PRs."""
    bulk_fields = "number,title,createdAt,updatedAt,isDraft,mergeable,mergeStateStatus,baseRefName,headRefName,body,labels,reviewDecision,author"
    cmd = ["gh", "pr", "list", "--state", "open", "--limit", str(limit), "--json", bulk_fields]
    if repo:
        cmd += ["--repo", repo]
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)  # nosec B603 - fixed argv, no shell, literal executable
    if res.returncode != 0:
        raise RuntimeError(f"gh pr list failed: {res.stderr.strip()}")
    items: list[dict[str, Any]] = json.loads(res.stdout or "[]")

    enriched = 0
    for item in items:
        if enriched >= enrich_limit:
            break
        if item.get("isDraft"):
            continue
        if str(item.get("mergeStateStatus") or "").upper() not in {"CLEAN", "BEHIND"}:
            continue
        labels = {
            str(lbl["name"])
            for lbl in (item.get("labels") or [])
            if isinstance(lbl, dict) and lbl.get("name")
        }
        if not (
            labels
            & {
                GATE_LABEL,
                HUMAN_LABEL,
                MEDIUM_TIER,
                HIGH_TIER,
                DEEP_DIVE_LABEL,
                "needs human review",
            }
        ):
            continue
        view_cmd = ["gh", "pr", "view", str(item["number"]), "--json", "files,statusCheckRollup"]
        if repo:
            view_cmd += ["--repo", repo]
        view_res = subprocess.run(view_cmd, capture_output=True, text=True, check=False)  # nosec B603 - fixed argv, no shell, literal executable
        if view_res.returncode == 0 and view_res.stdout:
            extra = json.loads(view_res.stdout)
            if isinstance(extra, dict):
                item["files"] = extra.get("files") or []
                item["statusCheckRollup"] = extra.get("statusCheckRollup") or []
        enriched += 1
    return items


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Build factory-queue-v1 JSON from open PRs.")
    parser.add_argument("--live", action="store_true", help="fetch live data via gh")
    parser.add_argument("--repo", help="owner/repo override")
    parser.add_argument("--limit", type=int, default=200, help="max open PRs to fetch under --live")
    parser.add_argument(
        "--enrich-limit", type=int, default=20, help="max eligible PRs to enrich with files/CI"
    )
    parser.add_argument("--fixtures", type=Path, default=DEFAULT_FIXTURES)
    parser.add_argument("--out", type=Path, help="write JSON to path instead of stdout")
    args = parser.parse_args(argv)

    raw_open: object
    if args.live:
        raw_open = _fetch_live_open_prs(args.repo, limit=args.limit, enrich_limit=args.enrich_limit)
        merged_nums = fetch_merged_numbers(args.repo)
        merged_prs = _fetch_live_merged(args.repo)
        issues = _fetch_live_issues(args.repo)
    else:
        raw_open = load_fixtures(args.fixtures)
        merged_nums = load_merged_numbers(args.fixtures)
        merged_prs = []
        issues = []

    payload = build_factory_queue(
        raw_open_prs=raw_open,
        merged_numbers=merged_nums,
        merged_prs=merged_prs,
        in_progress_issues=issues,
        repo=args.repo,
    )
    rendered = json.dumps(payload, indent=2)
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(rendered + "\n", encoding="utf-8")
    else:
        print(rendered)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
