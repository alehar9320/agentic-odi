"""MCP coverage for the candidate extraction tools (A4)."""

from __future__ import annotations

import json

import pytest
from agentic_odi_core.remote import error_envelope
from agentic_odi_mcp_server import mcp
from fastmcp import Client
from mcp.types import TextContent

QUOTE = "Setup takes forever when a new hire starts."


def _text(result) -> str:
    content = result.content[0]
    assert isinstance(content, TextContent)
    return content.text


def _json_after_prefix(text: str) -> dict:
    """The tools prefix success messages; take the JSON object that follows."""
    return json.loads(text[text.index("{") :])


async def _quote(client: Client) -> tuple[str, str]:
    await client.call_tool("add_job", {"name": "Onboard"})
    jobs = json.loads(_text(await client.call_tool("get_jobs", {})))
    interview = _json_after_prefix(
        _text(
            await client.call_tool(
                "add_interview",
                {"title": "T", "participant_label": "Ana", "job_id": jobs[0]["id"]},
            )
        )
    )
    quote = _json_after_prefix(
        _text(await client.call_tool("add_quote", {"interview_id": interview["id"], "text": QUOTE}))
    )
    return interview["id"], quote["id"]


async def _setup_job_and_outcome(client: Client) -> tuple[str, str]:
    """Create a job with an underserved outcome and return (job_id, outcome_id)."""
    job_result = _json_after_prefix(_text(await client.call_tool("add_job", {"name": "Job"})))
    job_id = job_result["id"]
    outcome = _json_after_prefix(
        _text(
            await client.call_tool(
                "add_outcome",
                {
                    "job_id": job_id,
                    "statement": "Minimize the time it takes to onboard a customer when they sign up",
                    "importance": 9.0,
                    "satisfaction": 2.0,
                    "claim_check": {"asked": ["How often?"], "answers": ["Weekly"]},
                },
            )
        )
    )
    return job_id, outcome["id"]


async def _create_solution(client: Client, job_id: str, outcome_id: str) -> str:
    """Create a CandidateSolution via the repo (since add_solution tool doesn't exist yet)."""
    # We need to create a solution directly via the repo for testing
    # This is a test helper - in production the add_solution tool would be used
    from agentic_odi_core.models import CandidateSolution, CandidateStatus
    from agentic_odi_mcp_server.mcp_server import get_repository

    repo = get_repository()
    sol = CandidateSolution(
        title="Test Solution",
        hypothesis="Test hypothesis",
        outcome_ids=[outcome_id],
        status=CandidateStatus.PROPOSED,
    )
    repo.add_candidate(sol)
    return sol.id


@pytest.mark.asyncio
async def test_list_solutions_empty() -> None:
    async with Client(mcp) as client:
        result = await client.call_tool("list_solutions", {})
    solutions = json.loads(_text(result))
    assert solutions == []


@pytest.mark.asyncio
async def test_list_solutions_filters_by_job() -> None:
    async with Client(mcp) as client:
        job_id1, outcome_id1 = await _setup_job_and_outcome(client)
        job_id2, outcome_id2 = await _setup_job_and_outcome(client)
        sol1_id = await _create_solution(client, job_id1, outcome_id1)
        sol2_id = await _create_solution(client, job_id2, outcome_id2)

        # Filter by job1
        result = await client.call_tool("list_solutions", {"job_id": job_id1})
        solutions = json.loads(_text(result))
        assert len(solutions) == 1
        assert solutions[0]["id"] == sol1_id

        # Filter by job2
        result = await client.call_tool("list_solutions", {"job_id": job_id2})
        solutions = json.loads(_text(result))
        assert len(solutions) == 1
        assert solutions[0]["id"] == sol2_id


