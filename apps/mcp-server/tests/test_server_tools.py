import ast
import inspect
import json
import re
from typing import cast
from uuid import uuid4

import pytest
from agentic_odi_connectors import Connector
from agentic_odi_connectors.models import ConnectorConfig, LinkPreviewData
from agentic_odi_connectors.registry import ConnectorNotFoundError
from agentic_odi_core.contract import TOOL_SPECS, ToolEffect
from agentic_odi_mcp_server import mcp, mcp_server
from fastmcp import Client
from mcp.types import TextContent
from mcp_failures import failure, sentence


def _extract_id(result_text: str) -> str | None:
    match = re.search(r'"id"\s*:\s*"([^"]+)"', result_text)
    return match.group(1) if match else None


def _claim_check() -> dict:
    """A minimal, honest claim check: a question and the answer it produced."""
    return {
        "asked": ["How often does this happen?"],
        "answers": ["Every week"],
    }


@pytest.mark.asyncio
async def test_get_jobs_lists_created_jobs():
    async with Client(mcp) as client:
        # Create multiple jobs
        job_names = ["Job One", "Job Two"]
        for name in job_names:
            result = await client.call_tool(
                "add_job", {"name": name, "description": f"{name} description"}
            )
            text = result.content[0].text
            assert "Job created successfully" in text

        list_result = await client.call_tool("get_jobs", {})
        list_text = list_result.content[0].text

        # get_jobs returns a JSON array string
        jobs_data = json.loads(list_text)
        assert isinstance(jobs_data, list)
        returned_names = {job["name"] for job in jobs_data}
        assert returned_names == set(job_names)


@pytest.mark.asyncio
async def test_get_job_success_returns_matching_job():
    async with Client(mcp) as client:
        create_res = await client.call_tool(
            "add_job",
            {"name": "Music", "description": "Listen to music on the go"},
        )
        create_text = create_res.content[0].text
        job_id = _extract_id(create_text)
        assert job_id is not None

        get_res = await client.call_tool("get_job", {"job_id": job_id})
        get_text = get_res.content[0].text
        job_data = json.loads(get_text)

        assert job_data["id"] == job_id
        assert job_data["name"] == "Music"
        assert job_data["description"] == "Listen to music on the go"


@pytest.mark.asyncio
async def test_get_job_not_found_returns_error_message():
    async with Client(mcp) as client:
        random_id = str(uuid4())
        res = await client.call_tool("get_job", {"job_id": random_id})
        text = res.content[0].text
        assert failure(text).code.value == "not_found"
        assert sentence(text) == f"Error: Job with ID {random_id} not found."


@pytest.mark.asyncio
async def test_add_outcome_job_not_found_returns_error():
    async with Client(mcp) as client:
        random_id = str(uuid4())
        res = await client.call_tool(
            "add_outcome",
            {
                "job_id": random_id,
                "statement": "Some outcome",
                "importance": 5.0,
                "satisfaction": 3.0,
            },
        )
        text = res.content[0].text
        assert failure(text).code.value == "not_found"
        assert sentence(text) == f"Error: Job with ID {random_id} not found."


@pytest.mark.asyncio
async def test_get_job_map_job_not_found_returns_error():
    async with Client(mcp) as client:
        random_id = str(uuid4())
        res = await client.call_tool("get_job_map", {"job_id": random_id})
        text = res.content[0].text
        assert failure(text).code.value == "not_found"
        assert sentence(text) == f"Error: Job with ID {random_id} not found."


@pytest.mark.asyncio
async def test_get_outcomes_job_not_found_returns_error():
    async with Client(mcp) as client:
        random_id = str(uuid4())
        res = await client.call_tool("get_outcomes", {"job_id": random_id})
        text = res.content[0].text
        assert failure(text).code.value == "not_found"
        assert sentence(text) == f"Error: Job with ID {random_id} not found."


@pytest.mark.asyncio
async def test_add_outcome_requires_both_scores():
    async with Client(mcp) as client:
        # First create a job
        create_res = await client.call_tool("add_job", {"name": "Job", "description": "Desc"})
        job_id = _extract_id(create_res.content[0].text)
        assert job_id is not None

        # Add an outcome with both scores and the claim check behind them
        outcome_res = await client.call_tool(
            "add_outcome",
            {
                "job_id": job_id,
                "statement": "Minimize the time it takes to deploy when releasing",
                "importance": 7.0,
                "satisfaction": 3.0,
                "claim_check": _claim_check(),
            },
        )
        outcome_text = outcome_res.content[0].text
        assert "Outcome created successfully" in outcome_text

        match = re.search(r"({.*})", outcome_text, re.DOTALL)
        outcome_data = json.loads(match.group(1)) if match else {}

        # 7.0 + max(7.0 - 3.0, 0) = 11.0
        assert outcome_data.get("opportunity_score") == 11.0


