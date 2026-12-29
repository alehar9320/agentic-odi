#!/usr/bin/env python3
"""Generate the golden fixtures that pin the browser ports of core behaviour.

The Studio runs without a sidecar, so its TypeScript reimplementation of a core
operation has to produce what the Python service produces. Each fixture here is
produced by *running* that service, never by typing expected values by hand (see
#1087), and ``tests/scripts/test_export_domain_fixtures.py`` fails when a
committed fixture drifts from a regeneration.

Usage::

    uv run python scripts/export_domain_fixtures.py promote [--check]
    uv run python scripts/export_domain_fixtures.py schedule [--check]

``--check`` fails when the committed fixture is not what the core service
produces; the drift test in ``tests/scripts/test_export_domain_fixtures.py``
runs it in CI. Later web-first slices (#1290 signals, #1296 schedule) add a
``GENERATORS`` entry to this same script rather than a second generator.
"""

from __future__ import annotations

import argparse
import json
import logging
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from agentic_odi_core.models import Job, Outcome, Step
from agentic_odi_core.repository import InMemoryRepository
from agentic_odi_core.schedule import compute_next_run
from agentic_odi_core.segmentation import OutcomeClusterStrategy
from agentic_odi_core.services import ODIService
from agentic_odi_core.strategy import propose_strategy

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "packages" / "core" / "tests" / "fixtures"

log = logging.getLogger(__name__)

JOB_NAME = "Renewals are manual"
STATEMENT = "Minimize the time to complete a renewal when the contract ends"
QUOTE = "Renewals take three days and we lose deals."
QUOTE_CONTINUED = "Manual renewals\nOur rep rebuilds the same sheet every week."

