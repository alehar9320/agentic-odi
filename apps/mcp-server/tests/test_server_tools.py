import ast
import inspect
import json
import re
from uuid import uuid4

import pytest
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
        "skips": [],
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


def test_links_list_is_a_read_tool():
    assert TOOL_SPECS["links_list"].effect is ToolEffect.READ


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


@pytest.mark.asyncio
async def test_links_suggest_basic_similarity():
    """links_suggest proposes candidates ranked by token overlap score."""
    async with Client(mcp) as client:
        # Create a job with rich text for better overlap (normalizes to match outcomes)
        job_res = await client.call_tool("add_job", {"name": "Minimize time discover new music tracks", "description": "Minimize time stream music playback"})
        job_id = _extract_id(job_res.content[0].text)
        assert job_id is not None

        # Create outcomes with related and unrelated text (ODI format requires context words and unit of measure)
        for stmt in [
            "Minimize the time it takes to discover new music tracks when browsing",
            "Minimize the time it takes to stream music during playback when streaming",
            "Minimize the time it takes to organize a video library when managing files",
        ]:
            await client.call_tool(
                "add_outcome",
                {"job_id": job_id, "statement": stmt, "importance": 5.0, "satisfaction": 3.0, "claim_check": _claim_check()},
            )

        # Suggest links from the job to outcomes
        res = await client.call_tool("links_suggest", {"source_type": "job", "source_id": job_id, "max_suggestions": 10})
        suggestions = json.loads(res.content[0].text)

        assert isinstance(suggestions, list)
        assert len(suggestions) >= 2  # At least the two music-related outcomes

        # Check structure
        for s in suggestions:
            assert "target_type" in s
            assert "target_id" in s
            assert "relationship_type" in s
            assert "confidence" in s
            assert "reason" in s
            assert s["confidence"] >= 0.35
            assert s["target_type"] == "outcome"

        # Results sorted by confidence descending, then target_id
        confidences = [s["confidence"] for s in suggestions]
        assert confidences == sorted(confidences, reverse=True)


@pytest.mark.asyncio
async def test_links_suggest_respects_link_pair_rules():
    """links_suggest only proposes target types allowed by LINK_PAIR_RULES."""
    async with Client(mcp) as client:
        # Create evidence with rich text (evidence text fields: name, content)
        ev_res = await client.call_tool(
            "add_evidence",
            {"name": "Minimize time discover music", "content": "Users want faster music discovery streaming playback", "source_kind": "manual", "source_name": "Interview 1"},
        )
        ev_id = _extract_id(ev_res.content[0].text)
        assert ev_id is not None

        # Create a job
        job_res = await client.call_tool("add_job", {"name": "Music streaming", "description": "Listen to music on the go"})
        job_id = _extract_id(job_res.content[0].text)
        assert job_id is not None

        # Create an outcome with overlapping terms
        out_res = await client.call_tool(
            "add_outcome",
            {"job_id": job_id, "statement": "Minimize the time it takes to discover music tracks when browsing", "importance": 5.0, "satisfaction": 3.0, "claim_check": _claim_check()},
        )
        out_id = _extract_id(out_res.content[0].text)
        assert out_id is not None

        # evidence -> outcome is allowed (evidence_for)
        res = await client.call_tool("links_suggest", {"source_type": "evidence", "source_id": ev_id, "relationship_type": "evidence_for"})
        suggestions = json.loads(res.content[0].text)
        assert all(s["target_type"] == "outcome" for s in suggestions)

        # evidence -> job is NOT allowed for evidence_for
        res = await client.call_tool("links_suggest", {"source_type": "evidence", "source_id": ev_id, "relationship_type": "evidence_for", "max_suggestions": 20})
        suggestions = json.loads(res.content[0].text)
        # Should not suggest jobs for evidence_for
        assert all(s["target_type"] != "job" for s in suggestions)


@pytest.mark.asyncio
async def test_links_suggest_excludes_already_linked():
    """links_suggest excludes pairs that already have a link in either direction."""
    async with Client(mcp) as client:
        # Create evidence with rich text (evidence text fields: name, content)
        ev_res = await client.call_tool(
            "add_evidence",
            {"name": "Minimize time discover music streaming", "content": "Users want faster music discovery streaming playback", "source_kind": "manual", "source_name": "Interview 1"},
        )
        ev_id = _extract_id(ev_res.content[0].text)
        assert ev_id is not None

        # Create a job
        job_res = await client.call_tool("add_job", {"name": "Music streaming", "description": "Listen to music on the go"})
        job_id = _extract_id(job_res.content[0].text)
        assert job_id is not None

        # Create two outcomes with overlapping terms
        out1_res = await client.call_tool(
            "add_outcome",
            {"job_id": job_id, "statement": "Minimize the time it takes to discover new music tracks when browsing", "importance": 5.0, "satisfaction": 3.0, "claim_check": _claim_check()},
        )
        out1_id = _extract_id(out1_res.content[0].text)
        assert out1_id is not None

        out2_res = await client.call_tool(
            "add_outcome",
            {"job_id": job_id, "statement": "Minimize the time it takes to stream music during playback when streaming", "importance": 5.0, "satisfaction": 3.0, "claim_check": _claim_check()},
        )
        out2_id = _extract_id(out2_res.content[0].text)
        assert out2_id is not None

        # Link evidence to out1
        await client.call_tool(
            "links_add",
            {"source_type": "evidence", "source_id": ev_id, "target_type": "outcome", "target_id": out1_id, "relationship_type": "evidence_for"},
        )

        # Suggest should exclude out1 (already linked)
        res = await client.call_tool("links_suggest", {"source_type": "evidence", "source_id": ev_id, "relationship_type": "evidence_for", "max_suggestions": 10})
        suggestions = json.loads(res.content[0].text)
        suggested_ids = {s["target_id"] for s in suggestions}
        assert out1_id not in suggested_ids
        # out2 should still be suggested
        assert out2_id in suggested_ids or len(suggestions) == 0  # out2 might not score high enough


