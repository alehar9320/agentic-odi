"""The browser's local write path must produce the same canvas as the service.

``apps/studio/src/bff/data/localDataService.ts`` is a second production write
path, not a mock: when the sidecar is unreachable every create, update and
delete runs there. Nothing compared it to :class:`ODIService`, so a cascade
that only the browser got wrong was invisible to every suite (issue #1087).

Both sides replay ``tests/fixtures/local-path.json`` and render the canvas the
same way: records are named, not printed by id, because each side mints its own
ids. ``local-path.expected.json`` is generated from this file with
``--update-fixtures``; never type it by hand.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from agentic_odi_core import InMemoryRepository, ODIService

FIXTURE_DIR = Path(__file__).resolve().parents[3] / "tests" / "fixtures"
SCENARIO = FIXTURE_DIR / "local-path.json"
EXPECTED = FIXTURE_DIR / "local-path.expected.json"


def _snapshot(repo: InMemoryRepository) -> dict[str, Any]:
    """The canvas as both implementations can agree on it, without ids."""
    jobs = repo.list_jobs()
    job_name = {job.id: job.name for job in jobs}
    steps: list[dict[str, Any]] = []
    outcomes: list[dict[str, Any]] = []
    step_name: dict[str, str] = {}
    outcome_statement: dict[str, str] = {}
    for job in jobs:
        for step in repo.get_steps_for_job(job.id):
            step_name[step.id] = step.name
            steps.append({"job": job.name, "name": step.name, "order": step.order})
        for outcome in repo.get_outcomes(job.id):
            outcome_statement[outcome.id] = outcome.statement
            outcomes.append(
                {
                    "job": job.name,
                    "statement": outcome.statement,
                    "importance": outcome.importance,
                    "satisfaction": outcome.satisfaction,
                    "opportunity_score": outcome.opportunity_score,
                }
            )
    evidence = [
        {
            "name": item.name,
            "content": item.content,
            "job": job_name.get(item.job_id) if item.job_id else None,
            "outcome": outcome_statement.get(item.outcome_id) if item.outcome_id else None,
            "step": step_name.get(item.step_id) if item.step_id else None,
        }
        for item in repo.list_evidence()
    ]
    return {
        "jobs": [
            {"name": job.name, "description": job.description}
            for job in sorted(jobs, key=lambda job: job.name)
        ],
        "steps": sorted(steps, key=lambda step: (step["job"], step["name"])),
        "outcomes": sorted(outcomes, key=lambda outcome: outcome["statement"]),
        "evidence": sorted(evidence, key=lambda item: item["name"]),
    }


def _replay(scenario: dict[str, Any]) -> list[dict[str, Any]]:
    repo = InMemoryRepository()
    service = ODIService(repo)
    jobs: dict[str, str] = {}
    outcomes: dict[str, str] = {}
    steps: dict[str, str] = {}
    snapshots: list[dict[str, Any]] = []
    for operation in scenario["operations"]:
        kind = operation["op"]
        if kind == "createJob":
            job = service.add_job(operation["name"], operation.get("description"))
            jobs[operation["name"]] = job.id
        elif kind == "addOutcome":
            outcome = service.add_outcome(
                jobs[operation["job"]],
                operation["statement"],
                importance=operation["importance"],
                satisfaction=operation["satisfaction"],
            )
            outcomes[operation["statement"]] = outcome.id
        elif kind == "addStep":
            step = service.add_step(
                jobs[operation["job"]], operation["name"], operation["order"]
            )
            steps[operation["name"]] = step.id
        elif kind == "addEvidence":
            links: dict[str, str] = {"job_id": jobs[operation["job"]]}
            if "outcome" in operation:
                links["outcome_id"] = outcomes[operation["outcome"]]
            if "step" in operation:
                links["step_id"] = steps[operation["step"]]
            service.add_evidence(
                source_name="Interview",
                source_kind="interview",
                name=operation["name"],
                content=operation["content"],
                **links,
            )
        elif kind == "updateOutcome":
            service.update_outcome(
                outcomes[operation["outcome"]],
                {
                    "importance": operation["importance"],
                    "satisfaction": operation["satisfaction"],
                },
            )
        elif kind == "deleteOutcome":
            service.delete_outcome(outcomes.pop(operation["outcome"]))
        elif kind == "deleteStep":
            service.delete_step(steps.pop(operation["step"]))
        elif kind == "deleteJob":
            service.delete_job(jobs.pop(operation["job"]))
        else:  # pragma: no cover - a fixture typo should be loud
            raise AssertionError(f"unknown operation {kind!r}")
        snapshots.append(_snapshot(repo))
    return snapshots


def test_the_browser_local_write_path_matches_the_python_service(
    pytestconfig: pytest.Config,
) -> None:
    scenario = json.loads(SCENARIO.read_text(encoding="utf-8"))
    actual = _replay(scenario)
    if pytestconfig.getoption("--update-fixtures"):
        EXPECTED.write_text(json.dumps(actual, indent=2) + "\n", encoding="utf-8")
    expected = json.loads(EXPECTED.read_text(encoding="utf-8"))
    assert actual == expected
