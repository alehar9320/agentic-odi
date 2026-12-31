"""The Studio's two-turn score gate: ``prepare_score`` before any scored write.

These cover the chat-loop half of issue #341. A model that calls ``add_outcome``
with a number before a person has answered must produce no outcome, end with a
score plan on the stream, and — once the plan resolves — have only the plan's
basis written, never a ``claim_check`` the model supplied.
"""

from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace
from typing import Any

from agentic_odi_studio_api.studio import chat, mcp_data
from agentic_odi_studio_api.studio.memory import StudioMemory
from agentic_odi_studio_api.studio.schemas import ChatMessage, ChatRequest

QUESTIONS = [
    "Who feels this problem most sharply today?",
    "What workaround do they use right now?",
    "What does that workaround cost them in time?",
]
STATEMENT = "Minimize the time it takes to file a claim"


def _request(**overrides: Any) -> ChatRequest:
    values: dict[str, Any] = {
        "base_url": "http://llm/v1",
        "api_key": "key",
        "model": "model",
        "mcp_url": "http://mcp",
        "messages": [ChatMessage(role="user", content="score this claim")],
    }
    values.update(overrides)
    return ChatRequest(**values)


class _FakeStream:
    def __init__(self, chunks: list[Any]) -> None:
        self._chunks = chunks

    def __aiter__(self) -> Any:
        async def _gen() -> Any:
            for chunk in self._chunks:
                yield chunk

        return _gen()


class _Completions:
    seen_messages: list[list[dict[str, Any]]] = []

    def __init__(self, streams: list[_FakeStream]) -> None:
        self._streams = streams

    async def create(self, **kwargs: Any) -> _FakeStream:
        _Completions.seen_messages.append(list(kwargs.get("messages") or []))
        return self._streams.pop(0)


class _FakeOpenAI:
    def __init__(self, streams: list[_FakeStream], **kwargs: Any) -> None:
        self.chat = SimpleNamespace(completions=_Completions(streams))


class _Mcp:
    calls: list[tuple[str, dict[str, Any]]] = []
    tool_result: str = '{"id": "OUT-1", "statement": "x"}'

    def __init__(self, url: str) -> None:
        self.url = url

    async def __aenter__(self) -> _Mcp:
        return self

    async def __aexit__(self, *exc: Any) -> bool:
        return False

    async def list_tools(self) -> list[Any]:
        return [
            SimpleNamespace(
                name="add_outcome",
                description="Create an outcome",
                input_schema={"type": "object", "properties": {}},
            ),
        ]

    async def call_tool(self, name: str, arguments: dict[str, Any]) -> str:
        _Mcp.calls.append((name, arguments))
        return _Mcp.tool_result


def _chunk(
    content: str | None = None,
    tool_calls: list[Any] | None = None,
) -> Any:
    delta = SimpleNamespace(content=content, tool_calls=tool_calls, reasoning_content=None)
    return SimpleNamespace(choices=[SimpleNamespace(delta=delta)])


def _tool_call(arguments: str, name: str) -> Any:
    return SimpleNamespace(
        index=0,
        id="call-1",
        function=SimpleNamespace(name=name, arguments=arguments),
    )


def _install(monkeypatch, streams: list[_FakeStream]) -> None:
    async def _healthy(*args: Any, **kwargs: Any) -> tuple[bool, str]:
        return True, "ok"

    _Mcp.calls = []
    _Mcp.tool_result = '{"id": "OUT-1", "statement": "x"}'
    _Completions.seen_messages = []
    monkeypatch.setattr(chat, "check_llm_health", _healthy)
    monkeypatch.setattr(mcp_data, "McpClient", _Mcp)
    monkeypatch.setattr(mcp_data, "load_token", lambda: None)
    monkeypatch.setattr(chat, "is_endpoint_reachable", lambda url, timeout: True)
    monkeypatch.setattr(chat, "AsyncOpenAI", lambda **kwargs: _FakeOpenAI(streams, **kwargs))


def _parse(frames: list[str]) -> list[tuple[str, dict[str, Any]]]:
    events: list[tuple[str, dict[str, Any]]] = []
    for frame in frames:
        name = None
        data = None
        for line in frame.splitlines():
            if line.startswith("event: "):
                name = line[len("event: ") :]
            elif line.startswith("data: "):
                data = line[len("data: ") :]
        if name and data is not None:
            events.append((name, json.loads(data)))
    return events


