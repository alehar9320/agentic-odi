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
    Segment,
    Step,
    Strategy,
    compute_opportunity_score,
)
from agentic_odi_core.repository import InMemoryRepository
from agentic_odi_core.segmentation import (
    OutcomeClusterStrategy,
    _by_step,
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


def _segment_result(segment: Segment, *, with_id: bool = False) -> dict[str, Any]:
    """The segment as the browser port must reproduce it.

    ``id`` is store identity (a uuid5 over the job and step), not domain logic,
    so it is left out of the segmentation fixture: the port returns the fields
    and the caller assigns ids. The strategy fixture keeps it, because the
    chosen segment's basis is looked up by id there.
    """
    result: dict[str, Any] = {
        "job_id": segment.job_id,
        "name": segment.name,
        "people": segment.people,
        "people_inferred": segment.people_inferred,
        "basis": segment.basis.value,
        "job_statement": segment.job_statement,
        "outcome_ids": list(segment.outcome_ids),
        "verdict": segment.verdict.value if segment.verdict is not None else None,
        "rationale": segment.rationale,
        "confidence": segment.confidence,
    }
    if with_id:
        result["id"] = segment.id
    return result


def _strategy_result(strategy: Strategy | None) -> dict[str, Any] | None:
    if strategy is None:
        return None
    return {
        "kind": strategy.kind.value,
        "basis": strategy.basis.value,
        "thesis": strategy.thesis,
        "bets": list(strategy.bets),
        "rejected": list(strategy.rejected),
    }


def _job(job_id: str, name: str, description: str | None = None) -> Job:
    return Job(id=job_id, name=name, description=description)


def _step(step_id: str, job_id: str, name: str, order: int) -> Step:
    return Step(id=step_id, job_id=job_id, name=name, order=order)


def _outcome(
    outcome_id: str,
    job_id: str,
    step_id: str | None,
    statement: str,
    importance: float | None,
    satisfaction: float | None,
) -> Outcome:
    return Outcome(
        id=outcome_id,
        job_id=job_id,
        step_id=step_id,
        statement=statement,
        importance=importance,
        satisfaction=satisfaction,
        opportunity_score=(
            compute_opportunity_score(importance, satisfaction)
            if importance is not None and satisfaction is not None
            else None
        ),
    )


JOB_ID = "job-renewals"
STEP_PREPARE = "step-prepare"
STEP_CONFIRM = "step-confirm"
JOB_DESCRIPTION = "Minimize the time to complete a renewal when the contract ends"

#: Six representative canvases (#1291), plus one fully evidenced one so the
#: ``research_evidence`` basis is pinned too. Statements in ``mixed`` share an
#: object of control, so the derived people label is pinned as well.
CANVASES: list[dict[str, Any]] = [
    {
        "canvas": "empty",
        "jobs": [_job(JOB_ID, JOB_NAME, JOB_DESCRIPTION)],
        "steps": [],
        "outcomes": [],
        "people": None,
        "evidenced_outcome_ids": [],
    },
    {
        "canvas": "all_unscored",
        "jobs": [_job(JOB_ID, JOB_NAME, JOB_DESCRIPTION)],
        "steps": [_step(STEP_PREPARE, JOB_ID, "Prepare the renewal", 1)],
        "outcomes": [
            _outcome(
                "o-1", JOB_ID, STEP_PREPARE, "Minimize the time to find the contract", None, None
            ),
            _outcome(
                "o-2",
                JOB_ID,
                STEP_PREPARE,
                "Minimize the errors when copying the terms",
                None,
                None,
            ),
        ],
        "people": None,
        "evidenced_outcome_ids": [],
    },
    {
        "canvas": "one_underserved",
        "jobs": [_job(JOB_ID, JOB_NAME, JOB_DESCRIPTION)],
        "steps": [_step(STEP_PREPARE, JOB_ID, "Prepare the renewal", 1)],
        "outcomes": [
            _outcome(
                "o-1", JOB_ID, STEP_PREPARE, "Minimize the time to find the contract", 9.0, 3.0
            ),
            _outcome(
                "o-2", JOB_ID, STEP_PREPARE, "Minimize the errors when copying the terms", 8.0, 2.0
            ),
        ],
        "people": None,
        "evidenced_outcome_ids": [],
    },
    {
        "canvas": "mixed_served_and_underserved",
        "jobs": [_job(JOB_ID, JOB_NAME, JOB_DESCRIPTION)],
        "steps": [
            _step(STEP_PREPARE, JOB_ID, "Prepare the renewal", 1),
            _step(STEP_CONFIRM, JOB_ID, "Confirm the renewal", 2),
        ],
        "outcomes": [
            _outcome(
                "o-1",
                JOB_ID,
                STEP_PREPARE,
                "Minimize the time it takes to complete the renewal when the contract ends",
                9.0,
                3.0,
            ),
            _outcome(
                "o-2",
                JOB_ID,
                STEP_PREPARE,
                "Reduce the time it takes to complete the renewal after the term starts",
                8.0,
                4.0,
            ),
            _outcome("o-3", JOB_ID, STEP_CONFIRM, "Minimize the cost of a mistake", 6.0, 6.0),
        ],
        "people": None,
        "evidenced_outcome_ids": [],
    },
    {
        "canvas": "all_overserved",
        "jobs": [_job(JOB_ID, JOB_NAME, JOB_DESCRIPTION)],
        "steps": [_step(STEP_PREPARE, JOB_ID, "Prepare the renewal", 1)],
        "outcomes": [
            _outcome(
                "o-1", JOB_ID, STEP_PREPARE, "Minimize the time to find the contract", 5.0, 7.0
            ),
            _outcome(
                "o-2", JOB_ID, STEP_PREPARE, "Minimize the errors when copying the terms", 4.0, 6.0
            ),
        ],
        "people": None,
        "evidenced_outcome_ids": [],
    },
    {
        "canvas": "multi_step_job",
        "jobs": [_job(JOB_ID, JOB_NAME, JOB_DESCRIPTION)],
        "steps": [
            _step(STEP_PREPARE, JOB_ID, "Prepare the renewal", 1),
            _step(STEP_CONFIRM, JOB_ID, "Confirm the renewal", 2),
        ],
        "outcomes": [
            _outcome(
                "o-1", JOB_ID, STEP_PREPARE, "Minimize the time to find the contract", 9.0, 3.0
            ),
            _outcome(
                "o-2", JOB_ID, STEP_PREPARE, "Minimize the errors when copying the terms", 8.0, 2.0
            ),
            _outcome("o-3", JOB_ID, STEP_CONFIRM, "Minimize the cost of a mistake", 6.0, 6.0),
            _outcome("o-4", JOB_ID, STEP_CONFIRM, "Minimize the delay before approval", 7.0, 3.0),
        ],
        "people": None,
        "evidenced_outcome_ids": [],
    },
    {
        "canvas": "orphaned_outcome",
        "jobs": [_job(JOB_ID, JOB_NAME, JOB_DESCRIPTION)],
        "steps": [_step(STEP_PREPARE, JOB_ID, "Prepare the renewal", 1)],
        "outcomes": [
            _outcome(
                "o-1",
                "job-not-in-store",
                None,
                "Minimize the time to hand over a renewal",
                9.0,
                3.0,
            ),
        ],
        "people": None,
        "evidenced_outcome_ids": [],
    },
    {
        "canvas": "fully_evidenced",
        "jobs": [_job(JOB_ID, JOB_NAME, JOB_DESCRIPTION)],
        "steps": [_step(STEP_PREPARE, JOB_ID, "Prepare the renewal", 1)],
        "outcomes": [
            _outcome(
                "o-1", JOB_ID, STEP_PREPARE, "Minimize the time to find the contract", 9.0, 3.0
            ),
            _outcome(
                "o-2", JOB_ID, STEP_PREPARE, "Minimize the errors when copying the terms", 8.0, 2.0
            ),
        ],
        "people": "Renewals reps at three accounts",
        "evidenced_outcome_ids": ["o-1", "o-2"],
    },
]


def _segment_canvas(canvas: dict[str, Any]) -> dict[str, Any]:
    strategy = OutcomeClusterStrategy(
        steps=tuple(canvas["steps"]),
        people=canvas["people"],
        evidenced_outcome_ids=frozenset(canvas["evidenced_outcome_ids"]),
    )
    segments = strategy.segment(canvas["jobs"], canvas["outcomes"])
    groups = _by_step(canvas["outcomes"])
    return {
        "canvas": canvas["canvas"],
        "jobs": [job.model_dump(include={"id", "name", "description"}) for job in canvas["jobs"]],
        "steps": [
            step.model_dump(include={"id", "job_id", "name", "order"}) for step in canvas["steps"]
        ],
        "outcomes": [
            outcome.model_dump(
                include={
                    "id",
                    "job_id",
                    "step_id",
                    "statement",
                    "importance",
                    "satisfaction",
                    "opportunity_score",
                }
            )
            for outcome in canvas["outcomes"]
        ],
        "options": {
            "people": canvas["people"],
            "evidenced_outcome_ids": canvas["evidenced_outcome_ids"],
        },
        "verdicts": [
            {
                "members": [outcome.id for outcome in group],
                "verdict": (None if (verdict := segment_verdict(group)) is None else verdict.value),
            }
            for _step_id, group in groups
        ],
        "expected": {
            "segments": [_segment_result(segment) for segment in segments],
            "unclustered": [
                outcome.id for outcome in unclustered_outcomes(segments, canvas["outcomes"])
            ],
        },
    }


def build_segments_fixture() -> dict[str, Any]:
    """Run ``segment_verdict`` and ``OutcomeClusterStrategy`` over the canvases."""
    return {
        "python_source": "agentic_odi_core.segmentation",
        "canvases": [_segment_canvas(canvas) for canvas in CANVASES],
    }


def render_segments() -> str:
    return json.dumps(build_segments_fixture(), indent=2, sort_keys=False) + "\n"


def build_strategy_fixture() -> dict[str, Any]:
    """Run ``propose_strategy`` over the segments each canvas produces."""
    entries: list[dict[str, Any]] = []
    for canvas in CANVASES:
        segments = OutcomeClusterStrategy(
            steps=tuple(canvas["steps"]),
            people=canvas["people"],
            evidenced_outcome_ids=frozenset(canvas["evidenced_outcome_ids"]),
        ).segment(canvas["jobs"], canvas["outcomes"])
        strategy = propose_strategy(segments, canvas["jobs"], canvas["outcomes"])
        entries.append(
            {
                "canvas": canvas["canvas"],
                "segments": [_segment_result(segment, with_id=True) for segment in segments],
                "jobs": [
                    job.model_dump(include={"id", "name", "description"}) for job in canvas["jobs"]
                ],
                "outcomes": [
                    outcome.model_dump(
                        include={
                            "id",
                            "job_id",
                            "step_id",
                            "statement",
                            "importance",
                            "satisfaction",
                            "opportunity_score",
                        }
                    )
                    for outcome in canvas["outcomes"]
                ],
                "expected": _strategy_result(strategy),
            }
        )
    return {"python_source": "agentic_odi_core.strategy", "canvases": entries}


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
