"""Branch coverage for MCP tool prompts, errors, and full updates."""

from __future__ import annotations

import json
import re

import pytest
from agentic_odi_mcp_server import mcp
from agentic_odi_mcp_server import mcp_server as server
from fastmcp import Client
from mcp.types import TextContent
from mcp_failures import failure, sentence


def _text(result) -> str:
    content = result.content[0]
    assert isinstance(content, TextContent)
    return content.text


def _extract_id(text: str) -> str:
    match = re.search(r'"id"\s*:\s*"([^"]+)"', text)
    assert match is not None
    return match.group(1)


def _payload(text: str) -> dict:
    match = re.search(r"({.*})", text, re.DOTALL)
    assert match is not None
    return json.loads(match.group(1))


def _customer_value() -> dict:
    return {
        "direction": "minimize",
        "unit_of_measure": "time",
        "object_of_control": "to resolve setup errors",
        "statement": "Minimize the time to resolve setup errors",
        "importance": 8.5,
        "satisfaction": 3.5,
    }


def _business_value() -> dict:
    return {"category": "cost_reduction", "statement": "Saves engineering hours"}


async def _create_customer_outcome(client: Client) -> str:
    await client.call_tool("add_job", {"name": "Onboard"})
    jobs = json.loads(_text(await client.call_tool("get_jobs", {})))
    job_id = jobs[0]["id"]
    result = await client.call_tool(
        "add_customer_outcome",
        {
            "job_id": job_id,
            "customer_value": _customer_value(),
            "business_value": _business_value(),
        },
    )
    return _extract_id(_text(result))


@pytest.mark.asyncio
async def test_assistant_prompt_is_registered(
    mcp,
) -> None:
    async with Client(mcp) as client:
        prompts = await client.list_prompts()
        result = await client.get_prompt("odi_assistant_prompt")

    assert [prompt.name for prompt in prompts] == ["odi_assistant_prompt"]
    assert getattr(result.messages[0].content, "text", None) == server.ODI_ASSISTANT_PROMPT


@pytest.mark.asyncio
async def test_add_outcome_rejects_out_of_range_scores(
    mcp,
) -> None:
    async with Client(mcp) as client:
        await client.call_tool("add_job", {"name": "Onboard"})
        jobs = json.loads(_text(await client.call_tool("get_jobs", {})))

        result = await client.call_tool(
            "add_outcome",
            {
                "job_id": jobs[0]["id"],
                "statement": "Minimize onboarding time",
                "importance": 11.0,
                "satisfaction": 5.0,
            },
        )

    text = _text(result)
    assert failure(text).code.value == "out_of_range"
    assert sentence(text) == "Error: importance and satisfaction must be between 1.0 and 10.0"


@pytest.mark.asyncio
async def test_add_outcome_rejects_a_skip_without_a_reason(
    mcp,
) -> None:
    async with Client(mcp) as client:
        await client.call_tool("add_job", {"name": "Onboard"})
        jobs = json.loads(_text(await client.call_tool("get_jobs", {})))

        result = await client.call_tool(
            "add_outcome",
            {
                "job_id": jobs[0]["id"],
                "statement": "Minimize the time it takes to onboard when they sign up",
                "importance": 8.0,
                "satisfaction": 5.0,
                "claim_check": {
                    "asked": ["What does it cost?"],
                    "skips": [{"question": "What does it cost?", "reason": ""}],
                },
            },
        )

    text = _text(result)
    assert failure(text).code.value == "validation"
    assert sentence(text).startswith("Error:")
    assert "reason" in sentence(text)


@pytest.mark.asyncio
async def test_add_customer_outcome_reports_validation_errors(
    mcp,
) -> None:
    async with Client(mcp) as client:
        await client.call_tool("add_job", {"name": "Onboard"})
        jobs = json.loads(_text(await client.call_tool("get_jobs", {})))

        result = await client.call_tool(
            "add_customer_outcome",
            {
                "job_id": jobs[0]["id"],
                "customer_value": {**_customer_value(), "direction": "sideways"},
                "business_value": _business_value(),
            },
        )

    text = _text(result)
    assert failure(text).code.value == "validation"
    assert sentence(text).startswith("Error: ")