@pytest.mark.asyncio
async def test_add_outcome_description_puts_three_questions_before_the_score():
    #: The docstring below the tool is what the model reads before it decides to
    #: call it, so the interview requirement has to be in it, not only in the gate.
    async with Client(mcp) as client:
        tool = {item.name: item for item in await client.list_tools()}["add_outcome"]

    assert "three questions" in tool.description
    assert "never answer your own question" in tool.description


@pytest.mark.asyncio
async def test_add_outcome_refuses_a_score_without_a_claim_check():
    async with Client(mcp) as client:
        create_res = await client.call_tool("add_job", {"name": "Job", "description": "Desc"})
        job_id = _extract_id(create_res.content[0].text)
        assert job_id is not None

        res = await client.call_tool(
            "add_outcome",
            {
                "job_id": job_id,
                "statement": "Minimize the time it takes to deploy when releasing",
                "importance": 7.0,
                "satisfaction": 3.0,
            },
        )

        text = res.content[0].text
        assert failure(text).code.value == "validation"
        assert sentence(text).startswith("Error:")
        assert "claim_check" in sentence(text)
        assert "ask" in sentence(text).lower()
        # Nothing was written.
        listed = await client.call_tool("get_outcomes", {"job_id": job_id})
        assert json.loads(listed.content[0].text) == []


@pytest.mark.asyncio
async def test_add_outcome_accepts_an_unscored_outcome():
    async with Client(mcp) as client:
        create_res = await client.call_tool("add_job", {"name": "Job", "description": "Desc"})
        job_id = _extract_id(create_res.content[0].text)
        assert job_id is not None

        res = await client.call_tool(
            "add_outcome",
            {
                "job_id": job_id,
                "statement": "Minimize the time it takes to deploy when releasing",
            },
        )

        assert "Outcome created successfully" in res.content[0].text


@pytest.mark.asyncio
async def test_add_outcome_rejects_a_vague_statement_with_the_fix():
    async with Client(mcp) as client:
        create_res = await client.call_tool("add_job", {"name": "Job", "description": "Desc"})
        job_id = _extract_id(create_res.content[0].text)

        res = await client.call_tool(
            "add_outcome",
            {
                "job_id": job_id,
                "statement": "Make it faster",
                "importance": 8.0,
                "satisfaction": 4.0,
                "claim_check": _claim_check(),
            },
        )

        text = res.content[0].text
        assert failure(text).code.value == "validation"
        assert sentence(text).startswith("Error: Outcome statement does not match the ODI format")
        assert "Minimize" in sentence(text)


@pytest.mark.asyncio
async def test_get_odi_framework_guidelines_includes_expected_sections():
    async with Client(mcp) as client:
        res = await client.call_tool("get_odi_framework_guidelines", {})
        text = res.content[0].text

        assert "Stage 1: Define Intent" in text
        assert "Stage 2: Capture Desired Outcomes" in text
        assert "Stage 3: Build the Job Map" in text
        # Mention of key tools
        assert "add_job" in text
        assert "add_outcome" in text
        assert "add_step" in text


@pytest.mark.asyncio
async def test_add_step_accepts_the_eight_job_map_stages():
    async with Client(mcp) as client:
        created = await client.call_tool("add_job", {"name": "Deploy a service"})
        job_id = _extract_id(created.content[0].text)
        assert job_id is not None

        await client.call_tool(
            "add_outcome",
            {
                "job_id": job_id,
                "statement": "Minimize the time to deploy a service when the build is ready",
                "importance": 8.0,
                "satisfaction": 4.0,
                "claim_check": _claim_check(),
            },
        )
        stages = (
            "define",
            "locate",
            "prepare",
            "confirm",
            "execute",
            "monitor",
            "modify",
            "conclude",
        )
        for order, stage in enumerate(stages, start=1):
            result = await client.call_tool(
                "add_step",
                {"job_id": job_id, "name": f"stage {order}", "order": order, "stage": stage},
            )
            assert "Step created successfully" in result.content[0].text

        listed = await client.call_tool("get_job_map", {"job_id": job_id})
        assert [step["order"] for step in json.loads(listed.content[0].text)] == list(range(1, 9))


@pytest.mark.asyncio
async def test_add_step_rejects_an_order_outside_the_job_map():
    async with Client(mcp) as client:
        created = await client.call_tool("add_job", {"name": "Deploy a service"})
        job_id = _extract_id(created.content[0].text)
        assert job_id is not None
        await client.call_tool(
            "add_outcome",
            {
                "job_id": job_id,
                "statement": "Minimize the time to deploy a service when the build is ready",
                "importance": 8.0,
                "satisfaction": 4.0,
                "claim_check": _claim_check(),
            },
        )

        result = await client.call_tool(
            "add_step", {"job_id": job_id, "name": "stage 9", "order": 9}
        )

        text = result.content[0].text
        assert failure(text).code.value == "out_of_range"
        assert "between 1 and 8" in sentence(text)


