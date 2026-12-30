"""Bucket the open pull request queue, read-only, so it can be worked.

The drain of the open queue (#1040) is 192 pull requests of judgement calls.
Today there is no single view of them, so every pass re-derives the same state
by hand and the result is unauditable. This prints that view: every open pull
request, placed in exactly one bucket, with the facts a disposition needs.

It is a report. It never merges, closes, comments on, or labels anything -- a
tool that mutates the queue cannot be re-run safely while a human works it.

It is offline by default. With no flag it reads a fixtures file, so the unit
test never needs the network; ``--live`` is the only path that shells out to
``gh``, which is the GitHub client the rest of ``scripts/pr_*.py`` already uses.
Under ``--live`` it makes two read-only calls: the open queue, and the merged
numbers the superseded bucket needs.

Run it locally with::

    uv run python scripts/pr_sweep.py --since 30d
    uv run python scripts/pr_sweep.py --since 30d --live --json
    uv run python scripts/pr_sweep.py --render "$RUNNER_TEMP/sweep-report.json"
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess  # nosec B404 - fixed argv, no shell (see B603 notes)
import sys
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path

from doc_churn import parse_window

ROOT = Path(__file__).resolve().parents[1]

DEFAULT_WINDOW = "30d"
DEFAULT_FIXTURES = ROOT / "tests" / "scripts" / "fixtures" / "pr_sweep" / "open_prs.json"

# A pull request with no push or comment for this long is treated as abandoned.
ABANDONED_AFTER = timedelta(days=14)

# Green: GitHub reports the branch merges cleanly into its base.
MERGEABLE = "MERGEABLE"

# The buckets, in report order. ``bucket`` returns exactly one of these.
BUCKETS = (
    "draft",
    "abandoned",
    "stacked",
    "green-superseded",
    "green-mergeable",
    "needs-review",
)

# Explicit supersession declarations only: a mere mention of a merged PR
# (follow-up, revert, dependency, changelog) is not supersession. The verb
# must bind the reference (`#N` or a `/pull/N` URL) and not be negated.
SUPERSEDED_REFERENCE = re.compile(
    r"(?i)\b(?:superseded\s+by|supersedes|replaced\s+by|replaces)\s*:?\s*"
    r"(?:#|https?://\S+?/pull/|/pull/)(\d+)(?!\w)"
)
_NEGATION_TAIL = re.compile(r"(?:\bnot\b|\bnever\b|n't)\s*$", re.IGNORECASE)


# ---------------------------------------------------------------------------
# The facts about one open pull request
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class OpenPullRequest:
    """One open pull request, as much of it as a disposition needs."""

    number: int
    title: str
    created_at: datetime
    updated_at: datetime
    is_draft: bool
    mergeable: str
    base_ref: str
    head_ref: str
    body: str
    files: tuple[str, ...]


@dataclass(frozen=True)
class SweepContext:
    """What ``bucket`` needs beyond the pull request itself.

    Kept separate so ``bucket`` stays pure: give it a pull request and a
    context, get a bucket name back. No clock, no files, no network.
    """

    now: datetime
    open_heads: frozenset[str] = frozenset()
    merged_numbers: frozenset[int] = frozenset()
    abandoned_after: timedelta = ABANDONED_AFTER


# ---------------------------------------------------------------------------
# Parsing
# ---------------------------------------------------------------------------


def _parse_time(value: object) -> datetime | None:
    """Parse an ISO-8601 timestamp, tolerating the trailing ``Z`` gh emits.

    ``datetime.fromisoformat`` only accepts a ``Z`` suffix from Python 3.11, and
    this package supports 3.10, so the suffix is normalised by hand.
    """
    if not isinstance(value, str) or not value:
        return None
    text = value[:-1] + "+00:00" if value.endswith("Z") else value
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed


def _file_paths(value: object) -> tuple[str, ...]:
    """The paths a pull request touches, from gh's ``files`` array."""
    if not isinstance(value, list):
        return ()
    paths: list[str] = []
    for entry in value:
        if isinstance(entry, dict) and isinstance(entry.get("path"), str):
            paths.append(entry["path"])
    return tuple(paths)


def _text(row: Mapping[str, object], key: str) -> str:
    """A string field from a ``gh`` row, empty when absent or mistyped."""
    value = row.get(key)
    return value if isinstance(value, str) else ""