@pytest.mark.asyncio
async def test_list_solutions_filters_by_status() -> None:
    async with Client(mcp) as client:
        job_id, outcome_id = await _setup_job_and_outcome(client)
        sol1_id = await _create_solution(client, job_id, outcome_id)
        # Create second solution with different status
        from agentic_odi_core.models import CandidateSolution, CandidateStatus
        from agentic_odi_mcp_server.mcp_server import get_repository

        repo = get_repository()
        sol2 = CandidateSolution(
            title="Solution 2",
            hypothesis="Hypothesis 2",
            outcome_ids=[outcome_id],
            status=CandidateStatus.ACCEPTED,
        )
        repo.add_candidate(sol2)

        result = await client.call_tool("list_solutions", {"job_id": job_id, "status": "proposed"})
        solutions = json.loads(_text(result))
        assert len(solutions) == 1
        assert solutions[0]["id"] == sol1_id


@pytest.mark.asyncio
async def test_list_solutions_unknown_job_reports_not_found() -> None:
    async with Client(mcp) as client:
        result = await client.call_tool("list_solutions", {"job_id": "missing"})
    assert "Job not found: missing" in _text(result)


@pytest.mark.asyncio
async def test_list_solutions_rejects_unknown_status() -> None:
    async with Client(mcp) as client:
        result = await client.call_tool("list_solutions", {"status": "invalid"})
    payload = json.loads(_text(result))
    assert payload["message"].startswith("Error: unknown candidate solution status: invalid")
    assert "Valid values: proposed, accepted, rejected, merged, parked" in payload["message"]


@pytest.mark.asyncio
async def test_update_solution_requires_at_least_one_field() -> None:
    async with Client(mcp) as client:
        job_id, outcome_id = await _setup_job_and_outcome(client)
        sol_id = await _create_solution(client, job_id, outcome_id)
        result = await client.call_tool("update_solution", {"solution_id": sol_id})
    payload = json.loads(_text(result))
    assert payload["message"] == "Error: update_solution requires at least one field"


@pytest.mark.asyncio
async def test_update_solution_rejects_unknown_status() -> None:
    async with Client(mcp) as client:
        job_id, outcome_id = await _setup_job_and_outcome(client)
        sol_id = await _create_solution(client, job_id, outcome_id)
        result = await client.call_tool(
            "update_solution", {"solution_id": sol_id, "status": "invalid"}
        )
    payload = json.loads(_text(result))
    assert "unknown candidate solution status: invalid" in payload["message"]
    assert "Valid values: proposed, accepted, rejected, merged, parked" in payload["message"]


@pytest.mark.asyncio
async def test_update_solution_not_found_reports_error() -> None:
    async with Client(mcp) as client:
        result = await client.call_tool(
            "update_solution", {"solution_id": "missing", "title": "New Title"}
        )
    payload = json.loads(_text(result))
    assert "CandidateSolution with ID missing not found" in payload["error"]["message"]


@pytest.mark.asyncio
async def test_update_solution_updates_fields() -> None:
    async with Client(mcp) as client:
        job_id, outcome_id = await _setup_job_and_outcome(client)
        sol_id = await _create_solution(client, job_id, outcome_id)
        result = await client.call_tool(
            "update_solution",
            {"solution_id": sol_id, "status": "accepted", "title": "New Title"},
        )
    solution = json.loads(_text(result))
    assert solution["id"] == sol_id
    assert solution["status"] == "accepted"
    assert solution["title"] == "New Title"
    assert solution["hypothesis"] == "Test hypothesis"  # unchanged


@pytest.mark.asyncio
async def test_extract_then_list_candidates() -> None:
    async with Client(mcp) as client:
        interview_id, quote_id = await _quote(client)
        extracted = json.loads(
            _text(await client.call_tool("extract_candidates", {"quote_id": quote_id}))
        )

        listed = json.loads(
            _text(await client.call_tool("list_candidates", {"interview_id": interview_id}))
        )

    assert extracted
    assert len(listed) == len(extracted)
    assert all(c["quote_id"] == quote_id for c in listed)


@pytest.mark.asyncio
async def test_extract_is_idempotent_over_mcp() -> None:
    async with Client(mcp) as client:
        _, quote_id = await _quote(client)
        await client.call_tool("extract_candidates", {"quote_id": quote_id})
        second = json.loads(
            _text(await client.call_tool("extract_candidates", {"quote_id": quote_id}))
        )

    assert second == []