def _failure_payload(text: str) -> dict:
    """Read a failing tool's text the way the envelope makes it readable."""
    payload = json.loads(text)
    assert set(payload) == {"error", "message"}, payload
    return payload


@pytest.mark.asyncio
async def test_add_outcome_reports_a_missing_job_with_a_code():
    async with Client(mcp) as client:
        random_id = str(uuid4())
        res = await client.call_tool(
            "add_outcome", {"job_id": random_id, "statement": "Minimize the wait at the counter"}
        )
        payload = _failure_payload(res.content[0].text)

        assert payload["error"]["code"] == "not_found"
        assert payload["error"]["retryable"] is False
        assert payload["message"] == f"Error: Job with ID {random_id} not found."


@pytest.mark.asyncio
async def test_a_refused_score_range_carries_the_range_code():
    async with Client(mcp) as client:
        created = await client.call_tool("add_job", {"name": "Deploy a service"})
        job_id = _extract_id(created.content[0].text)
        assert job_id is not None

        res = await client.call_tool(
            "add_outcome",
            {
                "job_id": job_id,
                "statement": "Minimize the time to deploy a service",
                "importance": 11.0,
                "satisfaction": 4.0,
                "claim_check": _claim_check(),
            },
        )
        payload = _failure_payload(res.content[0].text)

        assert payload["error"]["code"] == "out_of_range"
        assert (
            payload["message"] == "Error: importance and satisfaction must be between 1.0 and 10.0"
        )


@pytest.mark.asyncio
async def test_a_successful_tool_returns_no_envelope():
    async with Client(mcp) as client:
        res = await client.call_tool(
            "add_job", {"name": "Music", "description": "Listen on the go"}
        )

        assert res.content[0].text.startswith("Job created successfully:")


@pytest.mark.asyncio
async def test_add_evidence_records_impact_and_confidence():
    async with Client(mcp) as client:
        create_res = await client.call_tool("add_job", {"name": "Job", "description": "Desc"})
        job_id = _extract_id(create_res.content[0].text)
        assert job_id is not None

        res = await client.call_tool(
            "add_evidence",
            {
                "source_name": "interview",
                "source_kind": "manual",
                "name": "Customer quote",
                "content": "It takes too long to deploy",
                "job_id": job_id,
                "impact": "high",
                "confidence": "verified",
            },
        )
        text = res.content[0].text
        assert "Evidence created successfully" in text
        match = re.search(r"({.*})", text, re.DOTALL)
        evidence_data = json.loads(match.group(1)) if match else {}
        assert evidence_data["impact"] == "high"
        assert evidence_data["confidence"] == "verified"


@pytest.mark.asyncio
async def test_add_evidence_applies_defaults_for_impact_and_confidence():
    async with Client(mcp) as client:
        create_res = await client.call_tool("add_job", {"name": "Job", "description": "Desc"})
        job_id = _extract_id(create_res.content[0].text)
        assert job_id is not None

        res = await client.call_tool(
            "add_evidence",
            {
                "source_name": "interview",
                "source_kind": "manual",
                "name": "Customer quote",
                "content": "It takes too long to deploy",
                "job_id": job_id,
            },
        )
        text = res.content[0].text
        assert "Evidence created successfully" in text
        match = re.search(r"({.*})", text, re.DOTALL)
        evidence_data = json.loads(match.group(1)) if match else {}
        assert evidence_data["impact"] == "medium"
        assert evidence_data["confidence"] == "claimed"


def _is_tool_handler(node: ast.FunctionDef) -> bool:
    for decorator in node.decorator_list:
        if isinstance(decorator, ast.Attribute) and decorator.attr == "tool":
            return True
    return False


def _reads_like_a_prose_error(unparsed: str) -> bool:
    text = unparsed.lstrip("fFr").strip("\"'")
    return text.startswith("Error:") or " not found:" in text


def test_no_handler_returns_a_bare_prose_error():
    """A failure that travels as prose is the bug this file exists to keep fixed."""
    tree = ast.parse(inspect.getsource(mcp_server))

    offenders: list[str] = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.FunctionDef) or not _is_tool_handler(node):
            continue
        for returned in ast.walk(node):
            if not isinstance(returned, ast.Return) or returned.value is None:
                continue
            unparsed = ast.unparse(returned.value)
            if _reads_like_a_prose_error(unparsed):
                offenders.append(f"mcp_server.py:{returned.lineno} {node.name} -> {unparsed}")

    assert not offenders, "bare prose error returns, which carry no code:\n" + "\n".join(offenders)


