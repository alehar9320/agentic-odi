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

from agentic_odi_core.models import Job, Outcome, Step, compute_opportunity_score
from agentic_odi_core.repository import InMemoryRepository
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


GENERATORS = {
    "promote": ("promote-evidence.json", render_promote),
    "alternatives": ("alternatives.json", render_alternatives),
    "segments": ("segments.json", lambda: render_canvases("segments")),
    "strategy": ("strategy.json", lambda: render_canvases("strategy")),
}


# -- segments and strategy (#1291) ------------------------------------------
#
# Every canvas fixes its job/step/outcome ids so the derived segment and
# strategy ids (uuid5 over those ids) are stable, and a committed fixture only
# changes when the rules change. The TS ports under ``apps/studio/src/domain``
# are replayed against these fixtures.

CANVASES: list[dict[str, Any]] = [
    {
        "canvas": "empty",
        "jobs": [],
        "steps": [],
        "outcomes": [],
    },
    {
        "canvas": "all_unscored",
        "jobs": [{"id": "job-renewals", "name": "Renewals are manual"}],
        "steps": [
            {"id": "step-a", "job_id": "job-renewals", "name": "Gather the contract", "order": 1}
        ],
        "outcomes": [
            {
                "id": "o1",
                "job_id": "job-renewals",
                "step_id": "step-a",
                "statement": "Minimize the time it takes to gather the contract when the renewal starts",
            },
            {
                "id": "o2",
                "job_id": "job-renewals",
                "step_id": "step-a",
                "statement": "Minimize the errors in the gathered contract",
            },
        ],
    },
    {
        "canvas": "one_underserved",
        "jobs": [{"id": "job-renewals", "name": "Renewals are manual"}],
        "steps": [
            {"id": "step-a", "job_id": "job-renewals", "name": "Complete the renewal", "order": 1}
        ],
        "outcomes": [
            {
                "id": "o1",
                "job_id": "job-renewals",
                "step_id": "step-a",
                "statement": "Minimize the time it takes to complete the renewal when the contract ends",
                "importance": 9.0,
                "satisfaction": 3.0,
            },
            {
                "id": "o2",
                "job_id": "job-renewals",
                "step_id": "step-a",
                "statement": "Minimize the errors in the renewal paperwork",
                "importance": 8.0,
                "satisfaction": 8.0,
            },
        ],
    },
    {
        "canvas": "mixed_served_underserved",
        "jobs": [{"id": "job-renewals", "name": "Renewals are manual"}],
        "steps": [
            {"id": "step-a", "job_id": "job-renewals", "name": "Approve the renewal", "order": 1},
            {"id": "step-b", "job_id": "job-renewals", "name": "Complete the renewal", "order": 2},
        ],
        "outcomes": [
            {
                "id": "o1",
                "job_id": "job-renewals",
                "step_id": "step-a",
                "statement": "Minimize the time it takes to approve the renewal when the contract ends",
                "importance": 9.0,
                "satisfaction": 2.0,
            },
            {
                "id": "o2",
                "job_id": "job-renewals",
                "step_id": "step-a",
                "statement": "Minimize the errors in the approval",
                "importance": 8.0,
                "satisfaction": 8.0,
            },
            {
                "id": "o3",
                "job_id": "job-renewals",
                "step_id": "step-b",
                "statement": "Maximize the number of renewals completed when the contract ends",
                "importance": 8.0,
                "satisfaction": 9.0,
            },
            {
                "id": "o4",
                "job_id": "job-renewals",
                "step_id": "step-b",
                "statement": "Maximize the accuracy of the renewal record",
                "importance": 7.0,
                "satisfaction": 9.0,
            },
        ],
    },
    {
        "canvas": "all_overserved",
        "jobs": [{"id": "job-renewals", "name": "Renewals are manual"}],
        "steps": [
            {"id": "step-a", "job_id": "job-renewals", "name": "Complete the renewal", "order": 1}
        ],
        "outcomes": [
            {
                "id": "o1",
                "job_id": "job-renewals",
                "step_id": "step-a",
                "statement": "Maximize the number of renewals completed when the contract ends",
                "importance": 6.0,
                "satisfaction": 8.0,
            },
            {
                "id": "o2",
                "job_id": "job-renewals",
                "step_id": "step-a",
                "statement": "Maximize the accuracy of the renewal record",
                "importance": 5.0,
                "satisfaction": 7.0,
            },
        ],
    },
    {
        "canvas": "multi_step_job",
        "jobs": [{"id": "job-renewals", "name": "Renewals are manual"}],
        "steps": [
            {"id": "step-a", "job_id": "job-renewals", "name": "Prepare the renewal", "order": 1},
            {"id": "step-b", "job_id": "job-renewals", "name": "Approve the renewal", "order": 2},
            {"id": "step-c", "job_id": "job-renewals", "name": "Complete the renewal", "order": 3},
        ],
        "outcomes": [
            {
                "id": "o1",
                "job_id": "job-renewals",
                "step_id": "step-a",
                "statement": "Minimize the time it takes to prepare the renewal when the contract ends",
                "importance": 6.0,
                "satisfaction": 4.0,
            },
            {
                "id": "o2",
                "job_id": "job-renewals",
                "step_id": "step-a",
                "statement": "Minimize the errors in the prepared renewal",
                "importance": 6.0,
                "satisfaction": 5.0,
            },
            {
                "id": "o3",
                "job_id": "job-renewals",
                "step_id": "step-b",
                "statement": "Minimize the time it takes to approve the renewal when the contract ends",
                "importance": 6.0,
                "satisfaction": 4.0,
            },
            {
                "id": "o4",
                "job_id": "job-renewals",
                "step_id": "step-b",
                "statement": "Minimize the errors in the approval",
                "importance": 6.0,
                "satisfaction": 5.0,
            },
            {
                "id": "o5",
                "job_id": "job-renewals",
                "step_id": "step-c",
                "statement": "Minimize the time it takes to complete the renewal when the contract ends",
                "importance": 6.0,
                "satisfaction": 4.0,
            },
            {
                "id": "o6",
                "job_id": "job-renewals",
                "step_id": "step-c",
                "statement": "Minimize the errors in the completion",
                "importance": 6.0,
                "satisfaction": 5.0,
            },
            {
                "id": "o7",
                "job_id": "job-onboarding",
                "step_id": None,
                "statement": "Minimize the time it takes to onboard a new customer when the deal closes",
                "importance": 8.0,
                "satisfaction": 3.0,
            },
        ],
    },
]