def parse_payload(payload: object) -> list[OpenPullRequest]:
    """Read a ``gh pr list`` payload into pull requests.

    Malformed rows are skipped rather than fatal: the report is a convenience,
    and one odd row should not hide the rest of the queue.
    """
    if not isinstance(payload, list):
        raise ValueError("expected a JSON array of pull requests")

    pull_requests: list[OpenPullRequest] = []
    for row in payload:
        if not isinstance(row, dict):
            continue
        number = row.get("number")
        created_at = _parse_time(row.get("createdAt"))
        updated_at = _parse_time(row.get("updatedAt"))
        if not isinstance(number, int) or created_at is None or updated_at is None:
            continue
        pull_requests.append(
            OpenPullRequest(
                number=number,
                title=_text(row, "title"),
                created_at=created_at,
                updated_at=updated_at,
                is_draft=bool(row.get("isDraft", False)),
                mergeable=_text(row, "mergeable"),
                base_ref=_text(row, "baseRefName"),
                head_ref=_text(row, "headRefName"),
                body=_text(row, "body"),
                files=_file_paths(row.get("files")),
            )
        )
    return pull_requests


def load_fixtures(path: Path) -> object:
    """Read the offline fixtures file, a saved ``gh pr list`` payload."""
    with path.open(encoding="utf-8") as handle:
        return json.load(handle)


def load_merged_numbers(fixtures_path: Path) -> frozenset[int]:
    """The merged numbers, from the sibling ``merged_prs.json`` if it is there.

    Offline, the superseded bucket needs to know which numbers have merged, and
    the open payload cannot say. The sibling file sits beside ``open_prs.json``;
    when it is absent the set is empty and no pull request is called superseded,
    which is the safe default (better to under-report than to close a live PR).
    """
    merged_path = fixtures_path.parent / "merged_prs.json"
    if not merged_path.exists():
        return frozenset()
    payload = load_fixtures(merged_path)
    if not isinstance(payload, list):
        raise ValueError("expected a JSON array of merged pull requests")
    return frozenset(
        row["number"]
        for row in payload
        if isinstance(row, dict) and isinstance(row.get("number"), int)
    )


def fetch_live(repo: str | None) -> object:
    """Ask ``gh`` for the open pull requests.

    ``headRefName`` and ``body`` are requested beside the fields a table needs
    because the stacked and superseded buckets are decided from them: stacked
    is "base branch is another open pull request's head", superseded is "the
    body names a merged pull request".
    """
    command = [
        "gh",
        "pr",
        "list",
        "--state",
        "open",
        "--limit",
        "1000",
        "--json",
        "number,title,createdAt,updatedAt,isDraft,mergeable,baseRefName,headRefName,body,files",
    ]
    if repo:
        command += ["--repo", repo]
    result = subprocess.run(command, capture_output=True, text=True, check=False)  # nosec B603 - fixed argv, no shell
    if result.returncode != 0:
        raise RuntimeError(f"gh pr list failed: {result.stderr.strip()}")
    return json.loads(result.stdout or "[]")


def fetch_merged_numbers(repo: str | None) -> frozenset[int]:
    """The numbers of merged pull requests, so the superseded bucket can fire.

    The open payload alone cannot say which numbers have merged; this is the
    second and last ``gh`` call, made only under ``--live``.
    """
    command = ["gh", "pr", "list", "--state", "merged", "--limit", "1000", "--json", "number"]
    if repo:
        command += ["--repo", repo]
    result = subprocess.run(command, capture_output=True, text=True, check=False)  # nosec B603 - fixed argv, no shell
    if result.returncode != 0:
        raise RuntimeError(f"gh pr list --state merged failed: {result.stderr.strip()}")
    payload = json.loads(result.stdout or "[]")
    if not isinstance(payload, list):
        raise ValueError("expected a JSON array of merged pull requests")
    return frozenset(
        row["number"]
        for row in payload
        if isinstance(row, dict) and isinstance(row.get("number"), int)
    )


def filter_since(pull_requests: list[OpenPullRequest], cutoff: datetime) -> list[OpenPullRequest]:
    """Keep the pull requests created at or after ``cutoff``."""
    return [pr for pr in pull_requests if pr.created_at >= cutoff]


# ---------------------------------------------------------------------------
# The bucket
# ---------------------------------------------------------------------------


def _is_abandoned(pr: OpenPullRequest, context: SweepContext) -> bool:
    """No push and no comment for longer than the abandonment window."""
    return context.now - pr.updated_at > context.abandoned_after


def _is_stacked(pr: OpenPullRequest, context: SweepContext) -> bool:
    """The base branch is another open pull request's head."""
    return pr.base_ref != pr.head_ref and pr.base_ref in context.open_heads


def _superseded_numbers(body: str) -> list[int]:
    """Numbers an explicit, non-negated supersession declaration binds."""
    numbers: list[int] = []
    for match in SUPERSEDED_REFERENCE.finditer(body):
        prefix = body[max(0, match.start() - 24) : match.start()]
        if _NEGATION_TAIL.search(prefix):
            continue
        numbers.append(int(match.group(1)))
    return numbers


def _is_superseded(pr: OpenPullRequest, context: SweepContext) -> bool:
    """The body explicitly declares this PR superseded by a merged PR."""
    return any(n in context.merged_numbers for n in _superseded_numbers(pr.body))