def _collect(request: ChatRequest, memory: StudioMemory) -> list[tuple[str, dict[str, Any]]]:
    async def _run() -> list[str]:
        return [frame async for frame in chat.stream_chat(request, memory=memory)]

    return _parse(asyncio.run(_run()))


def test_a_scored_write_with_no_plan_is_refused(monkeypatch) -> None:
    _install(
        monkeypatch,
        [
            _FakeStream(
                [
                    _chunk(
                        tool_calls=[
                            _tool_call(
                                json.dumps(
                                    {"job_id": "JOB-1", "statement": STATEMENT, "importance": 8.6}
                                ),
                                "add_outcome",
                            )
                        ]
                    )
                ]
            ),
            _FakeStream([_chunk(content="I should ask you first.")]),
        ],
    )
    memory = StudioMemory(":memory:")
    try:
        events = _collect(_request(), memory)
    finally:
        memory.close()

    # Nothing reached the MCP tool, so no score was written.
    assert _Mcp.calls == []
    kinds = [name for name, _ in events]
    assert "score_gate" in kinds
    gate = next(data for name, data in events if name == "score_gate")
    assert "resolved score plan" in gate["reason"]


def test_prepare_score_streams_a_plan_that_is_not_recorded(monkeypatch) -> None:
    _install(
        monkeypatch,
        [
            _FakeStream(
                [
                    _chunk(
                        tool_calls=[
                            _tool_call(
                                json.dumps(
                                    {
                                        "job_id": "JOB-1",
                                        "statement": STATEMENT,
                                        "questions": QUESTIONS,
                                        "importance": 8.6,
                                        "satisfaction": 4.9,
                                    }
                                ),
                                "prepare_score",
                            )
                        ]
                    )
                ]
            ),
            _FakeStream([_chunk(content="Three questions for you.")]),
        ],
    )
    memory = StudioMemory(":memory:")
    try:
        events = _collect(_request(), memory)
    finally:
        memory.close()

    plan = next(data for name, data in events if name == "score_plan")
    assert plan["status"] == "open"
    assert plan["job_id"] == "JOB-1"
    assert plan["questions"] == QUESTIONS
    # prepare_score is a local tool: nothing was forwarded to MCP.
    assert _Mcp.calls == []


def test_prepare_score_requires_the_job_id() -> None:
    required = chat.PREPARE_SCORE_TOOL["function"]["parameters"]["required"]
    assert "job_id" in required
    memory = StudioMemory(":memory:")
    conversation = memory.create_conversation()
    try:
        result, event = chat._apply_prepare_score(
            {"statement": STATEMENT, "questions": QUESTIONS}, memory, conversation.id
        )
    finally:
        memory.close()

    assert event is None
    assert "job_id" in result


def test_a_model_supplied_claim_check_is_discarded(monkeypatch) -> None:
    memory = StudioMemory(":memory:")
    conversation = memory.create_conversation()
    plan = memory.open_score_plan(conversation.id, STATEMENT, QUESTIONS, job_id="JOB-1")
    memory.answer_score_plan(plan.id, ["Claims reps", "Email threads", "40 minutes"])

    _install(
        monkeypatch,
        [
            _FakeStream(
                [
                    _chunk(
                        tool_calls=[
                            _tool_call(
                                json.dumps(
                                    {
                                        "job_id": "JOB-1",
                                        "statement": STATEMENT,
                                        "importance": 8.6,
                                        "satisfaction": 4.9,
                                        # A check the model wrote for itself.
                                        "claim_check": {
                                            "asked": ["Did I check?"],
                                            "answers": ["yes"],
                                            "skips": [],
                                        },
                                    }
                                ),
                                "add_outcome",
                            )
                        ]
                    )
                ]
            ),
            _FakeStream([_chunk(content="Recorded with your answers.")]),
        ],
    )
    try:
        _collect(_request(conversation_id=conversation.id), memory)
    finally:
        memory.close()

    assert len(_Mcp.calls) == 1
    name, arguments = _Mcp.calls[0]
    assert name == "add_outcome"
    # Only the stored plan's basis is written; the model's own is gone.
    assert arguments["claim_check"]["asked"] == QUESTIONS
    assert arguments["claim_check"]["answers"] == ["Claims reps", "Email threads", "40 minutes"]
    assert "Did I check?" not in arguments["claim_check"]["asked"]


