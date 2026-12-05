"""Generate the golden fixtures that pin the browser ports of core behaviour.

The Studio runs without a sidecar, so its TypeScript reimplementation of a core
operation has to produce what the Python service produces. Each fixture here is
produced by *running* that service, never by typing expected values by hand (see
#1087), and ``tests/scripts/test_export_domain_fixtures.py`` fails when a
committed fixture drifts from a regeneration.

Usage::

    uv run python scripts/export_domain_fixtures.py promote          # print
    uv run python scripts/export_domain_fixtures.py promote --write  # write
    uv run python scripts/export_domain_fixtures.py all --write

Later web-first slices (#1290 signals, #1296 schedule) add a subcommand to this
same script rather than a second generator.
"""

from __future__ import annotations

import argparse
import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

from agentic_odi_core.models import Job, Outcome
from agentic_odi_core.repository import InMemoryRepository
from agentic_odi_core.services import ODIService

ROOT = Path(__file__).resolve().parents[1]
FIXTURES_DIR = ROOT / "packages" / "core" / "tests" / "fixtures"
PROMOTE_FIXTURE_PATH = FIXTURES_DIR / "promote-evidence.json"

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


GENERATORS: dict[str, tuple[Callable[[], Any], Path]] = {
    "promote": (build_promote_fixture, PROMOTE_FIXTURE_PATH),
}


def render(payload: Any) -> str:
    return json.dumps(payload, indent=2, sort_keys=False) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=[*GENERATORS, "all"])
    parser.add_argument(
        "--write", action="store_true", help="Write the fixture instead of printing it."
    )
    args = parser.parse_args(argv)

    names = list(GENERATORS) if args.command == "all" else [args.command]
    for name in names:
        build, path = GENERATORS[name]
        text = render(build())
        if args.write:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")
            print(f"wrote {path.relative_to(ROOT)}")
        else:
            print(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
