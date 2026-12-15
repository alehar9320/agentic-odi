#!/usr/bin/env python3
"""Export golden fixtures from ``packages/core`` for the Studio's TypeScript ports.

The browser is a second implementation of parts of the domain. Each port reads a
JSON fixture generated from the Python module it mirrors, so the two cannot
drift silently (issue #1087). Run from anywhere:

    uv run python scripts/export_domain_fixtures.py schedule [--check]

``--check`` fails when the committed fixture is not what the core module
produces; the drift test in ``tests/scripts/test_export_domain_fixtures.py``
runs it in CI.
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from agentic_odi_core.schedule import compute_next_run

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "packages" / "core" / "tests" / "fixtures"

# A fixed clock keeps the fixture reproducible: every timestamp below is
# derived from it, never from the wall clock.
NOW = datetime(2026, 3, 1, 12, 0, tzinfo=timezone.utc)


def _iso(dt: datetime | None) -> str | None:
    return None if dt is None else dt.astimezone(timezone.utc).isoformat()


def _item(
    item_id: str,
    expression: str,
    *,
    status: str = "scheduled",
    next_run_at: datetime | None = None,
    last_run_at: datetime | None = None,
    name: str = "",
) -> dict[str, Any]:
    return {
        "id": item_id,
        "name": name or item_id,
        "schedule_expression": expression,
        "status": status,
        "next_run_at": _iso(next_run_at),
        "last_run_at": _iso(last_run_at),
    }


def _scheduled_next_run(expression: str, at: datetime) -> datetime:
    """What the sidecar stores as ``next_run_at`` when the item is created."""
    return compute_next_run(expression, now=at)


def schedule_fixture() -> dict[str, Any]:
    """Cases the browser's ``dueRuns``/``nextRun`` must reproduce exactly."""
    cases: list[dict[str, Any]] = []

    hourly = "0 * * * *"
    daily = "@daily"

    # Never run, not yet due: created one minute ago, next run is in the future.
    created = NOW - timedelta(minutes=1)
    cases.append(
        {
            "name": "never run, not yet due",
            "items": [
                _item(
                    "not-due",
                    hourly,
                    next_run_at=_scheduled_next_run(hourly, created),
                    name="Hourly digest",
                )
            ],
        }
    )

    # Never run, due: created two hours ago, its next run has already passed.
    created = NOW - timedelta(hours=2)
    cases.append(
        {
            "name": "never run, due",
            "items": [
                _item(
                    "due-never-run",
                    hourly,
                    next_run_at=_scheduled_next_run(hourly, created),
                    name="Hourly digest",
                )
            ],
        }
    )

    # Ran once, due again.
    cases.append(
        {
            "name": "ran once, due again",
            "items": [
                _item(
                    "due-after-run",
                    daily,
                    next_run_at=NOW - timedelta(minutes=5),
                    last_run_at=NOW - timedelta(days=1, minutes=5),
                    name="Daily sweep",
                )
            ],
        }
    )

    # Missed several periods: due once (never N times), and the next run is
    # computed from now rather than from the missed slot.
    cases.append(
        {
            "name": "missed several periods catches up once",
            "items": [
                _item(
                    "missed-many",
                    hourly,
                    next_run_at=NOW - timedelta(hours=5),
                    last_run_at=NOW - timedelta(hours=6),
                    name="Hourly digest",
                )
            ],
        }
    )

    # Cancelled items never run, even with a next run in the past.
    cases.append(
        {
            "name": "cancelled is never due",
            "items": [
                _item(
                    "cancelled",
                    hourly,
                    status="cancelled",
                    next_run_at=NOW - timedelta(hours=1),
                    name="Cancelled digest",
                )
            ],
        }
    )

    # A completed one-shot has no next run at all.
    cases.append(
        {
            "name": "completed one-shot has no next run",
            "items": [
                _item(
                    "done",
                    _iso(NOW - timedelta(hours=1)) or "",
                    status="completed",
                    next_run_at=None,
                    last_run_at=NOW - timedelta(hours=1),
                    name="One-off check",
                )
            ],
        }
    )

    # Mixed board: only the due, non-terminal items are selected, in input order.
    cases.append(
        {
            "name": "mixed board selects only due items in input order",
            "items": [
                _item("a-cancelled", hourly, status="cancelled", next_run_at=NOW),
                _item("b-due", hourly, next_run_at=NOW - timedelta(minutes=30)),
                _item("c-future", hourly, next_run_at=NOW + timedelta(minutes=30)),
                _item("d-due-relative", "+1h", next_run_at=NOW - timedelta(minutes=1)),
                _item("e-failed", hourly, status="failed", next_run_at=NOW - timedelta(minutes=1)),
            ],
        }
    )

    # An item the sidecar never stamped with `next_run_at` falls back to the
    # expression judged against its last run — core's `is_due`.
    cases.append(
        {
            "name": "no stamped next run falls back to the expression",
            "items": [
                _item("unstamped-relative-due", "+1h", last_run_at=NOW - timedelta(hours=2)),
                _item("unstamped-cron-not-due", hourly, last_run_at=NOW),
                _item("unstamped-never-run-not-due", "+1h"),
            ],
        }
    )

    # Standard cron: N/step strides from N to the field maximum.
    cases.append(
        {
            "name": "cron step fields stride from their start",
            "items": [
                _item("step-due", "5/15 * * * *", next_run_at=NOW - timedelta(hours=1)),
                _item("range-step-due", "5-50/15 * * * *", next_run_at=NOW - timedelta(hours=1)),
                _item("step-not-due", "*/15 * * * *", next_run_at=NOW + timedelta(minutes=5)),
            ],
        }
    )

    # ISO-shaped strings that do not parse are refused, not treated as cron.
    cases.append(
        {
            "name": "invalid ISO timestamps are refused",
            "items": [
                _item("bad-iso-date", "2026-13-45"),
                _item("bad-iso-time", "2026-13-45T99:99:99"),
                _item("bad-iso-word", "not-a-dateTfoo"),
            ],
        }
    )

    # A past one-shot cannot be rescheduled.
    cases.append(
        {
            "name": "past ISO one-shot is refused",
            "items": [_item("past-iso", "2026-02-01T00:00:00Z")],
        }
    )

    # Future ISO timestamps are one-shots; date-only and basic forms are UTC.
    cases.append(
        {
            "name": "future ISO date-only is a one-shot",
            "items": [
                _item("future-date", "2026-06-01"),
                _item("future-basic-date", "20260601"),
                _item("future-basic-time", "20260601T100000"),
                _item("future-offset", "2026-06-01T10:00:00+02"),
            ],
        }
    )

    # Relative delays that overflow Python's datetime are refused; a large but
    # valid delay still computes.
    cases.append(
        {
            "name": "relative overflow is refused and large valid delays compute",
            "items": [
                _item("overflow-component", "+999999999999d"),
                _item("overflow-sum", "+500000000d500000000d"),
                _item("overflow-datetime", "+10000000d"),
                _item("large-valid", "+10000000000s"),
            ],
        }
    )

    for case in cases:
        now = NOW
        due_ids = [item["id"] for item in case["items"] if _is_due(item, now)]
        case["now"] = _iso(now)
        case["expected_due_ids"] = due_ids
        case["expected_next_run"] = {
            item["id"]: _iso(_next_run(item, now)) for item in case["items"]
        }
        # Reorder for a stable, readable fixture.
        case["items"] = [
            {
                "id": item["id"],
                "name": item["name"],
                "schedule_expression": item["schedule_expression"],
                "status": item["status"],
                "next_run_at": item["next_run_at"],
                "last_run_at": item["last_run_at"],
            }
            for item in case["items"]
        ]

    return {
        "generated_by": "scripts/export_domain_fixtures.py schedule",
        "core_module": "agentic_odi_core.schedule",
        "note": (
            "Golden cases for apps/studio/src/domain/schedule.ts. Regenerate with "
            "`uv run python scripts/export_domain_fixtures.py schedule`; never hand-edit."
        ),
        "cases": cases,
    }