def bucket(pr: OpenPullRequest, context: SweepContext) -> str:
    """The single bucket this pull request belongs to.

    Precedence, first match wins, so the disposition that needs no judgement
    outranks the ones that do:

    * ``draft`` -- an open draft is not yet a review candidate.
    * ``abandoned`` -- no activity past the window; close or revive.
    * ``stacked`` -- the base is another open pull request's head; merge
      root-first, or re-cut. This outranks the superseded check, matching the
      stacked-chain runbook in #1040.
    * ``green-superseded`` -- the body names a merged pull request; close it.
    * ``green-mergeable`` -- green and nothing above applies; merge it.
    * ``needs-review`` -- everything else, e.g. a conflict, or ``UNKNOWN``.
    """
    if pr.is_draft:
        return "draft"
    if _is_abandoned(pr, context):
        return "abandoned"
    if _is_stacked(pr, context):
        return "stacked"
    if _is_superseded(pr, context):
        return "green-superseded"
    if pr.mergeable == MERGEABLE:
        return "green-mergeable"
    return "needs-review"


def bucket_all(
    pull_requests: list[OpenPullRequest], context: SweepContext
) -> dict[str, list[OpenPullRequest]]:
    """Place every pull request in its bucket, each list ordered by number."""
    grouped: dict[str, list[OpenPullRequest]] = {name: [] for name in BUCKETS}
    for pr in pull_requests:
        grouped[bucket(pr, context)].append(pr)
    for rows in grouped.values():
        rows.sort(key=lambda pr: pr.number)
    return grouped


def context_for(
    pull_requests: list[OpenPullRequest],
    now: datetime,
    merged_numbers: frozenset[int] = frozenset(),
) -> SweepContext:
    """Build the context the buckets need from the queue itself."""
    return SweepContext(
        now=now,
        open_heads=frozenset(pr.head_ref for pr in pull_requests if pr.head_ref),
        merged_numbers=merged_numbers,
    )


# ---------------------------------------------------------------------------
# Rendering
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class TableRow:
    """The columns a rendered table needs, from the queue or a saved report."""

    number: int
    age_days: int
    is_draft: bool
    mergeable: str
    last_push: str
    files_touched: int


def _table_row(pr: OpenPullRequest, now: datetime) -> TableRow:
    return TableRow(
        number=pr.number,
        age_days=max((now - pr.created_at).days, 0),
        is_draft=pr.is_draft,
        mergeable=pr.mergeable or "UNKNOWN",
        last_push=pr.updated_at.date().isoformat(),
        files_touched=len(pr.files),
    )


def _render_rows(name: str, rows: list[TableRow]) -> str:
    """One bucket as the table a person reads."""
    lines = [f"## {name} ({len(rows)})", ""]
    if not rows:
        lines.append("_none_")
        return "\n".join(lines)
    lines.append("| PR | Age | Draft | Mergeable | Last push | Files |")
    lines.append("|---|---|---|---|---|---|")
    for row in rows:
        lines.append(
            f"| #{row.number} | {row.age_days}d | {'yes' if row.is_draft else 'no'} "
            f"| {row.mergeable} | {row.last_push} | {row.files_touched} |"
        )
    return "\n".join(lines)


def render_bucket(name: str, rows: list[OpenPullRequest], now: datetime) -> str:
    """One bucket as the table a person reads."""
    return _render_rows(name, [_table_row(pr, now) for pr in rows])


def render_table(
    grouped: dict[str, list[OpenPullRequest]], total: int, window: str, now: datetime
) -> str:
    """Every bucket, in order, with the count of open pull requests."""
    lines = [f"{total} open pull request(s) within --since {window}", ""]
    for name in BUCKETS:
        lines.append(render_bucket(name, grouped[name], now))
        lines.append("")
    return "\n".join(lines).rstrip()


def render_json(
    grouped: dict[str, list[OpenPullRequest]], total: int, window: str, now: datetime
) -> str:
    """The machine-readable report, for a caller that wants to diff two runs.

    Deliberately carries no wall-clock stamp: two runs of the same queue on the
    same day produce byte-identical output, which is what makes a diff between
    two sweeps meaningful. ``last_push`` is a date, so it is stable too.
    """
    payload = {
        "window": window,
        "total_pull_requests": total,
        "counts": {name: len(grouped[name]) for name in BUCKETS},
        "buckets": {
            name: [
                {
                    "number": pr.number,
                    "title": pr.title,
                    "age_days": max((now - pr.created_at).days, 0),
                    "is_draft": pr.is_draft,
                    "mergeable": pr.mergeable or "UNKNOWN",
                    "last_push": pr.updated_at.date().isoformat(),
                    "files_touched": len(pr.files),
                }
                for pr in grouped[name]
            ]
            for name in BUCKETS
        },
    }
    return json.dumps(payload, indent=2, sort_keys=False)