def _canvas_models(
    canvas: dict[str, Any],
) -> tuple[list[Job], list[Step], list[Outcome]]:
    jobs = [
        Job(id=job["id"], name=job["name"], description=job.get("description"))
        for job in canvas["jobs"]
    ]
    steps = [
        Step(id=step["id"], job_id=step["job_id"], name=step["name"], order=step["order"])
        for step in canvas["steps"]
    ]
    outcomes: list[Outcome] = []
    for raw in canvas["outcomes"]:
        importance = raw.get("importance")
        satisfaction = raw.get("satisfaction")
        score = (
            compute_opportunity_score(importance, satisfaction)
            if importance is not None and satisfaction is not None
            else None
        )
        outcomes.append(
            Outcome(
                id=raw["id"],
                job_id=raw["job_id"],
                step_id=raw.get("step_id"),
                statement=raw["statement"],
                importance=importance,
                satisfaction=satisfaction,
                opportunity_score=score,
            )
        )
    return jobs, steps, outcomes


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
        "verdict": segment.verdict.value if segment.verdict is not None else None,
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
        "rejected": strategy.rejected,
    }


def build_canvas_fixture(canvas: dict[str, Any], domain: str) -> dict[str, Any]:
    """Run one canvas through core and record what it derived.

    ``segments`` records the clusters ``OutcomeClusterStrategy`` builds;
    ``strategy`` records the single bet ``propose_strategy`` returns (or null).
    """
    jobs, steps, outcomes = _canvas_models(canvas)
    segments = OutcomeClusterStrategy(steps=steps).segment(jobs, outcomes)
    if domain == "segments":
        expected: Any = [_segment_result(segment) for segment in segments]
    else:
        expected = _strategy_result(propose_strategy(segments, jobs, outcomes))
    return {
        "canvas": canvas["canvas"],
        "input": {
            "jobs": [job.model_dump(include={"id", "name", "description"}) for job in jobs],
            "steps": [step.model_dump(include={"id", "job_id", "name", "order"}) for step in steps],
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
                for outcome in outcomes
            ],
        },
        "expected": expected,
    }


def build_canvas_fixtures(domain: str) -> list[dict[str, Any]]:
    return [build_canvas_fixture(canvas, domain) for canvas in CANVASES]


def render_canvases(domain: str) -> str:
    return json.dumps(build_canvas_fixtures(domain), indent=2, sort_keys=False) + "\n"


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