TERMINAL_STATUSES = frozenset({"completed", "failed", "cancelled"})


def _parse(ts: str | None) -> datetime | None:
    if ts is None:
        return None
    dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _is_due(item: dict[str, Any], now: datetime) -> bool:
    """Mirror of the rule the browser port implements.

    A terminal item never runs. A non-terminal item is due when its stored
    ``next_run_at`` is at or before ``now``; without one, the expression decides
    against the last run.
    """
    if item["status"] in TERMINAL_STATUSES:
        return False
    next_run = _parse(item["next_run_at"])
    if next_run is not None:
        return next_run <= now
    from agentic_odi_core.schedule import is_due

    return is_due(item["schedule_expression"], last_run=_parse(item["last_run_at"]), now=now)


def _next_run(item: dict[str, Any], now: datetime) -> datetime | None:
    """The run after one that happens at ``now``; ``None`` when there is none."""
    if item["status"] in TERMINAL_STATUSES:
        return None
    try:
        return compute_next_run(item["schedule_expression"], now=now)
    except ValueError:
        return None


def render_schedule() -> str:
    return json.dumps(schedule_fixture(), indent=2, sort_keys=False) + "\n"


GENERATORS = {"schedule": ("schedule.json", render_schedule)}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("domain", choices=sorted(GENERATORS))
    parser.add_argument(
        "--check",
        action="store_true",
        help="Fail when the committed fixture is not what core produces.",
    )
    args = parser.parse_args(argv)

    filename, render = GENERATORS[args.domain]
    target = FIXTURES / filename
    generated = render()

    if args.check:
        current = target.read_text(encoding="utf-8") if target.exists() else ""
        if current != generated:
            print(
                f"{target.relative_to(ROOT)} is stale; run "
                f"`uv run python scripts/export_domain_fixtures.py {args.domain}`",
                file=sys.stderr,
            )
            return 1
        return 0

    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(generated, encoding="utf-8")
    print(f"wrote {target.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
