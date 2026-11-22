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
                    {"candidate_id": created.id, "status": "accepted"},
                )
            )
        )

    assert updated["status"] == "accepted"


@pytest.mark.asyncio
async def test_update_solution_unknown_reports_not_found() -> None:
    async with Client(mcp) as client:
        result = await client.call_tool(
            "update_solution", {"candidate_id": "missing", "status": "accepted"}
        )
    text = _text(result)
    assert text == "Error: Outcome candidate with ID missing not found."