@pytest.mark.asyncio
async def test_links_add_then_list_returns_the_created_link():
    async with Client(mcp) as client:
        add_res = await client.call_tool(
            "links_add",
            {
                "source_type": "evidence",
                "source_id": "ev-1",
                "target_type": "outcome",
                "target_id": "out-1",
                "relationship_type": "evidence_for",
            },
        )
        link = json.loads(add_res.content[0].text)
        assert link["source_id"] == "ev-1"
        assert link["target_id"] == "out-1"
        assert link["relationship_type"] == "evidence_for"

        list_res = await client.call_tool("links_list", {})
        links = json.loads(list_res.content[0].text)
        assert [item["id"] for item in links] == [link["id"]]


@pytest.mark.asyncio
async def test_links_add_duplicate_pair_returns_conflict_and_keeps_one():
    async with Client(mcp) as client:
        args = {
            "source_type": "evidence",
            "source_id": "ev-1",
            "target_type": "outcome",
            "target_id": "out-1",
            "relationship_type": "evidence_for",
        }
        first = await client.call_tool("links_add", args)
        assert "error" not in json.loads(first.content[0].text)

        dup = await client.call_tool("links_add", args)
        text = dup.content[0].text
        assert failure(text).code.value == "conflict"

        list_res = await client.call_tool("links_list", {})
        links = json.loads(list_res.content[0].text)
        assert len(links) == 1


@pytest.mark.asyncio
async def test_links_remove_then_list_is_empty():
    async with Client(mcp) as client:
        add_res = await client.call_tool(
            "links_add",
            {
                "source_type": "evidence",
                "source_id": "ev-1",
                "target_type": "outcome",
                "target_id": "out-1",
                "relationship_type": "evidence_for",
            },
        )
        link_id = json.loads(add_res.content[0].text)["id"]

        remove_res = await client.call_tool("links_remove", {"link_id": link_id})
        assert json.loads(remove_res.content[0].text) is True

        list_res = await client.call_tool("links_list", {})
        assert json.loads(list_res.content[0].text) == []


@pytest.mark.asyncio
async def test_links_remove_unknown_id_returns_false():
    async with Client(mcp) as client:
        res = await client.call_tool("links_remove", {"link_id": str(uuid4())})
        assert json.loads(res.content[0].text) is False


@pytest.mark.asyncio
async def test_links_list_filters_by_relationship_type():
    async with Client(mcp) as client:
        await client.call_tool(
            "links_add",
            {
                "source_type": "evidence",
                "source_id": "ev-1",
                "target_type": "outcome",
                "target_id": "out-1",
                "relationship_type": "evidence_for",
            },
        )
        await client.call_tool(
            "links_add",
            {
                "source_type": "evidence",
                "source_id": "ev-2",
                "target_type": "outcome",
                "target_id": "out-2",
                "relationship_type": "relates_to",
            },
        )

        res = await client.call_tool("links_list", {"relationship_type": "relates_to"})
        links = json.loads(res.content[0].text)
        assert [link["source_id"] for link in links] == ["ev-2"]


STATEMENT = "Minimize the time it takes to ship when a release is cut"


async def _valid_outcome(client: Client, job_id: str, statement: str) -> str:
    res = await client.call_tool("add_outcome", {"job_id": job_id, "statement": statement})
    content = res.content[0]
    assert isinstance(content, TextContent)
    return cast(str, _extract_id(content.text))


@pytest.mark.asyncio
async def test_links_suggest_ranks_identical_statements_first():
    async with Client(mcp) as client:
        job = await client.call_tool("add_job", {"name": "Platform", "description": STATEMENT})
        job_id = _extract_id(job.content[0].text)

        match_id = await _valid_outcome(client, job_id, STATEMENT)
        unrelated_id = await _valid_outcome(client, job_id, "Maximize revenue per account")

        res = await client.call_tool("links_suggest", {"source_type": "job", "source_id": job_id})
        suggestions = json.loads(res.content[0].text)
        assert [s["target_id"] for s in suggestions] == [match_id]
        first = suggestions[0]
        assert 0.0 <= first["confidence"] <= 1.0
        assert round(first["confidence"], 2) == first["confidence"]
        shared = first["reason"].removeprefix("shared terms: ").split(", ")
        assert len(shared) <= 3
        assert unrelated_id not in {s["target_id"] for s in suggestions}


@pytest.mark.asyncio
async def test_links_suggest_excludes_already_linked_pairs():
    async with Client(mcp) as client:
        job = await client.call_tool("add_job", {"name": "Platform", "description": STATEMENT})
        job_id = _extract_id(job.content[0].text)
        match_id = await _valid_outcome(client, job_id, STATEMENT)

        await client.call_tool(
            "links_add",
            {
                "source_type": "job",
                "source_id": job_id,
                "target_type": "outcome",
                "target_id": match_id,
                "relationship_type": "relates_to",
            },
        )

        res = await client.call_tool("links_suggest", {"source_type": "job", "source_id": job_id})
        suggestions = json.loads(res.content[0].text)
        assert match_id not in {s["target_id"] for s in suggestions}