@pytest.mark.asyncio
async def test_update_customer_outcome_reports_missing_ids(
    mcp,
) -> None:
    async with Client(mcp) as client:
        result = await client.call_tool(
            "update_customer_outcome", {"outcome_id": "missing", "importance": 9.0}
        )

    text = _text(result)
    assert failure(text).code.value == "not_found"
    assert sentence(text) == "Customer outcome not found: missing"


@pytest.mark.asyncio
async def test_update_customer_outcome_applies_every_field(
    mcp,
) -> None:
    async with Client(mcp) as client:
        outcome_id = await _create_customer_outcome(client)

        result = await client.call_tool(
            "update_customer_outcome",
            {
                "outcome_id": outcome_id,
                "direction": "maximize",
                "unit_of_measure": "hours",
                "object_of_control": "throughput",
                "contextual_clarifier": "during onboarding",
                "statement": "Maximize onboarding throughput",
                "importance": 9.0,
                "satisfaction": 2.0,
                "category": "retention",
                "business_statement": "Keeps customers",
                "detail": "Expansion revenue",
                "estimated_annual_value": 120000.0,
                "confidence": 0.8,
                "step_id": "step-1",
            },
        )

    data = _payload(_text(result))
    assert data["customer_value"]["direction"] == "maximize"
    assert data["customer_value"]["unit_of_measure"] == "hours"
    assert data["customer_value"]["object_of_control"] == "throughput"
    assert data["customer_value"]["contextual_clarifier"] == "during onboarding"
    assert data["customer_value"]["statement"] == "Maximize onboarding throughput"
    assert data["customer_value"]["importance"] == 9.0
    assert data["customer_value"]["satisfaction"] == 2.0
    assert data["business_value"]["category"] == "retention"
    assert data["business_value"]["statement"] == "Keeps customers"
    assert data["business_value"]["detail"] == "Expansion revenue"
    assert data["business_value"]["estimated_annual_value"] == 120000.0
    assert data["business_value"]["confidence"] == 0.8
    assert data["step_id"] == "step-1"


@pytest.mark.asyncio
async def test_update_customer_outcome_reports_validation_errors(
    mcp,
) -> None:
    async with Client(mcp) as client:
        outcome_id = await _create_customer_outcome(client)

        result = await client.call_tool(
            "update_customer_outcome",
            {"outcome_id": outcome_id, "category": "not-a-category"},
        )

    text = _text(result)
    assert failure(text).code.value == "validation"
    assert sentence(text).startswith("Error: ")


@pytest.mark.asyncio
async def test_delete_customer_outcome_reports_missing_ids(
    mcp,
) -> None:
    async with Client(mcp) as client:
        result = await client.call_tool("delete_customer_outcome", {"outcome_id": "missing"})

    text = _text(result)
    assert failure(text).code.value == "not_found"
    assert sentence(text) == "Customer outcome not found: missing"


def _capture_uvicorn(monkeypatch) -> list[dict]:
    """Record what ``server.main`` hands to the server instead of listening.

    Without this the test would bind a real socket and never return, because
    ``main`` now serves an ASGI app it builds itself.
    """
    calls: list[dict] = []
    monkeypatch.setattr(
        server.uvicorn,
        "run",
        lambda app, **kwargs: calls.append({"app": app, **kwargs}),
    )
    monkeypatch.setattr(server, "_configured_token", lambda: "test-token")
    # The merged entry point builds its own store (ADR 0011); the test serves the
    # module's server so no repository is opened on disk.
    monkeypatch.setattr(server, "create_server", lambda: server.mcp)
    return calls


def test_main_serves_the_token_gated_app(monkeypatch) -> None:
    calls = _capture_uvicorn(monkeypatch)

    server.main([])

    assert calls[0]["host"] == "127.0.0.1"
    assert calls[0]["port"] == 8000
    # The gate is the point of the change: an app served without it is not gated.
    assert isinstance(calls[0]["app"], server._AuthMiddleware)
    assert calls[0]["app"].token == "test-token"