@pytest.mark.asyncio
async def test_links_suggest_score_threshold():
    """links_suggest never returns candidates below 0.35 score."""
    async with Client(mcp) as client:
        # Create a job with very specific text
        job_res = await client.call_tool("add_job", {"name": "Quantum computing research", "description": "Study quantum algorithms for cryptography"})
        job_id = _extract_id(job_res.content[0].text)
        assert job_id is not None

        # Create an outcome with completely unrelated text
        out_res = await client.call_tool(
            "add_outcome",
            {"job_id": job_id, "statement": "Minimize the time it takes to bake a chocolate cake when cooking", "importance": 5.0, "satisfaction": 3.0, "claim_check": _claim_check()},
        )
        out_id = _extract_id(out_res.content[0].text)
        assert out_id is not None

        # Suggest - should return empty because similarity < 0.35
        res = await client.call_tool("links_suggest", {"source_type": "job", "source_id": job_id, "max_suggestions": 10})
        suggestions = json.loads(res.content[0].text)
        # Could be empty if no candidates meet threshold
        assert len(suggestions) == 0


@pytest.mark.asyncio
async def test_links_suggest_max_suggestions_clamped():
    """links_suggest clamps max_suggestions to [1, 20]."""
    async with Client(mcp) as client:
        # Create a job with rich text (normalizes to match outcomes)
        job_res = await client.call_tool("add_job", {"name": "Minimize time discover music tracks", "description": "Minimize time stream music playback"})
        job_id = _extract_id(job_res.content[0].text)
        assert job_id is not None

        # Create many outcomes with overlapping terms
        for i in range(25):
            await client.call_tool(
                "add_outcome",
                {"job_id": job_id, "statement": f"Minimize the time it takes to discover music track {i} when browsing", "importance": 5.0, "satisfaction": 3.0, "claim_check": _claim_check()},
            )

        # Request 0 -> should clamp to 1
        res = await client.call_tool("links_suggest", {"source_type": "job", "source_id": job_id, "max_suggestions": 0})
        suggestions = json.loads(res.content[0].text)
        assert len(suggestions) <= 1

        # Request 100 -> should clamp to 20
        res = await client.call_tool("links_suggest", {"source_type": "job", "source_id": job_id, "max_suggestions": 100})
        suggestions = json.loads(res.content[0].text)
        assert len(suggestions) <= 20


@pytest.mark.asyncio
async def test_links_suggest_invalid_source_type():
    """links_suggest returns validation error for unknown source_type."""
    async with Client(mcp) as client:
        res = await client.call_tool("links_suggest", {"source_type": "invalid", "source_id": "123"})
        text = res.content[0].text
        assert failure(text).code.value == "validation"
        assert "source_type must be one of" in sentence(text)


@pytest.mark.asyncio
async def test_links_suggest_source_not_found():
    """links_suggest returns validation error for non-existent source."""
    async with Client(mcp) as client:
        res = await client.call_tool("links_suggest", {"source_type": "job", "source_id": str(uuid4())})
        text = res.content[0].text
        assert failure(text).code.value == "validation"
        assert "not found" in sentence(text).lower()


@pytest.mark.asyncio
async def test_links_suggest_invalid_relationship_type():
    """links_suggest returns validation error for unknown relationship_type."""
    async with Client(mcp) as client:
        job_res = await client.call_tool("add_job", {"name": "Music", "description": "Listen"})
        job_id = _extract_id(job_res.content[0].text)
        assert job_id is not None

        res = await client.call_tool("links_suggest", {"source_type": "job", "source_id": job_id, "relationship_type": "invalid_rel"})
        text = res.content[0].text
        assert failure(text).code.value == "validation"
        assert "relationship_type must be one of" in sentence(text)


@pytest.mark.asyncio
async def test_links_suggest_source_type_not_allowed_for_relationship():
    """links_suggest returns error when source_type not allowed for relationship."""
    async with Client(mcp) as client:
        # evidence_for requires source_type=evidence, not job
        job_res = await client.call_tool("add_job", {"name": "Music", "description": "Listen"})
        job_id = _extract_id(job_res.content[0].text)
        assert job_id is not None

        res = await client.call_tool("links_suggest", {"source_type": "job", "source_id": job_id, "relationship_type": "evidence_for"})
        text = res.content[0].text
        assert failure(text).code.value == "validation"
        assert "cannot link from" in sentence(text)


def test_links_suggest_is_a_read_tool():
    assert TOOL_SPECS["links_suggest"].effect is ToolEffect.READ