@pytest.mark.asyncio
async def test_links_suggest_is_deterministic():
    async with Client(mcp) as client:
        job = await client.call_tool("add_job", {"name": "Platform", "description": STATEMENT})
        job_id = _extract_id(job.content[0].text)
        await _valid_outcome(client, job_id, STATEMENT)
        await _valid_outcome(client, job_id, STATEMENT)
        first = await client.call_tool("links_suggest", {"source_type": "job", "source_id": job_id})
        second = await client.call_tool(
            "links_suggest", {"source_type": "job", "source_id": job_id}
        )
        assert first.content[0].text == second.content[0].text


@pytest.mark.asyncio
async def test_links_suggest_clamps_max_suggestions_to_twenty():
    async with Client(mcp) as client:
        job = await client.call_tool("add_job", {"name": "Platform", "description": STATEMENT})
        job_id = _extract_id(job.content[0].text)
        for _ in range(25):
            await _valid_outcome(client, job_id, STATEMENT)

        res = await client.call_tool(
            "links_suggest",
            {"source_type": "job", "source_id": job_id, "max_suggestions": 50},
        )
        suggestions = json.loads(res.content[0].text)
        assert len(suggestions) == 20


def test_links_suggest_is_a_read_tool():
    assert TOOL_SPECS["links_suggest"].effect is ToolEffect.READ


# --- links_add preview cache (#1010) -----------------------------------------


class _StubPreviewConnector:
    """A connector whose ``preview`` returns a fixed value or raises."""

    def __init__(self, *, data=None, exc=None):
        self._data = data
        self._exc = exc
        self.preview_calls = 0

    async def preview(self, external_id):
        self.preview_calls += 1
        if self._exc is not None:
            raise self._exc
        return self._data


class _StubRegistry:
    """A ``ConnectorRegistry`` stand-in that returns one config or 404s."""

    def __init__(self, config):
        self._config = config

    def get(self, name):
        if self._config is None:
            raise ConnectorNotFoundError(name)
        return self._config


def _patch_connector(monkeypatch, *, connector, config):
    monkeypatch.setattr("agentic_odi_connectors.factory.build_connector", lambda _cfg: connector)
    monkeypatch.setattr(
        "agentic_odi_connectors.registry.ConnectorRegistry",
        lambda _path: _StubRegistry(config),
    )


def _link_args(**overrides):
    args = {
        "source_type": "evidence",
        "source_id": "ev-1",
        "target_type": "outcome",
        "target_id": "out-1",
        "relationship_type": "evidence_for",
    }
    args.update(overrides)
    return args


@pytest.mark.asyncio
async def test_links_add_caches_preview_from_the_named_connector(monkeypatch):
    data = LinkPreviewData(
        title="LIN-123 — In review",
        status="In review",
        url="https://linear.app/acme/issue/LIN-123",
    )
    connector = _StubPreviewConnector(data=data)
    _patch_connector(
        monkeypatch,
        connector=connector,
        config=ConnectorConfig(name="linear", kind="rest", enabled=True),
    )

    async with Client(mcp) as client:
        res = await client.call_tool(
            "links_add", _link_args(external_system="linear", external_id="LIN-123")
        )

    link = json.loads(res.content[0].text)
    assert connector.preview_calls == 1
    assert link["preview"]["title"] == "LIN-123 — In review"
    assert link["preview"]["status"] == "In review"
    assert set(link["preview"]) == {"title", "status", "url", "fetched_at"}


@pytest.mark.asyncio
async def test_links_add_degraded_connector_still_creates_the_link(monkeypatch):
    connector = _StubPreviewConnector(exc=RuntimeError("boom"))
    _patch_connector(
        monkeypatch,
        connector=connector,
        config=ConnectorConfig(name="linear", kind="rest", enabled=True),
    )

    async with Client(mcp) as client:
        res = await client.call_tool(
            "links_add", _link_args(external_system="linear", external_id="LIN-123")
        )

    link = json.loads(res.content[0].text)
    assert "error" not in link
    assert link["preview"] is None


@pytest.mark.asyncio
async def test_links_add_keeps_a_caller_supplied_preview(monkeypatch):
    connector = _StubPreviewConnector(data=LinkPreviewData(title="fetched"))
    _patch_connector(
        monkeypatch,
        connector=connector,
        config=ConnectorConfig(name="linear", kind="rest", enabled=True),
    )
    supplied = {
        "title": "caller",
        "status": None,
        "url": None,
        "fetched_at": "2026-01-01T00:00:00Z",
    }

    async with Client(mcp) as client:
        res = await client.call_tool(
            "links_add",
            _link_args(external_system="linear", external_id="LIN-123", preview=supplied),
        )

    link = json.loads(res.content[0].text)
    assert connector.preview_calls == 0
    assert link["preview"] == supplied