def _report_row(row: object) -> TableRow:
    """Read one bucket row out of a saved ``--json`` report."""
    if not isinstance(row, dict):
        raise ValueError("report row is not an object")
    number = row.get("number")
    age_days = row.get("age_days")
    is_draft = row.get("is_draft")
    mergeable = row.get("mergeable")
    last_push = row.get("last_push")
    files_touched = row.get("files_touched")
    if (
        not isinstance(number, int)
        or not isinstance(age_days, int)
        or not isinstance(is_draft, bool)
        or not isinstance(mergeable, str)
        or not isinstance(last_push, str)
        or not isinstance(files_touched, int)
    ):
        raise ValueError("report row is missing a table field")
    return TableRow(
        number=number,
        age_days=age_days,
        is_draft=is_draft,
        mergeable=mergeable,
        last_push=last_push,
        files_touched=files_touched,
    )


def render_report(payload: object) -> str:
    """Render a saved ``--json`` report as the same table a live run prints.

    The weekly workflow validates the report it fetched and then posts it.
    Reading the saved file back keeps the posted table the one that was
    validated: a second live read could disagree with it, or be rate-limited
    and post a failure the validated report never had.
    """
    if not isinstance(payload, dict):
        raise ValueError("expected a JSON report object")
    total = payload.get("total_pull_requests")
    window = payload.get("window")
    buckets = payload.get("buckets")
    if not isinstance(total, int) or not isinstance(window, str) or not isinstance(buckets, dict):
        raise ValueError("report is missing window, total_pull_requests, or buckets")

    lines = [f"{total} open pull request(s) within --since {window}", ""]
    for name in BUCKETS:
        rows = buckets.get(name, [])
        if not isinstance(rows, list):
            raise ValueError(f"report bucket {name!r} is not a list")
        lines.append(_render_rows(name, [_report_row(row) for row in rows]))
        lines.append("")
    return "\n".join(lines).rstrip()


# ---------------------------------------------------------------------------
# The command line
# ---------------------------------------------------------------------------


def _now() -> datetime:
    """The wall clock, in one place so a test can pin it.

    The buckets age pull requests against ``timedelta`` windows, so a suite that
    called ``datetime.now()`` directly would start failing on its own once the
    fixtures grew past the abandonment window.
    """
    return datetime.now(timezone.utc)


def main(argv: list[str] | None = None, now: datetime | None = None) -> int:
    """Sweep the queue; ``now`` is injected so tests stay clock-stable."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--since",
        default=DEFAULT_WINDOW,
        metavar="Nd",
        help=f"window of creation dates to report over, e.g. 30d (default: {DEFAULT_WINDOW})",
    )
    parser.add_argument(
        "--live",
        action="store_true",
        help="read the real queue with gh instead of the offline fixtures file",
    )
    parser.add_argument(
        "--repo",
        help="owner/repo for --live; defaults to the checkout's remote",
    )
    parser.add_argument(
        "--fixtures",
        type=Path,
        default=DEFAULT_FIXTURES,
        help="fixtures file for the offline default",
    )
    parser.add_argument("--json", action="store_true", help="print the report as JSON")
    parser.add_argument(
        "--render",
        type=Path,
        metavar="PATH",
        help="print the markdown table from a saved --json report instead of sweeping",
    )
    args = parser.parse_args(argv)

    if args.render:
        try:
            payload = json.loads(args.render.read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            print(f"could not read the saved report: {error}", file=sys.stderr)
            return 1
        try:
            print(render_report(payload))
        except ValueError as error:
            print(f"could not render the saved report: {error}", file=sys.stderr)
            return 1
        return 0

    try:
        window = parse_window(args.since)
    except ValueError as error:
        print(f"invalid --since: {error}", file=sys.stderr)
        return 2

    now = now or _now()
    try:
        if args.live:
            payload = fetch_live(args.repo)
            merged_numbers = fetch_merged_numbers(args.repo)
        else:
            payload = load_fixtures(args.fixtures)
            merged_numbers = load_merged_numbers(args.fixtures)
    except (OSError, ValueError, RuntimeError, json.JSONDecodeError) as error:
        print(f"could not read open pull requests: {error}", file=sys.stderr)
        return 1

    try:
        pull_requests = filter_since(parse_payload(payload), now - window)
    except ValueError as error:
        print(f"could not read open pull requests: {error}", file=sys.stderr)
        return 1

    grouped = bucket_all(pull_requests, context_for(pull_requests, now, merged_numbers))
    if args.json:
        print(render_json(grouped, len(pull_requests), args.since, now))
    else:
        print(render_table(grouped, len(pull_requests), args.since, now))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
