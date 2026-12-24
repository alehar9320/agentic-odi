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


# -- stage 5 + 6: segmentation and strategy ----------------------------------
#
# The browser ports in ``apps/studio/src/domain`` reproduce ``segment_verdict``,
# ``OutcomeClusterStrategy`` and ``propose_strategy``. The fixture below is the
# only source of expected values: it is produced by running the Python functions
# over canvases with fixed ids, so a regeneration is byte-identical and the
# drift test can fail on a real divergence.

_NONDETERMINISTIC = ("created_at", "computed_at_event_id", "stale")


def _job_input(job: Job) -> dict[str, Any]:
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


def _strip_nondeterministic(payload: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in payload.items() if key not in _NONDETERMINISTIC}


def _segment_result(segment: Any) -> dict[str, Any]:
    return _strip_nondeterministic(segment.model_dump(mode="json"))


def _strategy_result(strategy: Any) -> dict[str, Any]:
    return _strip_nondeterministic(strategy.model_dump(mode="json"))


def _job(job_id: str, name: str, description: str | None = None) -> Job:
    return Job(id=job_id, name=name, description=description)


def _step(step_id: str, job_id: str, name: str, order: int) -> Step:
    return Step(id=step_id, job_id=job_id, name=name, order=order)


def _outcome(
    outcome_id: str,
    job_id: str,
    step_id: str | None,
    statement: str,
    importance: float | None = None,
    satisfaction: float | None = None,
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


def _canvases() -> list[dict[str, Any]]:
    """Six representative canvases, fixed ids, covering every verdict path.

    ``evidenced_outcome_ids`` + a supplied ``people`` are what promote a group
    to ``research_evidence``; the multi-step canvas exercises that, the rest
    stay ``job_step_inference``.
    """
    return [
        {
            "name": "empty",
            "jobs": [],
            "steps": [],
            "outcomes": [],
            "people": None,
            "evidenced": [],
        },
        {
            "name": "all_unscored",
            "jobs": [_job("job-renewals", "Renewals are manual")],
            "steps": [_step("step-prepare", "job-renewals", "Prepare the renewal", 1)],
            "outcomes": [
                _outcome(
                    "o-prepare-time",
                    "job-renewals",
                    "step-prepare",
                    "Minimize the time it takes to prepare a renewal when the contract ends",
                ),
                _outcome(
                    "o-prepare-effort",
                    "job-renewals",
                    "step-prepare",
                    "Minimize the effort it takes to prepare a renewal when the contract ends",
                ),
            ],
            "people": None,
            "evidenced": [],
        },
        {
            "name": "one_underserved",
            "jobs": [_job("job-quotes", "Quotes take a day")],
            "steps": [_step("step-quote", "job-quotes", "Draft the quote", 1)],
            "outcomes": [
                _outcome(
                    "o-quote-speed",
                    "job-quotes",
                    "step-quote",
                    "Minimize the time it takes to draft a quote when a request arrives",
                    9.0,
                    2.0,
                ),
                _outcome(
                    "o-quote-reuse",
                    "job-quotes",
                    "step-quote",
                    "Minimize the effort it takes to draft a quote when a request arrives",
                    6.0,
                    6.0,
                ),
            ],
            "people": None,
            "evidenced": [],
        },
        {
            "name": "mixed_served_underserved",
            "jobs": [_job("job-onboarding", "Onboarding is uneven")],
            "steps": [
                _step("step-collect", "job-onboarding", "Collect documents", 1),
                _step("step-verify", "job-onboarding", "Verify identity", 2),
            ],
            "outcomes": [
                _outcome(
                    "o-collect-speed",
                    "job-onboarding",
                    "step-collect",
                    "Minimize the time it takes to collect documents when a hire starts",
                    9.0,
                    2.0,
                ),
                _outcome(
                    "o-collect-chase",
                    "job-onboarding",
                    "step-collect",
                    "Minimize the effort it takes to collect documents when a hire starts",
                    8.0,
                    1.0,
                ),
                _outcome(
                    "o-verify-speed",
                    "job-onboarding",
                    "step-verify",
                    "Minimize the time it takes to verify identity when a hire starts",
                    5.0,
                    6.0,
                ),
                _outcome(
                    "o-verify-error",
                    "job-onboarding",
                    "step-verify",
                    "Minimize the errors made to verify identity when a hire starts",
                    4.0,
                    7.0,
                ),
            ],
            "people": None,
            "evidenced": [],
        },
        {
            "name": "all_overserved",
            "jobs": [_job("job-reports", "Reports are covered")],
            "steps": [_step("step-export", "job-reports", "Export the report", 1)],
            "outcomes": [
                _outcome(
                    "o-export-speed",
                    "job-reports",
                    "step-export",
                    "Minimize the time it takes to export a report when the week ends",
                    5.0,
                    7.0,
                ),
                _outcome(
                    "o-export-effort",
                    "job-reports",
                    "step-export",
                    "Minimize the effort it takes to export a report when the week ends",
                    3.0,
                    8.0,
                ),
            ],
            "people": None,
            "evidenced": [],
        },
        {
            "name": "multi_step",
            "jobs": [_job("job-payroll", "Payroll runs in three passes")],
            "steps": [
                _step("step-gather", "job-payroll", "Gather hours", 1),
                _step("step-review", "job-payroll", "Review payroll", 2),
                _step("step-file", "job-payroll", "File payroll", 3),
            ],
            "outcomes": [
                _outcome(
                    "o-gather-speed",
                    "job-payroll",
                    "step-gather",
                    "Minimize the time it takes to gather hours when the period closes",
                    9.0,
                    1.0,
                ),
                _outcome(
                    "o-gather-error",
                    "job-payroll",
                    "step-gather",
                    "Minimize the errors made to gather hours when the period closes",
                    7.0,
                    3.0,
                ),
                _outcome(
                    "o-review-speed",
                    "job-payroll",
                    "step-review",
                    "Minimize the time it takes to review payroll when the period closes",
                    6.0,
                    5.0,
                ),
                _outcome(
                    "o-review-question",
                    "job-payroll",
                    "step-review",
                    "Minimize the questions raised to review payroll when the period closes",
                    4.0,
                    4.0,
                ),
                _outcome(
                    "o-file-speed",
                    "job-payroll",
                    "step-file",
                    "Minimize the time it takes to file payroll when the period closes",
                    5.0,
                    3.0,
                ),
                _outcome(
                    "o-file-overall",
                    "job-payroll",
                    None,
                    "Minimize the time it takes to run payroll when the period closes",
                    8.0,
                    4.0,
                ),
            ],
            "people": "Payroll specialists",
            "evidenced": [
                "o-gather-speed",
                "o-gather-error",
                "o-review-speed",
                "o-review-question",
            ],
        },
    ]


def _cluster(canvas: dict[str, Any]) -> Any:
    return OutcomeClusterStrategy(
        steps=canvas["steps"],
        people=canvas["people"],
        evidenced_outcome_ids=frozenset(canvas["evidenced"]),
    )


def build_segments_fixture() -> dict[str, Any]:
    """Replay every canvas through ``OutcomeClusterStrategy``."""
    canvases: list[dict[str, Any]] = []
    for canvas in _canvases():
        segments = _cluster(canvas).segment(canvas["jobs"], canvas["outcomes"])
        canvases.append(
            {
                "canvas": canvas["name"],
                "people": canvas["people"],
                "jobs": [_job_input(job) for job in canvas["jobs"]],
                "steps": [_step_input(step) for step in canvas["steps"]],
                "outcomes": [_outcome_input(outcome) for outcome in canvas["outcomes"]],
                "evidenced_outcome_ids": canvas["evidenced"],
                "expected": [_segment_result(segment) for segment in segments],
            }
        )
    return {"canvases": canvases}


def build_strategy_fixture() -> dict[str, Any]:
    """Replay every canvas through ``propose_strategy`` over its own segments."""
    canvases: list[dict[str, Any]] = []
    for canvas in _canvases():
        segments = _cluster(canvas).segment(canvas["jobs"], canvas["outcomes"])
        strategy = propose_strategy(segments, canvas["jobs"], canvas["outcomes"])
        canvases.append(
            {
                "canvas": canvas["name"],
                "segments": [_segment_result(segment) for segment in segments],
                "jobs": [_job_input(job) for job in canvas["jobs"]],
                "outcomes": [_outcome_input(outcome) for outcome in canvas["outcomes"]],
                "expected": None if strategy is None else _strategy_result(strategy),
            }
        )
    return {"canvases": canvases}


def render_segments() -> str:
    return json.dumps(build_segments_fixture(), indent=2, sort_keys=False) + "\n"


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