@pytest.mark.asyncio
async def test_links_add_unknown_connector_still_creates_the_link(monkeypatch):
    connector = _StubPreviewConnector(data=LinkPreviewData(title="never"))
    _patch_connector(monkeypatch, connector=connector, config=None)

    async with Client(mcp) as client:
        res = await client.call_tool(
            "links_add", _link_args(external_system="jira", external_id="X-1")
        )

    link = json.loads(res.content[0].text)
    assert "error" not in link
    assert link["preview"] is None
    assert connector.preview_calls == 0


async def _add_link(client: Client, **overrides):
    args = {
        "source_type": "evidence",
        "source_id": "ev-1",
        "target_type": "outcome",
        "target_id": "out-1",
        "relationship_type": "evidence_for",
    }
    args.update(overrides)
    res = await client.call_tool("links_add", args)
    content = res.content[0]
    assert isinstance(content, TextContent)
    return json.loads(content.text)


@pytest.mark.asyncio
async def test_links_traverse_outgoing_names_the_target():
    async with Client(mcp) as client:
        await _add_link(client)

        res = await client.call_tool(
            "links_traverse", {"source_type": "evidence", "source_id": "ev-1"}
        )
        rows = json.loads(res.content[0].text)

    assert len(rows) == 1
    assert rows[0]["entity_type"] == "outcome"
    assert rows[0]["entity_id"] == "out-1"
    assert rows[0]["direction"] == "outgoing"


@pytest.mark.asyncio
async def test_links_traverse_incoming_names_the_source():
    async with Client(mcp) as client:
        await _add_link(client)

        res = await client.call_tool(
            "links_traverse",
            {"source_type": "outcome", "source_id": "out-1", "direction": "incoming"},
        )
        rows = json.loads(res.content[0].text)

    assert len(rows) == 1
    assert rows[0]["entity_type"] == "evidence"
    assert rows[0]["entity_id"] == "ev-1"
    assert rows[0]["direction"] == "incoming"


@pytest.mark.asyncio
async def test_links_traverse_relationship_filter_excludes_other_types():
    async with Client(mcp) as client:
        await _add_link(client, source_id="ev-1", target_id="out-1")
        await _add_link(
            client,
            source_id="ev-2",
            target_id="out-2",
            relationship_type="relates_to",
        )

        res = await client.call_tool(
            "links_traverse",
            {
                "source_type": "evidence",
                "source_id": "ev-1",
                "relationship_type": "evidence_for",
            },
        )
        rows = json.loads(res.content[0].text)

    assert [row["entity_id"] for row in rows] == ["out-1"]


@pytest.mark.asyncio
async def test_links_traverse_both_states_the_direction_of_each_row():
    async with Client(mcp) as client:
        await _add_link(client, source_id="ev-1", target_id="out-1")
        await _add_link(
            client,
            source_type="outcome",
            source_id="out-1",
            target_type="evidence",
            target_id="ev-9",
            relationship_type="blocked_by",
        )

        res = await client.call_tool(
            "links_traverse", {"source_type": "outcome", "source_id": "out-1"}
        )
        rows = json.loads(res.content[0].text)

    by_direction = {row["direction"]: row for row in rows}
    assert len(rows) == 2
    assert by_direction["outgoing"]["entity_id"] == "ev-9"
    assert by_direction["incoming"]["entity_id"] == "ev-1"


@pytest.mark.asyncio
async def test_links_traverse_rejects_an_unknown_direction():
    async with Client(mcp) as client:
        res = await client.call_tool(
            "links_traverse",
            {
                "source_type": "evidence",
                "source_id": "ev-1",
                "direction": "sideways",
            },
        )

    assert failure(res.content[0].text).code.value == "validation"
    message = sentence(res.content[0].text)
    for accepted in ("outgoing", "incoming", "both"):
        assert accepted in message


@pytest.mark.asyncio
async def test_links_traverse_bounds_both_directions_with_one_limit():
    async with Client(mcp) as client:
        for index in range(3):
            await _add_link(
                client,
                source_id=f"ev-out-{index}",
                target_id="out-1",
                relationship_type="evidence_for",
            )
            await _add_link(
                client,
                source_type="outcome",
                source_id="out-1",
                target_type="evidence",
                target_id=f"ev-in-{index}",
                relationship_type="blocked_by",
            )

        res = await client.call_tool(
            "links_traverse",
            {"source_type": "outcome", "source_id": "out-1", "limit": 4},
        )
        rows = json.loads(res.content[0].text)

    assert len(rows) == 4


def test_links_traverse_is_a_read_tool():
    assert TOOL_SPECS["links_traverse"].effect is ToolEffect.READ