def test_a_skip_plan_lets_the_score_through_with_a_recorded_reason(monkeypatch) -> None:
    memory = StudioMemory(":memory:")
    conversation = memory.create_conversation()
    plan = memory.open_score_plan(conversation.id, STATEMENT, QUESTIONS, job_id="JOB-1")
    memory.skip_score_plan(plan.id, "No customer access this week")

    _install(
        monkeypatch,
        [
            _FakeStream(
                [
                    _chunk(
                        tool_calls=[
                            _tool_call(
                                json.dumps(
                                    {
                                        "job_id": "JOB-1",
                                        "statement": STATEMENT,
                                        "importance": 8.6,
                                        "satisfaction": 4.9,
                                    }
                                ),
                                "add_outcome",
                            )
                        ]
                    )
                ]
            ),
            _FakeStream([_chunk(content="Recorded as an assumption.")]),
        ],
    )
    try:
        _collect(_request(conversation_id=conversation.id), memory)
    finally:
        memory.close()

    assert len(_Mcp.calls) == 1
    _, arguments = _Mcp.calls[0]
    assert arguments["claim_check"]["answers"] == []
    assert arguments["claim_check"]["skips"]
    assert all(
        skip["reason"] == "No customer access this week"
        for skip in arguments["claim_check"]["skips"]
    )


def test_an_unscored_outcome_is_never_gated(monkeypatch) -> None:
    _install(
        monkeypatch,
        [
            _FakeStream(
                [
                    _chunk(
                        tool_calls=[
                            _tool_call(
                                json.dumps({"job_id": "JOB-1", "statement": STATEMENT}),
                                "add_outcome",
                            )
                        ]
                    )
                ]
            ),
            _FakeStream([_chunk(content="Saved without a score.")]),
        ],
    )
    memory = StudioMemory(":memory:")
    try:
        events = _collect(_request(), memory)
    finally:
        memory.close()

    assert [name for name, _ in _Mcp.calls] == ["add_outcome"]
    assert not [data for name, data in events if name == "score_gate"]


def test_update_outcome_cannot_write_a_score(monkeypatch) -> None:
    # The Studio exposes every MCP tool, so a model could score by updating an
    # existing outcome. update_outcome cannot carry a plan's basis, so a scored
    # update is refused even when a resolved plan exists.
    _install(
        monkeypatch,
        [
            _FakeStream(
                [
                    _chunk(
                        tool_calls=[
                            _tool_call(
                                json.dumps(
                                    {
                                        "outcome_id": "OUT-1",
                                        "statement": STATEMENT,
                                        "satisfaction": 3.0,
                                    }
                                ),
                                "update_outcome",
                            )
                        ]
                    )
                ]
            ),
            _FakeStream([_chunk(content="I should ask you first.")]),
        ],
    )
    memory = StudioMemory(":memory:")
    conversation = memory.create_conversation()
    plan = memory.open_score_plan(conversation.id, STATEMENT, QUESTIONS)
    memory.answer_score_plan(plan.id, ["a", "b", "c"])
    try:
        events = _collect(_request(conversation_id=conversation.id), memory)
    finally:
        memory.close()

    assert _Mcp.calls == []
    gate = next(data for name, data in events if name == "score_gate")
    assert "update_outcome" in gate["reason"]
    assert "add_outcome" in gate["reason"]


def test_a_plan_that_expires_before_the_gate_fails_closed(monkeypatch) -> None:
    # An expired plan is not resolved, so the write is refused rather than sent
    # with the model's own claim_check.
    _install(
        monkeypatch,
        [
            _FakeStream(
                [
                    _chunk(
                        tool_calls=[
                            _tool_call(
                                json.dumps(
                                    {
                                        "job_id": "JOB-1",
                                        "statement": STATEMENT,
                                        "importance": 8.6,
                                        "claim_check": {"basis": "the model said so"},
                                    }
                                ),
                                "add_outcome",
                            )
                        ]
                    )
                ]
            ),
            _FakeStream([_chunk(content="The plan expired.")]),
        ],
    )
    memory = StudioMemory(":memory:")
    conversation = memory.create_conversation()
    plan = memory.open_score_plan(conversation.id, STATEMENT, QUESTIONS, job_id="JOB-1")
    memory.answer_score_plan(plan.id, ["a", "b", "c"])
    from datetime import datetime, timedelta, timezone

    past = (datetime.now(timezone.utc) - timedelta(hours=25)).isoformat()
    with memory._lock, memory._connection:  # noqa: SLF001 - the test ages the row on purpose
        memory._connection.execute(  # noqa: SLF001
            "UPDATE score_plans SET expires_at = ? WHERE id = ?", (past, plan.id)
        )
    try:
        events = _collect(_request(conversation_id=conversation.id), memory)
    finally:
        memory.close()

    assert _Mcp.calls == []
    gate = next(data for name, data in events if name == "score_gate")
    assert "resolved score plan" in gate["reason"]


