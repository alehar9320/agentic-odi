#!/usr/bin/env python3
"""Generate the golden fixtures that pin the browser ports of core behaviour.

The Studio runs without a sidecar, so its TypeScript reimplementation of a core
operation has to produce what the Python service produces. Each fixture here is
produced by *running* that service, never by typing expected values by hand (see
#1087), and ``tests/scripts/test_export_domain_fixtures.py`` fails when a
committed fixture drifts from a regeneration.

Usage::

    uv run python scripts/export_domain_fixtures.py promote [--check]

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
from pathlib import Path
from typing import Any

from agentic_odi_core.models import (
    Job,
    Outcome,
    Step,
    compute_opportunity_score,
)
from agentic_odi_core.repository import InMemoryRepository
from agentic_odi_core.segmentation import (
    OutcomeClusterStrategy,
    segment_verdict,
    unclustered_outcomes,
)
from agentic_odi_core.services import ODIService
from agentic_odi_core.strategy import propose_strategy

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "packages" / "core" / "tests" / "fixtures"

log = logging.getLogger(__name__)

JOB_NAME = "Renewals are manual"
STATEMENT = "Minimize the time to complete a renewal when the contract ends"
QUOTE = "Renewals take three days and we lose deals."
QUOTE_CONTINUED = "Manual renewals\nOur rep rebuilds the same sheet every week."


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


# -- browsers: segments and the strategy they imply (#1291) ----------------

JOB_ID = "job-renewals"
STEP_DEFINE = "step-define"
STEP_EXECUTE = "step-execute"
STEP_CONCLUDE = "step-conclude"


def _outcome(
    outcome_id: str,
    statement: str,
    *,
    importance: float | None,
    satisfaction: float | None,
    job_id: str = JOB_ID,
    step_id: str | None = None,
) -> Outcome:
    score = (
        compute_opportunity_score(importance, satisfaction)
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


def _canvas(
    jobs: list[Job],
    steps: list[Step],
    outcomes: list[Outcome],
    people: str | None = None,
) -> dict[str, Any]:
    return {"jobs": jobs, "steps": steps, "outcomes": outcomes, "people": people}


def _canvases() -> dict[str, dict[str, Any]]:
    """The six canvases every browser port is pinned against."""
    job = Job(id=JOB_ID, name=JOB_NAME)
    steps = [
        Step(id=STEP_DEFINE, job_id=JOB_ID, name="Define the renewal", order=1),
        Step(id=STEP_EXECUTE, job_id=JOB_ID, name="Execute the renewal", order=2),
        Step(id=STEP_CONCLUDE, job_id=JOB_ID, name="Conclude the renewal", order=3),
    ]
    statement = "Minimize the time to complete a renewal when the contract ends"
    return {
        "empty": _canvas([], [], []),
        "all_unscored": _canvas(
            [job],
            steps,
            [
                _outcome("o1", statement, importance=None, satisfaction=None),
                _outcome("o2", statement, importance=None, satisfaction=None),
            ],
        ),
        "one_underserved": _canvas(
            [job],
            steps,
            [
                _outcome("o1", statement, importance=9.0, satisfaction=3.0),
                _outcome("o2", statement, importance=5.0, satisfaction=5.0),
            ],
        ),
        "mixed_served_underserved": _canvas(
            [job],
            steps,
            [
                _outcome("o1", statement, importance=9.0, satisfaction=3.0),
                _outcome("o2", statement, importance=8.0, satisfaction=7.0),
                _outcome(
                    "o3",
                    "Minimize the number of errors when the contract renews",
                    importance=6.0,
                    satisfaction=6.0,
                ),
                _outcome(
                    "o4",
                    "Maximize the number of renewals completed when the quarter ends",
                    importance=7.0,
                    satisfaction=2.0,
                ),
            ],
            people="renewals reps",
        ),
        "all_overserved": _canvas(
            [job],
            steps,
            [
                _outcome("o1", statement, importance=4.0, satisfaction=9.0),
                _outcome(
                    "o2",
                    "Minimize the time to approve a renewal when the term ends",
                    importance=5.0,
                    satisfaction=8.0,
                ),
                _outcome(
                    "o3",
                    "Maximize the number of renewals completed when the term ends",
                    importance=3.0,
                    satisfaction=3.0,
                ),
            ],
        ),
        # An outcome whose job is not in the store: the only path left is a new
        # market, so this canvas is what pins that branch of propose_strategy.
        "orphan_outcome": _canvas(
            [job],
            steps,
            [
                _outcome(
                    "o1",
                    "Minimize the time to audit a renewal when the deal closes",
                    importance=8.0,
                    satisfaction=2.0,
                    job_id="job-not-in-store",
                )
            ],
        ),
        "multi_step_job": _canvas(
            [job],
            steps,
            [
                _outcome(
                    "o1",
                    "Minimize the time to confirm the renewal terms when the contract ends",
                    importance=8.0,
                    satisfaction=3.0,
                    step_id=STEP_DEFINE,
                ),
                _outcome(
                    "o2",
                    "Minimize the errors when the renewal terms are confirmed",
                    importance=6.0,
                    satisfaction=5.0,
                    step_id=STEP_DEFINE,
                ),
                _outcome(
                    "o3",
                    "Minimize the time to send the renewal when the terms are agreed",
                    importance=9.0,
                    satisfaction=4.0,
                    step_id=STEP_EXECUTE,
                ),
                _outcome(
                    "o4",
                    "Maximize the number of renewals sent when the quarter ends",
                    importance=7.0,
                    satisfaction=7.0,
                    step_id=STEP_EXECUTE,
                ),
                _outcome(
                    "o5",
                    "Minimize the time to file a renewal when the deal closes",
                    importance=4.0,
                    satisfaction=8.0,
                    step_id=STEP_CONCLUDE,
                ),
            ],
        ),
    }


def _without_volatile(record: dict[str, Any]) -> dict[str, Any]:
    record.pop("created_at", None)
    return record


def _segments_expected(canvas: dict[str, Any]) -> dict[str, Any]:
    outcomes = canvas["outcomes"]
    strategy = OutcomeClusterStrategy(steps=canvas["steps"], people=canvas["people"])
    segments = strategy.segment(canvas["jobs"], outcomes)
    verdict = segment_verdict(outcomes)
    return {
        "verdict": None if verdict is None else verdict.value,
        "segments": [_without_volatile(segment.model_dump(mode="json")) for segment in segments],
        "unclustered": [outcome.id for outcome in unclustered_outcomes(segments, outcomes)],
    }


def _strategy_expected(canvas: dict[str, Any]) -> dict[str, Any] | None:
    strategy = OutcomeClusterStrategy(steps=canvas["steps"], people=canvas["people"])
    segments = strategy.segment(canvas["jobs"], canvas["outcomes"])
    proposed = propose_strategy(segments, canvas["jobs"], canvas["outcomes"])
    return None if proposed is None else _without_volatile(proposed.model_dump(mode="json"))


def _canvas_payload(canvas: dict[str, Any]) -> dict[str, Any]:
    return {
        "jobs": [job.model_dump(mode="json") for job in canvas["jobs"]],
        "steps": [step.model_dump(mode="json") for step in canvas["steps"]],
        "outcomes": [outcome.model_dump(mode="json") for outcome in canvas["outcomes"]],
        "people": canvas["people"],
    }


def build_segments_fixture() -> list[dict[str, Any]]:
    """Run ``segment_verdict`` and ``OutcomeClusterStrategy`` over six canvases."""
    return [
        {"canvas": name, **_canvas_payload(canvas), "expected": _segments_expected(canvas)}
        for name, canvas in _canvases().items()
    ]


def render_segments() -> str:
    return json.dumps(build_segments_fixture(), indent=2, sort_keys=False) + "\n"


def build_strategy_fixture() -> list[dict[str, Any]]:
    """Run ``propose_strategy`` over the same six canvases."""
    return [
        {"canvas": name, **_canvas_payload(canvas), "expected": _strategy_expected(canvas)}
        for name, canvas in _canvases().items()
    ]


def render_strategy() -> str:
    return json.dumps(build_strategy_fixture(), indent=2, sort_keys=False) + "\n"


GENERATORS = {
    "promote": ("promote-evidence.json", render_promote),
    "alternatives": ("alternatives.json", render_alternatives),
    "segments": ("segments.json", render_segments),
    "strategy": ("strategy.json", render_strategy),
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