# --- links_add best-effort external preview (issue #1010) ------------------
#
# A preview is a nicety: it must never fail the write. These tests register a
# throwaway connector kind so the handler's registry lookup, build, and
# ``preview`` call run for real, then prove the populated, degraded, override,
# and unknown-connector paths.


class _StubConnector(Connector):
    """A connector whose ``preview`` returns a fixed value or raises."""

    kind = "stub-preview"
    name = "linear"

    def __init__(self, *, value=None, raises: bool = False) -> None:
        self._value = value
        self._raises = raises
        self.calls: list[str] = []

    async def health(self):  # pragma: no cover - not exercised here
        raise NotImplementedError

    async def ingest(self):  # pragma: no cover - not exercised here
        raise NotImplementedError

    async def preview(self, external_id: str):
        self.calls.append(external_id)
        if self._raises:
            raise RuntimeError("connector unavailable")
        return self._value


def _install_stub_connector(
    monkeypatch, tmp_path, connector: _StubConnector, *, enabled: bool = True
) -> None:
    """Register ``connector`` under a temp registry the handler will read."""
    from agentic_odi_connectors import ConnectorRegistry, register_kind
    from agentic_odi_connectors.models import ConnectorConfig

    register_kind(connector.kind, lambda config: connector)

    registry_path = tmp_path / "connectors.json"
    ConnectorRegistry(registry_path).add(
        ConnectorConfig(
            name=connector.name,
            kind=connector.kind,
            enabled=enabled,
            settings={},
        )
    )
    monkeypatch.setenv("AGENTIC_ODI_CONNECTORS_CONFIG", str(registry_path))


@pytest.mark.asyncio
async def test_links_add_populates_preview_from_connector(monkeypatch, tmp_path):
    from agentic_odi_connectors import LinkPreviewData

    stub = _StubConnector(value=LinkPreviewData(title="LIN-123 — In review", status="In review"))
    _install_stub_connector(monkeypatch, tmp_path, stub)

    async with Client(mcp) as client:
        res = await client.call_tool(
            "links_add",
            {
                "source_type": "outcome",
                "source_id": "out-1",
                "target_type": "evidence",
                "target_id": "ev-1",
                "relationship_type": "relates_to",
                "external_system": "linear",
                "external_id": "LIN-123",
            },
        )
        link = json.loads(res.content[0].text)

    assert link["preview"]["title"] == "LIN-123 — In review"
    assert link["preview"]["status"] == "In review"
    assert stub.calls == ["LIN-123"]


@pytest.mark.asyncio
async def test_links_add_degraded_connector_still_creates_link(monkeypatch, tmp_path):
    stub = _StubConnector(raises=True)
    _install_stub_connector(monkeypatch, tmp_path, stub)

    async with Client(mcp) as client:
        res = await client.call_tool(
            "links_add",
            {
                "source_type": "outcome",
                "source_id": "out-1",
                "target_type": "evidence",
                "target_id": "ev-1",
                "relationship_type": "relates_to",
                "external_system": "linear",
                "external_id": "LIN-123",
            },
        )
        link = json.loads(res.content[0].text)

    assert "error" not in link
    assert link["preview"] is None


@pytest.mark.asyncio
async def test_links_add_caller_preview_is_kept_without_connector(monkeypatch, tmp_path):
    stub = _StubConnector(value=None)
    _install_stub_connector(monkeypatch, tmp_path, stub)
    supplied = {"title": "Caller supplied", "status": None, "url": None}

    async with Client(mcp) as client:
        res = await client.call_tool(
            "links_add",
            {
                "source_type": "outcome",
                "source_id": "out-1",
                "target_type": "evidence",
                "target_id": "ev-1",
                "relationship_type": "relates_to",
                "external_system": "linear",
                "external_id": "LIN-123",
                "preview": supplied,
            },
        )
        link = json.loads(res.content[0].text)

    assert link["preview"]["title"] == "Caller supplied"
    assert stub.calls == []


@pytest.mark.asyncio
async def test_links_add_unknown_connector_still_creates_link(monkeypatch, tmp_path):
    # Point at an empty registry so the named connector is simply unknown.
    monkeypatch.setenv("AGENTIC_ODI_CONNECTORS_CONFIG", str(tmp_path / "missing.json"))

    async with Client(mcp) as client:
        res = await client.call_tool(
            "links_add",
            {
                "source_type": "outcome",
                "source_id": "out-1",
                "target_type": "evidence",
                "target_id": "ev-1",
                "relationship_type": "relates_to",
                "external_system": "jira",
                "external_id": "X-1",
            },
        )
        link = json.loads(res.content[0].text)

    assert "error" not in link
    assert link["preview"] is None


async def _add_job(client, name: str, description: str = "") -> str:
    res = await client.call_tool("add_job", {"name": name, "description": description})
    return _extract_id(res.content[0].text)