# A fixed clock keeps the schedule fixture reproducible: every timestamp below is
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

    # Vixie cron ORs day-of-month and day-of-week when neither field starts
    # with `*`: ``0 9 1 * 1`` runs on the 1st *or* any Monday. From the 1st at
    # noon the next match is the following Monday, not the 1st of April.
    cases.append(
        {
            "name": "day-of-month and day-of-week are ORed when neither is a star",
            "items": [_item("dom-or-dow", "0 9 1 * 1")],
        }
    )

    # Feb 29 recurs every four years, eight across a non-leap century year, so
    # the horizon must reach past a single year instead of giving up.
    cases.append(
        {
            "name": "a leap-day expression schedules beyond a one-year horizon",
            "items": [_item("leap-day", "0 0 29 2 *")],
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


def _service() -> tuple[ODIService, str]:
    service = ODIService(InMemoryRepository())
    job = service.add_job(JOB_NAME)
    return service, job.id


def _evidence(service: ODIService, job_id: str | None, spec: dict[str, Any]) -> str:
    evidence = service.add_evidence(
        source_name=spec.get("source_name", "interview-1"),
        source_kind=spec.get("source_kind", "interview"),
        name=spec.get("name", ""),
        content=spec.get("content", ""),
        job_id=job_id,
        confidence=spec.get("confidence", "claimed"),
    )
    return evidence.id


def _job_result(job: Job) -> dict[str, Any]:
    return {"kind": "job", "label": job.name, "description": job.description}


def _outcome_result(outcome: Outcome) -> dict[str, Any]:
    return {
        "kind": "outcome",
        "statement": outcome.statement,
        "importance": outcome.importance,
        "satisfaction": outcome.satisfaction,
        "opportunity_score": outcome.opportunity_score,
        "step_id": outcome.step_id,
    }


def _promote_case(service: ODIService, job_id: str | None, case: dict[str, Any]) -> dict[str, Any]:
    evidence_id = _evidence(service, job_id, case["evidence"])
    payload = dict(case["payload"])
    try:
        promoted = service.promote_evidence(evidence_id, **payload)
        result = (
            _outcome_result(promoted) if isinstance(promoted, Outcome) else _job_result(promoted)
        )
        if case.get("repeat"):
            again = service.promote_evidence(evidence_id, **payload)
            result["same_outcome"] = again.id == promoted.id
            result["outcome_count"] = len(service.repo.get_outcomes(case["job_id"]))
    except Exception as exc:  # noqa: BLE001 - the fixture records the refusal
        log.debug("promote fixture case %s refused: %s", case["case"], type(exc).__name__)
        result = {"error": type(exc).__name__, "message": str(exc)}
    return result


def build_promote_fixture() -> list[dict[str, Any]]:
    """Replay every promote case through the service and record what it did."""
    cases: list[dict[str, Any]] = [
        {
            "case": "job_from_payload_name",
            "evidence": {"name": "Renewals are manual", "content": QUOTE_CONTINUED},
            "payload": {"target": "job", "name": "Manual renewals"},
        },
        {
            "case": "job_from_content_first_line",
            "evidence": {"name": "   ", "content": QUOTE_CONTINUED},
            "payload": {"target": "job"},
        },
        {
            "case": "job_from_evidence_name",
            "evidence": {"name": "  Rep rebuilds the sheet  ", "content": QUOTE},
            "payload": {"target": "job"},
        },
        {
            "case": "job_without_name_or_content",
            "evidence": {"name": "", "content": "   \n  "},
            "payload": {"target": "job"},
        },
        {
            "case": "outcome_claimed_confidence",
            "evidence": {"name": STATEMENT, "content": QUOTE, "confidence": "claimed"},
            "payload": {"target": "outcome", "importance": 8.0, "satisfaction": 3.0},
        },
        {
            "case": "outcome_claimed_floor_inputs",
            "evidence": {"name": STATEMENT, "content": QUOTE, "confidence": "claimed"},
            "payload": {"target": "outcome", "importance": 0.2, "satisfaction": 0.2},
        },
        {
            "case": "outcome_verified_confidence",
            "evidence": {"name": STATEMENT, "content": QUOTE, "confidence": "verified"},
            "payload": {"target": "outcome", "importance": 8.0, "satisfaction": 3.0},
        },
        {
            "case": "outcome_statement_overrides_evidence_name",
            "evidence": {"name": STATEMENT, "content": QUOTE, "confidence": "verified"},
            "payload": {
                "target": "outcome",
                "statement": "Maximize the number of renewals completed when the contract ends",
                "importance": 9.0,
                "satisfaction": 4.0,
            },
        },
        {
            "case": "outcome_missing_scores",
            "evidence": {"name": STATEMENT, "content": QUOTE},
            "payload": {"target": "outcome", "importance": 8.0},
        },
        {
            "case": "outcome_missing_job",
            "evidence": {"name": STATEMENT, "content": QUOTE},
            "payload": {"target": "outcome", "importance": 8.0, "satisfaction": 3.0},
            "detach_job": True,
        },
        {
            "case": "outcome_repeat_promote_returns_existing",
            "evidence": {"name": STATEMENT, "content": QUOTE, "confidence": "verified"},
            "payload": {"target": "outcome", "importance": 8.0, "satisfaction": 3.0},
            "repeat": True,
        },
        {
            "case": "outcome_force_creates_second",
            "evidence": {"name": STATEMENT, "content": QUOTE, "confidence": "verified"},
            "payload": {"target": "outcome", "importance": 8.0, "satisfaction": 3.0, "force": True},
            "repeat": True,
        },
        {
            "case": "unknown_target_is_refused",
            "evidence": {"name": STATEMENT, "content": QUOTE},
            "payload": {"target": "segment"},
        },
    ]

    fixture: list[dict[str, Any]] = []
    for case in cases:
        service, job_id = _service()
        entry = {
            "case": case["case"],
            "evidence": case["evidence"],
            "payload": case["payload"],
        }
        job_for_evidence = None if case.get("detach_job") else job_id
        entry["expected"] = _promote_case(service, job_for_evidence, {**case, "job_id": job_id})
        fixture.append(entry)
    return fixture


def render_promote() -> str:
    return json.dumps(build_promote_fixture(), indent=2, sort_keys=False) + "\n"


def _alternatives_state(service: ODIService, job_id: str, outcome_id: str) -> dict[str, Any]:
    """The inventory and its links as the browser port must report them.

    Ids are random, so the state names each alternative instead; the TypeScript
    replay compares names and values, never UUIDs.
    """
    links = service.outcome_alternatives(outcome_id)
    return {
        "alternatives": [
            {
                "name": alternative.name,
                "kind": alternative.kind,
                "notes": alternative.notes,
                "source_kind": alternative.source_kind,
            }
            for alternative in service.list_alternatives(job_id)
        ],
        "links": [
            {
                "alternative": alternative.name,
                "adequacy": link.adequacy,
                "usage_n": link.usage_n,
                "note": link.note,
            }
            for alternative, link in links
        ],
        "existing_solution": service.has_existing_solution(outcome_id),
    }


def build_alternatives_fixture() -> dict[str, Any]:
    """Replay the alternatives inventory through the service (#1289)."""
    service, job_id = _service()
    outcome = service.add_outcome(job_id, STATEMENT, importance=8.0, satisfaction=3.0)
    ids: dict[str, str] = {}

    steps: list[dict[str, Any]] = [
        {
            "case": "add_manual_spreadsheet",
            "action": {
                "type": "add",
                "name": "Renewal spreadsheet",
                "kind": "manual",
                "notes": "The rep rebuilds it every week",
                "source_kind": "customer",
            },
        },
        {
            "case": "add_product_portal",
            "action": {
                "type": "add",
                "name": "Legacy portal",
                "kind": "product",
                "source_kind": "interview",
            },
        },
        {
            "case": "add_nothing_row",
            "action": {"type": "add", "name": "Nothing today", "kind": "nothing"},
        },
        {
            "case": "link_spreadsheet",
            "action": {
                "type": "link",
                "alternative": "Renewal spreadsheet",
                "adequacy": 3.0,
                "usage_n": 5,
                "note": "Painful but familiar",
            },
        },
        {
            "case": "link_portal",
            "action": {
                "type": "link",
                "alternative": "Legacy portal",
                "adequacy": 7.0,
            },
        },
        {
            "case": "link_nothing",
            "action": {"type": "link", "alternative": "Nothing today", "adequacy": 1.0},
        },
        {
            "case": "unlink_portal",
            "action": {"type": "unlink", "alternative": "Legacy portal"},
        },
        {
            "case": "delete_spreadsheet",
            "action": {"type": "delete", "alternative": "Renewal spreadsheet"},
        },
    ]

    for step in steps:
        action = step["action"]
        if action["type"] == "add":
            added = service.add_alternative(
                job_id,
                name=action["name"],
                kind=action["kind"],
                notes=action.get("notes"),
                source_kind=action.get("source_kind", "manual"),
            )
            ids[added.name] = added.id
        elif action["type"] == "link":
            service.link_alternative(
                outcome.id,
                ids[action["alternative"]],
                adequacy=action["adequacy"],
                usage_n=action.get("usage_n"),
                note=action.get("note"),
            )
        elif action["type"] == "unlink":
            service.unlink_alternative(outcome.id, ids[action["alternative"]])
        elif action["type"] == "delete":
            service.delete_alternative(ids[action["alternative"]])
        else:  # pragma: no cover - the fixture is the only caller
            raise AssertionError(action["type"])
        step["expected"] = _alternatives_state(service, job_id, outcome.id)

    return {"job": JOB_NAME, "outcome": STATEMENT, "steps": steps}


def render_alternatives() -> str:
    return json.dumps(build_alternatives_fixture(), indent=2, sort_keys=False) + "\n"


def _outcome(
    outcome_id: str,
    job_id: str,
    step_id: str | None,
    statement: str,
    importance: float | None = None,
    satisfaction: float | None = None,
) -> Outcome:
    score = (
        importance + max(importance - satisfaction, 0.0)
        if importance is not None and satisfaction is not None
        else None
    )
    return Outcome(
        id=outcome_id,
        job_id=job_id,
        step_id=step_id,
        statement=statement,
        importance=importance,
        satisfaction=satisfaction,
        opportunity_score=score,
    )


def _canvas(jobs: list[Job], steps: list[Step], outcomes: list[Outcome]) -> dict[str, Any]:
    return {"jobs": jobs, "steps": steps, "outcomes": outcomes}


def _segment_input(job: Job) -> dict[str, Any]:
    return {"id": job.id, "name": job.name, "description": job.description}


def _step_input(step: Step) -> dict[str, Any]:
    return {"id": step.id, "job_id": step.job_id, "name": step.name, "order": step.order}


def _outcome_input(outcome: Outcome) -> dict[str, Any]:
    return {
        "id": outcome.id,
        "job_id": outcome.job_id,
        "step_id": outcome.step_id,
        "statement": outcome.statement,
        "importance": outcome.importance,
        "satisfaction": outcome.satisfaction,
        "opportunity_score": outcome.opportunity_score,
    }


def _segment_result(segment: Any) -> dict[str, Any]:
    return {
        "id": segment.id,
        "job_id": segment.job_id,
        "name": segment.name,
        "people": segment.people,
        "people_inferred": segment.people_inferred,
        "basis": segment.basis.value,
        "job_statement": segment.job_statement,
        "outcome_ids": list(segment.outcome_ids),
        "verdict": None if segment.verdict is None else segment.verdict.value,
        "rationale": segment.rationale,
        "confidence": segment.confidence,
    }


def _strategy_result(strategy: Any) -> dict[str, Any] | None:
    if strategy is None:
        return None
    return {
        "id": strategy.id,
        "kind": strategy.kind.value,
        "segment_id": strategy.segment_id,
        "basis": strategy.basis.value,
        "thesis": strategy.thesis,
        "bets": list(strategy.bets),
        "rejected": list(strategy.rejected),
    }


_TIME_RENEWAL = "the time to complete the renewal"
_ERRORS_RENEWAL = "the errors in the renewal"


def _canvases() -> list[tuple[str, dict[str, Any]]]:
    """Six canvases that together cover every branch of segmentation and strategy."""
    job = Job(
        id="job-renewals",
        name="Renewals are manual",
        description="Renew contracts without manual rework",
    )
    step_time = Step(id="step-time", job_id=job.id, name="Complete the renewal", order=1)
    step_errors = Step(id="step-errors", job_id=job.id, name="Check the renewal", order=2)
    step_prepare = Step(id="step-prepare", job_id=job.id, name="Prepare the renewal", order=3)

    return [
        ("empty", _canvas([], [], [])),
        (
            "all_unscored",
            _canvas(
                [job],
                [step_time],
                [
                    _outcome(
                        "outcome-1",
                        job.id,
                        step_time.id,
                        f"Minimize {_TIME_RENEWAL} when the contract ends",
                    ),
                    _outcome(
                        "outcome-2",
                        job.id,
                        step_time.id,
                        f"Minimize {_TIME_RENEWAL} while the team is remote",
                    ),
                ],
            ),
        ),
        (
            "one_underserved_outcome",
            _canvas(
                [job],
                [step_time],
                [
                    _outcome(
                        "outcome-1",
                        job.id,
                        step_time.id,
                        f"Minimize {_TIME_RENEWAL} when the contract ends",
                        9.0,
                        2.0,
                    ),
                    _outcome(
                        "outcome-2",
                        job.id,
                        step_time.id,
                        f"Minimize {_TIME_RENEWAL} while the team is remote",
                        6.0,
                        5.0,
                    ),
                ],
            ),
        ),
        (
            "mixed_served_and_underserved",
            _canvas(
                [job],
                [step_time, step_errors],
                [
                    _outcome(
                        "outcome-1",
                        job.id,
                        step_time.id,
                        f"Minimize {_TIME_RENEWAL} when the contract ends",
                        9.0,
                        2.0,
                    ),
                    _outcome(
                        "outcome-2",
                        job.id,
                        step_time.id,
                        f"Minimize {_TIME_RENEWAL} while the team is remote",
                        8.0,
                        1.0,
                    ),
                    _outcome(
                        "outcome-3",
                        job.id,
                        step_errors.id,
                        f"Minimize {_ERRORS_RENEWAL} when the contract ends",
                        5.0,
                        7.0,
                    ),
                    _outcome(
                        "outcome-4",
                        job.id,
                        step_errors.id,
                        f"Minimize {_ERRORS_RENEWAL} while the team is remote",
                        3.0,
                        8.0,
                    ),
                ],
            ),
        ),
        (
            "all_overserved",
            _canvas(
                [job],
                [step_time],
                [
                    _outcome(
                        "outcome-1",
                        job.id,
                        step_time.id,
                        f"Minimize {_TIME_RENEWAL} when the contract ends",
                        5.0,
                        7.0,
                    ),
                    _outcome(
                        "outcome-2",
                        job.id,
                        step_time.id,
                        f"Minimize {_TIME_RENEWAL} while the team is remote",
                        3.0,
                        8.0,
                    ),
                    _outcome(
                        "outcome-3",
                        job.id,
                        step_time.id,
                        "Minimize the time to prepare the renewal when the contract ends",
                        6.0,
                        6.0,
                    ),
                ],
            ),
        ),
        (
            "multi_step_job",
            _canvas(
                [job],
                [step_time, step_errors, step_prepare],
                [
                    _outcome(
                        "outcome-1",
                        job.id,
                        step_time.id,
                        f"Minimize {_TIME_RENEWAL} when the contract ends",
                        9.0,
                        2.0,
                    ),
                    _outcome(
                        "outcome-2",
                        job.id,
                        step_time.id,
                        f"Minimize {_TIME_RENEWAL} while the team is remote",
                        7.0,
                        6.0,
                    ),
                    _outcome(
                        "outcome-3",
                        job.id,
                        step_errors.id,
                        f"Minimize {_ERRORS_RENEWAL} when the contract ends",
                        4.0,
                        4.0,
                    ),
                    _outcome(
                        "outcome-4",
                        job.id,
                        step_errors.id,
                        f"Minimize {_ERRORS_RENEWAL} while the team is remote",
                        3.0,
                        7.0,
                    ),
                    _outcome(
                        "outcome-5",
                        job.id,
                        step_prepare.id,
                        "Minimize the time to prepare the renewal when the contract ends",
                        6.0,
                        5.0,
                    ),
                ],
            ),
        ),
    ]


def build_segments_fixture() -> list[dict[str, Any]]:
    """Run ``OutcomeClusterStrategy`` over each canvas (#1291)."""
    fixture: list[dict[str, Any]] = []
    for name, canvas in _canvases():
        strategy = OutcomeClusterStrategy(steps=canvas["steps"])
        segments = strategy.segment(canvas["jobs"], canvas["outcomes"])
        fixture.append(
            {
                "canvas": name,
                "jobs": [_segment_input(job) for job in canvas["jobs"]],
                "steps": [_step_input(step) for step in canvas["steps"]],
                "outcomes": [_outcome_input(outcome) for outcome in canvas["outcomes"]],
                "expected": [_segment_result(segment) for segment in segments],
            }
        )
    return fixture


def render_segments() -> str:
    return json.dumps(build_segments_fixture(), indent=2, sort_keys=False) + "\n"


def build_strategy_fixture() -> list[dict[str, Any]]:
    """Run ``propose_strategy`` over the segments each canvas produces (#1291)."""
    fixture: list[dict[str, Any]] = []
    for entry in build_segments_fixture():
        jobs = [Job(**job) for job in entry["jobs"]]
        steps = [Step(**step) for step in entry["steps"]]
        outcomes = [Outcome(**outcome) for outcome in entry["outcomes"]]
        segments = OutcomeClusterStrategy(steps=steps).segment(jobs, outcomes)
        strategy = propose_strategy(segments, jobs, outcomes)
        fixture.append(
            {
                "canvas": entry["canvas"],
                "jobs": entry["jobs"],
                "steps": entry["steps"],
                "outcomes": entry["outcomes"],
                "segments": entry["expected"],
                "expected": _strategy_result(strategy),
            }
        )
    return fixture


def render_strategy() -> str:
    return json.dumps(build_strategy_fixture(), indent=2, sort_keys=False) + "\n"


GENERATORS = {
    "promote": ("promote-evidence.json", render_promote),
    "alternatives": ("alternatives.json", render_alternatives),
    "segments": ("segments.json", render_segments),
    "strategy": ("strategy.json", render_strategy),
    "schedule": ("schedule.json", render_schedule),
}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    subparsers = parser.add_subparsers(dest="domain", required=True)
    for name in sorted(GENERATORS):
        subparser = subparsers.add_parser(name)
        subparser.add_argument(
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