@pytest.mark.asyncio
async def test_extract_unknown_quote_reports_not_found() -> None:
    async with Client(mcp) as client:
        result = await client.call_tool("extract_candidates", {"quote_id": "missing"})
    assert _text(result) == "Error: Quote with ID missing not found."


@pytest.mark.asyncio
async def test_update_candidate_reports_unknown_status() -> None:
    async with Client(mcp) as client:
        _, quote_id = await _quote(client)
        candidates = json.loads(
            _text(await client.call_tool("extract_candidates", {"quote_id": quote_id}))
        )
        result = await client.call_tool(
            "update_candidate", {"candidate_id": candidates[0]["id"], "status": "sideways"}
        )
    payload = json.loads(_text(result))
    assert payload["message"] == "Error: unknown candidate status: sideways"
    assert payload["error"] == error_envelope(ValueError("unknown candidate status: sideways"))


@pytest.mark.asyncio
async def test_get_and_delete_candidate() -> None:
    async with Client(mcp) as client:
        _, quote_id = await _quote(client)
        candidates = json.loads(
            _text(await client.call_tool("extract_candidates", {"quote_id": quote_id}))
        )
        candidate_id = candidates[0]["id"]

        fetched = json.loads(
            _text(await client.call_tool("get_candidate", {"candidate_id": candidate_id}))
        )
        deleted = _text(await client.call_tool("delete_candidate", {"candidate_id": candidate_id}))
        missing = _text(await client.call_tool("get_candidate", {"candidate_id": candidate_id}))

    assert fetched["id"] == candidate_id
    assert deleted == f"Candidate deleted successfully: {candidate_id}"
    payload = json.loads(missing)
    assert payload["error"]["message"] == f"Candidate with ID {candidate_id} not found."


@pytest.mark.asyncio
async def test_duplicates_then_merge_group() -> None:
    async with Client(mcp) as client:
        await client.call_tool("add_job", {"name": "Onboard"})
        jobs = json.loads(_text(await client.call_tool("get_jobs", {})))
        interview = _json_after_prefix(
            _text(
                await client.call_tool(
                    "add_interview",
                    {"title": "T", "participant_label": "Ana", "job_id": jobs[0]["id"]},
                )
            )
        )
        ids = []
        for text in (QUOTE, "Onboarding a new hire takes days."):
            quote = _json_after_prefix(
                _text(
                    await client.call_tool(
                        "add_quote", {"interview_id": interview["id"], "text": text}
                    )
                )
            )
            extracted = json.loads(
                _text(await client.call_tool("extract_candidates", {"quote_id": quote["id"]}))
            )
            ids.append(extracted[0]["id"])

        # Extraction is deterministic but not necessarily a paraphrase pair, so
        # pin the two statements to the same need before suggesting.
        statements = (
            "Minimize the time it takes to onboard a new hire when they start.",
            "Minimize the time it takes to onboard a new hire when starting.",
        )
        for candidate_id, statement in zip(ids, statements, strict=True):
            await client.call_tool(
                "update_candidate",
                {"candidate_id": candidate_id, "status": "proposed", "statement": statement},
            )

        groups = json.loads(_text(await client.call_tool("suggest_duplicate_candidates", {})))
        assert groups["groups"] == [sorted(ids)]

        outcome = _json_after_prefix(
            _text(
                await client.call_tool(
                    "add_outcome",
                    {"job_id": jobs[0]["id"], "statement": statements[0]},
                )
            )
        )
        merged = json.loads(
            _text(
                await client.call_tool(
                    "merge_candidates", {"target_id": outcome["id"], "merged_ids": ids}
                )
            )
        )
        repeated = json.loads(
            _text(
                await client.call_tool(
                    "merge_candidates", {"target_id": outcome["id"], "merged_ids": ids}
                )
            )
        )

    assert len(merged["evidence"]) == 2
    assert {row["outcome_id"] for row in merged["evidence"]} == {outcome["id"]}
    assert [item["status"] for item in merged["merged"]] == ["merged", "merged"]
    assert repeated["evidence"] == []
    assert repeated["merged"] == []