def test_main_passes_an_explicit_port_through(monkeypatch) -> None:
    calls = _capture_uvicorn(monkeypatch)

    server.main(["--port", "8010"])

    assert calls[0]["port"] == 8010


@pytest.mark.asyncio
async def test_open_study_reports_a_missing_job_as_an_envelope(
    mcp,
) -> None:
    async with Client(mcp) as client:
        result = await client.call_tool(
            "open_study", {"job_id": "missing", "name": "Q3 sweep", "wave": 1}
        )

    text = _text(result)
    assert failure(text).code.value == "not_found"
    assert sentence(text) == "Job not found: missing"


async def _add_outcome(client: Client, **overrides: object) -> str:
    await client.call_tool("add_job", {"name": "Onboard"})
    jobs = json.loads(_text(await client.call_tool("get_jobs", {})))
    arguments: dict[str, object] = {
        "job_id": jobs[0]["id"],
        "statement": "Minimize the time it takes to onboard a new engineer when they join",
        "importance": 8.0,
        "satisfaction": 6.0,
        "claim_check": {"asked": ["How often does onboarding stall?"], "answers": ["Weekly"]},
    }
    arguments.update(overrides)
    result = await client.call_tool("add_outcome", arguments)
    return _extract_id(_text(result))


@pytest.mark.asyncio
async def test_get_outcome_history_lists_a_snapshot_per_change() -> None:
    async with Client(mcp) as client:
        outcome_id = await _add_outcome(client, note="first pass")
        await client.call_tool(
            "update_outcome", {"outcome_id": outcome_id, "satisfaction": 4.0, "note": "after"}
        )

        result = await client.call_tool("get_outcome_history", {"outcome_id": outcome_id})

    history = json.loads(_text(result))
    assert [snapshot["satisfaction"] for snapshot in history] == [6.0, 4.0]
    assert [snapshot["note"] for snapshot in history] == ["first pass", "after"]
    assert all(snapshot["outcome_id"] == outcome_id for snapshot in history)


@pytest.mark.asyncio
async def test_get_outcome_history_reports_missing_ids() -> None:
    async with Client(mcp) as client:
        result = await client.call_tool("get_outcome_history", {"outcome_id": "missing"})

    text = _text(result)
    assert failure(text).code.value == "not_found"
    assert sentence(text) == "Error: Outcome with ID missing not found."


@pytest.mark.asyncio
async def test_update_outcome_reports_an_over_long_note() -> None:
    async with Client(mcp) as client:
        outcome_id = await _add_outcome(client)
        result = await client.call_tool(
            "update_outcome", {"outcome_id": outcome_id, "note": "x" * 501}
        )

    text = _text(result)
    assert failure(text).code.value == "out_of_range"
    assert sentence(text) == "Error: note must be 500 characters or fewer"


@pytest.mark.asyncio
async def test_add_interview_reports_a_missing_job_as_a_typed_failure() -> None:
    async with Client(mcp) as client:
        result = await client.call_tool(
            "add_interview",
            {"title": "Ana — onboarding", "participant_label": "Ana", "job_id": "missing"},
        )

    text = _text(result)
    assert failure(text).code.value == "not_found"
    assert sentence(text) == "Job not found: missing"


def test_main_builds_the_store_before_serving(mcp, monkeypatch) -> None:
    """The entry point is where the store is built (ADR 0011), before validation."""
    calls: list[object] = []

    def _create_server() -> object:
        calls.append("create")
        return mcp

    monkeypatch.setattr(server, "create_server", _create_server)
    monkeypatch.setattr(server, "validate_at_startup", lambda *_: calls.append("validate"))
    monkeypatch.setattr(server, "setup_graceful_shutdown", lambda: None)
    monkeypatch.setattr(server.uvicorn, "run", lambda app, **kwargs: calls.append("run"))
    monkeypatch.setattr(server, "_configured_token", lambda: "")

    server.main([])

    assert calls == ["create", "validate", "run"]