def test_a_scored_write_reads_the_plan_snapshot_once(monkeypatch) -> None:
    memory = StudioMemory(":memory:")
    conversation = memory.create_conversation()
    plan = memory.open_score_plan(conversation.id, STATEMENT, QUESTIONS, job_id="JOB-1")
    memory.answer_score_plan(plan.id, ["a", "b", "c"])
    calls: list[Any] = []
    original = chat._resolved_plan_for

    def _count(*args: Any, **kwargs: Any) -> Any:
        calls.append(args)
        return original(*args, **kwargs)

    _install(
        monkeypatch,
        [
            _FakeStream(
                [
                    _chunk(
                        tool_calls=[
                            _tool_call(
                                json.dumps(
                                    {
                                        "job_id": "JOB-1",
                                        "statement": STATEMENT,
                                        "importance": 8.6,
                                    }
                                ),
                                "add_outcome",
                            )
                        ]
                    )
                ]
            ),
            _FakeStream([_chunk(content="Recorded.")]),
        ],
    )
    monkeypatch.setattr(chat, "_resolved_plan_for", _count)
    try:
        _collect(_request(conversation_id=conversation.id), memory)
    finally:
        memory.close()

    assert len(calls) == 1


def test_score_basis_injection_without_a_plan_fails_closed() -> None:
    result = chat._inject_score_basis(
        {
            "statement": STATEMENT,
            "importance": 8.6,
            "claim_check": {"basis": "the model said so"},
        },
        None,
    )

    assert result is None


def test_the_person_answers_reach_the_next_turn(monkeypatch) -> None:
    memory = StudioMemory(":memory:")
    conversation = memory.create_conversation()
    plan = memory.open_score_plan(conversation.id, STATEMENT, QUESTIONS, job_id="JOB-1")
    memory.answer_score_plan(plan.id, ["analysts", "a spreadsheet", "two hours a week"])
    _install(monkeypatch, [_FakeStream([_chunk(content="Ready to record.")])])
    try:
        context = chat._score_plan_context(memory, conversation.id)
        _collect(_request(conversation_id=conversation.id), memory)
    finally:
        memory.close()

    assert "two hours a week" in context
    assert "JOB-1" in context
    assert STATEMENT in context
    assert len(_Completions.seen_messages) == 1
    system_prompt = _Completions.seen_messages[0][0]["content"]
    assert "two hours a week" in system_prompt
    assert "JOB-1" in system_prompt
    assert STATEMENT in system_prompt


def test_a_refused_scored_write_offers_a_fallback_plan(monkeypatch) -> None:
    _install(
        monkeypatch,
        [
            _FakeStream(
                [
                    _chunk(
                        tool_calls=[
                            _tool_call(
                                json.dumps(
                                    {
                                        "job_id": "JOB-1",
                                        "statement": STATEMENT,
                                        "importance": 8.6,
                                        "satisfaction": 4.9,
                                    }
                                ),
                                "add_outcome",
                            )
                        ]
                    )
                ]
            ),
            _FakeStream([_chunk(content="I should ask you first.")]),
        ],
    )
    memory = StudioMemory(":memory:")
    conversation = memory.create_conversation()
    try:
        events = _collect(_request(conversation_id=conversation.id), memory)
        plan = next(data for name, data in events if name == "score_plan")
        stored = memory.open_score_plan_for(conversation.id, STATEMENT, "JOB-1")
    finally:
        memory.close()

    assert _Mcp.calls == []
    assert "score_gate" in [name for name, _ in events]
    assert plan["status"] == "open"
    assert plan["job_id"] == "JOB-1"
    assert plan["importance"] == 8.6
    assert plan["satisfaction"] == 4.9
    assert len(plan["questions"]) == 3
    assert any("workaround" in question.lower() for question in plan["questions"])
    assert stored is not None and stored.id == plan["id"]