@pytest.mark.asyncio
async def test_suggest_duplicates_rejects_an_out_of_range_threshold() -> None:
    async with Client(mcp) as client:
        result = await client.call_tool("suggest_duplicate_candidates", {"threshold": 2.0})
    assert "threshold must be between 0 and 1" in _text(result)


@pytest.mark.asyncio
async def test_list_candidates_rejects_unknown_status() -> None:
    async with Client(mcp) as client:
        result = await client.call_tool("list_candidates", {"status": "nope"})
    payload = json.loads(_text(result))
    assert payload["message"] == "Error: unknown candidate status: nope"
    assert payload["error"] == error_envelope(ValueError("unknown candidate status: nope"))


@pytest.mark.asyncio
async def test_list_solutions_returns_empty_when_none() -> None:
    async with Client(mcp) as client:
        payload = json.loads(_text(await client.call_tool("list_solutions", {})))
    assert payload == []


@pytest.mark.asyncio
async def test_list_solutions_returns_added() -> None:
    from agentic_odi_core.models import CandidateSolution
    from agentic_odi_mcp_server import get_service

    get_service().repo.add_candidate(
        CandidateSolution(title="Guided setup", hypothesis="Reduces time to first value")
    )

    async with Client(mcp) as client:
        payload = json.loads(_text(await client.call_tool("list_solutions", {})))

    assert len(payload) == 1
    assert payload[0]["title"] == "Guided setup"


@pytest.mark.asyncio
async def test_update_solution_changes_status() -> None:
    from agentic_odi_core.models import CandidateSolution
    from agentic_odi_mcp_server import get_service

    created = get_service().repo.add_candidate(
        CandidateSolution(title="Guided setup", hypothesis="Reduces time to first value")
    )

    async with Client(mcp) as client:
        updated = json.loads(
            _text(
                await client.call_tool(
                    "update_solution",
                    {"solution_id": created.id, "status": "accepted"},
                )
            )
        )

    assert updated["status"] == "accepted"


@pytest.mark.asyncio
async def test_update_solution_unknown_reports_not_found() -> None:
    async with Client(mcp) as client:
        result = await client.call_tool(
            "update_solution", {"solution_id": "missing", "status": "accepted"}
        )
    text = _text(result)
    payload = json.loads(text)
    assert payload["message"] == "Error: CandidateSolution with ID missing not found."


@pytest.mark.asyncio
async def test_solution_lifecycle_over_mcp() -> None:
    """A solution created in the store lists, filters and moves status over MCP."""
    from agentic_odi_core.models import CandidateSolution
    from agentic_odi_mcp_server import mcp_server

    job = mcp_server.get_service().add_job("Onboard a customer")
    outcome = mcp_server.get_service().add_outcome(
        job.id, "Minimize the time it takes to onboard when signing up"
    )
    solution = mcp_server.get_repository().add_candidate(
        CandidateSolution(
            title="Guided setup", hypothesis="Shorter setup", outcome_ids=[outcome.id]
        )
    )

    async with Client(mcp) as client:
        listed = json.loads(_text(await client.call_tool("list_solutions", {"job_id": job.id})))
        updated = json.loads(
            _text(
                await client.call_tool(
                    "update_solution", {"solution_id": solution.id, "status": "accepted"}
                )
            )
        )
        accepted = json.loads(
            _text(await client.call_tool("list_solutions", {"status": "accepted"}))
        )
        refused = await client.call_tool(
            "update_solution", {"solution_id": solution.id, "status": "shipped"}
        )

    assert [item["title"] for item in listed] == ["Guided setup"]
    assert updated["status"] == "accepted"
    assert [item["id"] for item in accepted] == [solution.id]
    assert "shipped" in _text(refused)