async def _add_evidence(client, name: str, content: str) -> str:
    res = await client.call_tool(
        "add_evidence",
        {
            "source_name": "research",
            "source_kind": "interview",
            "name": name,
            "content": content,
        },
    )
    return _extract_id(res.content[0].text)


async def _add_outcome(client, job_id: str, statement: str) -> str:
    res = await client.call_tool("add_outcome", {"job_id": job_id, "statement": statement})
    return _extract_id(res.content[0].text)


@pytest.mark.asyncio
async def test_links_suggest_ranks_identical_statement_first():
    async with Client(mcp) as client:
        job_id = await _add_job(client, "Music")
        ev_id = await _add_evidence(client, "Minimize", "the time it takes to onboard when hiring")
        match_id = await _add_outcome(client, job_id, "Minimize the time it takes to onboard when hiring")
        await _add_outcome(client, job_id, "Maximize the number of features when releasing")

        res = await client.call_tool(
            "links_suggest",
            {
                "source_type": "evidence",
                "source_id": ev_id,
                "relationship_type": "evidence_for",
            },
        )
        suggestions = json.loads(res.content[0].text)

    assert [s["target_id"] for s in suggestions] == [match_id]
    assert suggestions[0]["confidence"] == 1.0
    assert suggestions[0]["relationship_type"] == "evidence_for"
    assert suggestions[0]["reason"] == "shared terms: hiring, minimize, onboard, takes, time"


@pytest.mark.asyncio
async def test_links_suggest_excludes_below_threshold():
    async with Client(mcp) as client:
        job_id = await _add_job(client, "Music")
        ev_id = await _add_evidence(client, "Minimize", "the time it takes to onboard when hiring")
        match_id = await _add_outcome(client, job_id, "Minimize the time it takes to onboard when hiring")
        low_id = await _add_outcome(client, job_id, "Maximize the number of features when releasing")

        res = await client.call_tool(
            "links_suggest",
            {
                "source_type": "evidence",
                "source_id": ev_id,
                "relationship_type": "evidence_for",
            },
        )
        suggestions = json.loads(res.content[0].text)

    ids = [s["target_id"] for s in suggestions]
    assert match_id in ids
    assert low_id not in ids
    assert all(s["confidence"] >= 0.35 for s in suggestions)


@pytest.mark.asyncio
async def test_links_suggest_excludes_already_linked_pair():
    async with Client(mcp) as client:
        job_id = await _add_job(client, "Music")
        ev_id = await _add_evidence(client, "Minimize", "the time it takes to onboard when hiring")
        match_id = await _add_outcome(client, job_id, "Minimize the time it takes to onboard when hiring")
        await client.call_tool(
            "links_add",
            {
                "source_type": "evidence",
                "source_id": ev_id,
                "target_type": "outcome",
                "target_id": match_id,
                "relationship_type": "evidence_for",
            },
        )

        res = await client.call_tool(
            "links_suggest",
            {
                "source_type": "evidence",
                "source_id": ev_id,
                "relationship_type": "evidence_for",
            },
        )
        suggestions = json.loads(res.content[0].text)

    assert all(s["target_id"] != match_id for s in suggestions)


@pytest.mark.asyncio
async def test_links_suggest_is_deterministic():
    async with Client(mcp) as client:
        job_id = await _add_job(client, "Music")
        ev_id = await _add_evidence(client, "Minimize", "the time it takes to onboard when hiring")
        await _add_outcome(client, job_id, "Minimize the time it takes to onboard when hiring")
        await _add_outcome(client, job_id, "Maximize the number of features when releasing")

        first = await client.call_tool(
            "links_suggest",
            {
                "source_type": "evidence",
                "source_id": ev_id,
                "relationship_type": "evidence_for",
            },
        )
        second = await client.call_tool(
            "links_suggest",
            {
                "source_type": "evidence",
                "source_id": ev_id,
                "relationship_type": "evidence_for",
            },
        )

    assert first.content[0].text == second.content[0].text


@pytest.mark.asyncio
async def test_links_suggest_clamps_max_suggestions_to_twenty():
    async with Client(mcp) as client:
        job_id = await _add_job(client, "Music")
        ev_id = await _add_evidence(client, "Minimize", "the time it takes to onboard when hiring")
        for _ in range(25):
            await _add_outcome(client, job_id, "Minimize the time it takes to onboard when hiring")

        res = await client.call_tool(
            "links_suggest",
            {
                "source_type": "evidence",
                "source_id": ev_id,
                "relationship_type": "evidence_for",
                "max_suggestions": 50,
            },
        )
        suggestions = json.loads(res.content[0].text)

    assert len(suggestions) == 20


def test_links_suggest_is_a_read_tool():
    assert TOOL_SPECS["links_suggest"].effect is ToolEffect.READ
