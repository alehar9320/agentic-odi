"""The turn's new parts: thinking, provenance, write approval, and attachments."""

from __future__ import annotations

import asyncio
import json
import logging
from types import SimpleNamespace
from typing import Any

import pytest
from agentic_odi_core import InMemoryRepository
from agentic_odi_studio_api.app import create_app
from agentic_odi_studio_api.studio import chat, mcp_data
from agentic_odi_studio_api.studio.approvals import (
    ApprovalDecision,
    ApprovalRegistry,
)
from agentic_odi_studio_api.studio.memory import StudioMemory
from agentic_odi_studio_api.studio.schemas import AttachmentRef, ChatMessage, ChatRequest
from fastapi.testclient import TestClient


def _request(**overrides: Any) -> ChatRequest:
    values: dict[str, Any] = {
        "base_url": "http://llm/v1",
        "api_key": "key",
        "model": "model",
        "mcp_url": "http://mcp",
        "messages": [ChatMessage(role="user", content="list jobs", id="m-1")],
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
    def __init__(self, streams: list[_FakeStream]) -> None:
        self._streams = streams

    async def create(self, **kwargs: Any) -> _FakeStream:
        return self._streams.pop(0)


class _FakeOpenAI:
    def __init__(self, streams: list[_FakeStream], **kwargs: Any) -> None:
        self.chat = SimpleNamespace(completions=_Completions(streams))


class _Mcp:
    calls: list[tuple[str, dict[str, Any]]] = []
    tool_result: str = "ok"

    def __init__(self, transport: object) -> None:
        self.transport = transport

    async def __aenter__(self) -> _Mcp:
        return self

    async def __aexit__(self, *exc: Any) -> bool:
        return False

    async def list_tools(self) -> list[Any]:
        return [
            SimpleNamespace(
                name="add_job",
                description="Create a job",
                input_schema={"type": "object", "properties": {"name": {"type": "string"}}},
            ),
            SimpleNamespace(
                name="get_jobs",
                description="List jobs",
                input_schema={"type": "object", "properties": {}},
            ),
        ]

    async def call_tool(self, name: str, arguments: dict[str, Any]) -> str:
        _Mcp.calls.append((name, arguments))
        return _Mcp.tool_result


def _chunk(
    content: str | None = None,
    tool_calls: list[Any] | None = None,
    reasoning: str | None = None,
) -> Any:
    delta = SimpleNamespace(
        content=content,
        tool_calls=tool_calls,
        reasoning_content=reasoning,
    )
    return SimpleNamespace(choices=[SimpleNamespace(delta=delta)])


def _tool_call(arguments: str, name: str = "get_jobs") -> Any:
    return SimpleNamespace(
        index=0,
        id="call-1",
        function=SimpleNamespace(name=name, arguments=arguments),
    )


def _usage_chunk(prompt: int, completion: int, total: int) -> Any:
    """The final chunk an OpenAI-compatible backend sends when usage is on.

    It carries counts and no choices, which is what the stream loop must expect.
    """
    return SimpleNamespace(
        choices=[],
        usage=SimpleNamespace(
            prompt_tokens=prompt,
            completion_tokens=completion,
            total_tokens=total,
        ),
    )


def _install(monkeypatch, streams: list[_FakeStream]) -> None:
    async def _healthy(*args: Any, **kwargs: Any) -> tuple[bool, str]:
        return True, "ok"

    _Mcp.calls = []
    _Mcp.tool_result = "ok"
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


def _collect(
    request: ChatRequest,
    approvals: ApprovalRegistry | None = None,
    local_service: Any = None,
) -> list[str]:
    async def _run() -> list[str]:
        return [
            frame
            async for frame in chat.stream_chat(
                request, approvals=approvals, local_service=local_service
            )
        ]

    return asyncio.run(_run())


def _collect_answering(
    request: ChatRequest,
    approvals: ApprovalRegistry,
    decision: ApprovalDecision,
) -> list[str]:
    """Consume the turn, answering the first approval gate that appears."""

    async def _run() -> list[str]:
        frames: list[str] = []
        async for frame in chat.stream_chat(request, approvals=approvals):
            frames.append(frame)
            if frame.startswith("event: approval"):
                payload = json.loads(frame.split("data: ", 1)[1])
                approvals.resolve(payload["id"], decision)
        return frames

    return asyncio.run(_run())


def test_the_chat_turn_builds_its_mcp_client_through_the_token_client(monkeypatch) -> None:
    _install(
        monkeypatch,
        [_FakeStream([_chunk(content="Done.")])],
    )
    seen: list[str] = []

    def _recording_client(url: str) -> _Mcp:
        seen.append(url)
        return _Mcp(object())

    monkeypatch.setattr(chat, "_mcp_client", _recording_client)

    events = _parse(_collect(_request()))

    assert seen == ["http://mcp"]
    assert any(name == "message" for name, _ in events)


def test_reasoning_is_streamed_separately_from_the_answer(monkeypatch) -> None:
    _install(
        monkeypatch,
        [
            _FakeStream([_chunk(reasoning="weighing options"), _chunk(content="Done.")]),
        ],
    )

    events = _parse(_collect(_request()))

    kinds = [name for name, _ in events]
    assert "reasoning" in kinds
    reasoning = next(data for name, data in events if name == "reasoning")
    assert reasoning["text"] == "weighing options"
    # Thinking is never part of the answer that replays as history.
    message = next(data for name, data in events if name == "message")
    assert message["content"] == "Done."


def test_parse_arguments_rejects_malformed_and_non_object_json() -> None:
    with pytest.raises(ValueError, match="malformed"):
        chat._parse_arguments('{"name": ')
    with pytest.raises(ValueError, match="must be a JSON object"):
        chat._parse_arguments("[1, 2]")
    assert chat._parse_arguments("") == {}
    assert chat._parse_arguments('{"a": 1}') == {"a": 1}


def test_malformed_tool_arguments_never_execute(monkeypatch) -> None:
    _install(
        monkeypatch,
        [
            _FakeStream([_chunk(tool_calls=[_tool_call('{"name": ', name="add_job")])]),
            _FakeStream([_chunk(content="Done.")]),
        ],
    )

    events = _parse(_collect(_request()))

    errors = [data for name, data in events if name == "tool" and data.get("status") == "error"]
    assert errors and "malformed" in errors[0].get("preview", "")
    assert _Mcp.calls == []
    assert not [name for name, _ in events if name == "approval"]


def test_a_tool_that_returned_data_becomes_a_source(monkeypatch) -> None:
    _install(
        monkeypatch,
        [
            _FakeStream([_chunk(tool_calls=[_tool_call("{}")])]),
            _FakeStream([_chunk(content="One job.")]),
        ],
    )
    _Mcp.tool_result = '[{"id": "JOB-1", "name": "Retention"}]'

    events = _parse(_collect(_request()))

    sources = [data for name, data in events if name == "source"]
    assert len(sources) == 1
    assert sources[0]["filename"] == "get_jobs"
    assert sources[0]["title"].startswith("get_jobs — ")
    assert "Retention" in sources[0]["title"]
    assert sources[0]["mediaType"] == "application/json"


def test_a_failed_tool_produces_no_source(monkeypatch) -> None:
    _install(
        monkeypatch,
        [
            _FakeStream([_chunk(tool_calls=[_tool_call("{}")])]),
            _FakeStream([_chunk(content="No such job.")]),
        ],
    )
    _Mcp.tool_result = "Error: Job with ID JOB-1 not found."

    events = _parse(_collect(_request()))

    assert not [data for name, data in events if name == "source"]


def test_the_approval_gate_does_not_appear_without_the_flag(monkeypatch) -> None:
    _install(
        monkeypatch,
        [
            _FakeStream([_chunk(tool_calls=[_tool_call('{"name":"Retention"}', "add_job")])]),
            _FakeStream([_chunk(content="Added.")]),
        ],
    )

    events = _parse(_collect(_request()))

    assert not [data for name, data in events if name == "approval"]
    assert _Mcp.calls == [("add_job", {"name": "Retention"})]


def test_an_approved_write_runs(monkeypatch) -> None:
    _install(
        monkeypatch,
        [
            _FakeStream([_chunk(tool_calls=[_tool_call('{"name":"Retention"}', "add_job")])]),
            _FakeStream([_chunk(content="Added.")]),
        ],
    )
    registry = ApprovalRegistry()

    frames = _collect_answering(_request(approvals=True), registry, ApprovalDecision(approved=True))
    events = _parse(frames)

    approval = next(data for name, data in events if name == "approval")
    assert approval["name"] == "add_job"
    assert approval["arguments"] == {"name": "Retention"}
    assert approval["prompt"] == 'Allow the assistant to Add Job "Retention"?'
    assert approval["consequence"] == 'Add Job "Retention"'
    assert _Mcp.calls == [("add_job", {"name": "Retention"})]


@pytest.mark.parametrize(
    ("name", "arguments", "consequence"),
    [
        ("add_job", {"name": "Retention"}, 'Add Job "Retention"'),
        ("delete_job", {"job_id": "JOB-1"}, 'Delete Job "JOB-1"'),
        (
            "update_outcome",
            {"outcome_id": "O-2", "statement": "Reduce rework"},
            'Update Outcome "Reduce rework"',
        ),
        ("schedule_work", {"name": "Weekly scan"}, 'Schedule work "Weekly scan"'),
        ("mark_signal_read", {"signal_id": "SIG-9"}, 'Mark signal "SIG-9"'),
        ("cancel_scheduled_work", {"work_id": "W-3"}, 'Cancel scheduled work "W-3"'),
        (
            "add_evidence",
            {"source_name": "Support tickets"},
            'Add evidence record "Support tickets"',
        ),
        ("add_step", {"job_id": "J-1"}, "Add a Step"),
        ("add_connector", {}, "Add a connector"),
        ("unknown_tool", {}, "Run unknown tool"),
    ],
)
def test_the_prompt_names_the_artifact_and_its_value(
    monkeypatch, name, arguments, consequence
) -> None:
    _install(
        monkeypatch,
        [
            _FakeStream([_chunk(tool_calls=[_tool_call(json.dumps(arguments), name)])]),
            _FakeStream([_chunk(content="Understood.")]),
        ],
    )
    events = _parse(
        _collect_answering(
            _request(approvals=True), ApprovalRegistry(), ApprovalDecision(approved=False)
        )
    )
    approval = next(data for name_, data in events if name_ == "approval")
    assert approval["name"] == name
    assert approval["consequence"] == consequence
    assert approval["prompt"] == f"Allow the assistant to {consequence}?"


def test_a_long_argument_is_truncated_in_the_prompt(monkeypatch) -> None:
    statement = "Minimize the time " + "x" * 200
    _install(
        monkeypatch,
        [
            _FakeStream(
                [
                    _chunk(
                        tool_calls=[_tool_call(json.dumps({"statement": statement}), "add_outcome")]
                    )
                ]
            ),
            _FakeStream([_chunk(content="Understood.")]),
        ],
    )
    events = _parse(
        _collect_answering(
            _request(approvals=True), ApprovalRegistry(), ApprovalDecision(approved=False)
        )
    )
    consequence = next(data for name, data in events if name == "approval")["consequence"]
    assert consequence.startswith('Add Outcome "Minimize the time')
    assert consequence.endswith('…"')
    assert len(consequence) < len(statement)


def test_a_new_tool_gets_a_sentence_without_a_new_branch() -> None:
    from agentic_odi_core.contract import TOOL_SPECS, ToolEffect, ToolSpec

    write = ToolSpec(
        name="add_widget", summary="Create a widget.", effect=ToolEffect.WRITE, arguments=("name",)
    )
    destructive = ToolSpec(
        name="delete_widget",
        summary="Delete a widget.",
        effect=ToolEffect.DESTRUCTIVE,
        arguments=("widget_id",),
    )

    assert chat._consequence_for("add_widget", {"name": "Alpha"}, write) == 'Add Widget "Alpha"'
    assert (
        chat._consequence_for("delete_widget", {"widget_id": "W-1"}, destructive)
        == 'Delete Widget "W-1"'
    )
    # Unknown to TOOL_SPECS still names the tool rather than raising.
    assert (
        chat._consequence_for("future_tool", {}, TOOL_SPECS.get("future_tool")) == "Run future tool"
    )


def test_an_empty_or_absent_argument_names_the_kind_not_a_blank() -> None:
    from agentic_odi_core.contract import TOOL_SPECS

    assert chat._consequence_for("add_job", {"name": "   "}, TOOL_SPECS["add_job"]) == "Add a Job"
    assert chat._consequence_for("delete_job", {}, TOOL_SPECS["delete_job"]) == "Delete a Job"
    # add_connector is a local tool with no TOOL_SPECS entry; the override still
    # names it rather than falling back to "Run add connector".
    assert (
        chat._consequence_for("add_connector", {}, TOOL_SPECS.get("add_connector"))
        == "Add a connector"
    )


def test_the_consequence_never_dumps_raw_arguments() -> None:
    from agentic_odi_core.contract import TOOL_SPECS

    consequence = chat._consequence_for(
        "add_job", {"name": "Retention", "description": "{'secret': 1}"}, TOOL_SPECS["add_job"]
    )

    assert consequence == 'Add Job "Retention"'
    assert "{" not in consequence and "}" not in consequence


def test_a_declined_write_never_runs_and_the_turn_still_ends(monkeypatch) -> None:
    _install(
        monkeypatch,
        [
            _FakeStream([_chunk(tool_calls=[_tool_call('{"name":"Retention"}', "add_job")])]),
            _FakeStream([_chunk(content="Understood, I left it alone.")]),
        ],
    )
    registry = ApprovalRegistry()

    frames = _collect_answering(
        _request(approvals=True),
        registry,
        ApprovalDecision(approved=False, reason="not yet"),
    )
    events = _parse(frames)

    assert _Mcp.calls == []
    declined = [data for name, data in events if name == "tool" and data["status"] == "declined"]
    assert len(declined) == 1
    assert "declined to run add_job" in declined[0]["preview"]
    assert "not yet" in declined[0]["preview"]
    terminals = [name for name, _ in events if name in {"message", "error"}]
    assert terminals == ["message"]


def test_an_expired_gate_tells_the_model_nothing_changed(monkeypatch) -> None:
    _install(
        monkeypatch,
        [
            _FakeStream([_chunk(tool_calls=[_tool_call('{"name":"Retention"}', "add_job")])]),
            _FakeStream([_chunk(content="I did not change anything.")]),
        ],
    )

    async def _expired(*args: Any, **kwargs: Any) -> None:
        return None

    monkeypatch.setattr(chat, "wait_for_decision", _expired)

    events = _parse(_collect(_request(approvals=True), approvals=ApprovalRegistry()))

    assert _Mcp.calls == []
    declined = [data for name, data in events if name == "tool" and data["status"] == "declined"]
    assert len(declined) == 1
    assert "expired" in declined[0]["preview"]
    assert [name for name, _ in events if name in {"message", "error"}] == ["message"]


@pytest.mark.parametrize(
    "name",
    [
        "schedule_work",
        "trigger_scheduled_work",
        "cancel_scheduled_work",
        "mark_signal_read",
        "dismiss_signal",
        "unknown_tool",
    ],
)
def test_declining_a_contract_write_or_unknown_tool_prevents_execution(monkeypatch, name) -> None:
    _install(
        monkeypatch,
        [
            _FakeStream([_chunk(tool_calls=[_tool_call("{}", name)])]),
            _FakeStream([_chunk(content="Nothing changed.")]),
        ],
    )
    events = _parse(
        _collect_answering(
            _request(approvals=True), ApprovalRegistry(), ApprovalDecision(approved=False)
        )
    )
    assert [data["name"] for event, data in events if event == "approval"] == [name]
    assert _Mcp.calls == []


def test_approval_classification_preserves_reads_and_local_surfaces(monkeypatch) -> None:
    from agentic_odi_core.contract import TOOL_SPECS, ToolEffect, ToolSpec

    assert not chat.is_mutating_tool("get_jobs")
    assert not chat.is_mutating_tool("compute_opportunity")
    assert not chat.is_mutating_tool("evaluate_outcome")
    assert not chat.is_mutating_tool("remember")
    assert not chat.is_mutating_tool("render_ui")
    assert chat.is_mutating_tool("add_connector")
    assert chat.is_mutating_tool("open_study")
    assert not chat.is_mutating_tool("list_studies")
    monkeypatch.setitem(
        TOOL_SPECS,
        "get_future_write",
        ToolSpec(name="get_future_write", summary="writes", effect=ToolEffect.WRITE),
    )
    assert chat.is_mutating_tool("get_future_write")


def test_model_receives_visible_turn_history_in_order() -> None:
    request = _request(
        messages=[
            ChatMessage(role="user", content="Earlier question", id="m-1"),
            ChatMessage(role="assistant", content="Earlier answer", id="m-2"),
            ChatMessage(role="user", content="Latest question", id="m-3"),
        ]
    )

    messages = chat._to_openai_messages(request)

    assert messages[1:] == [
        {"role": "user", "content": "Earlier question"},
        {"role": "assistant", "content": "Earlier answer"},
        {"role": "user", "content": "Latest question"},
    ]


def test_attachment_text_is_part_of_the_user_turn_the_model_reads() -> None:
    request = _request(
        attachments=[
            AttachmentRef(
                name="call-notes.md",
                content_type="text/markdown",
                size=120,
                text="Customer said the export is too slow.",
            )
        ]
    )

    messages = chat._to_openai_messages(request)
    user = messages[-1]

    assert user["role"] == "user"
    assert "Customer said the export is too slow." in user["content"]
    assert "[Attached file: call-notes.md]" in user["content"]


def test_an_image_attachment_becomes_a_vision_part() -> None:
    request = _request(
        attachments=[
            AttachmentRef(
                name="whiteboard.png",
                content_type="image/png",
                size=2048,
                data_url="data:image/png;base64,AAAA",
            )
        ]
    )

    user = chat._to_openai_messages(request)[-1]

    assert isinstance(user["content"], list)
    assert user["content"][0]["type"] == "text"
    assert user["content"][1] == {
        "type": "image_url",
        "image_url": {"url": "data:image/png;base64,AAAA"},
    }


def test_chat_request_bounds_attachments_and_messages() -> None:
    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        _request(attachments=[AttachmentRef(name="x")] * 6)
    with pytest.raises(ValidationError):
        _request(messages=[ChatMessage(role="user", content="hi")] * 1001)


def test_image_parts_only_forward_matching_image_data_urls() -> None:
    evil = AttachmentRef(
        name="x.png", content_type="image/png", data_url="https://evil.example/x.png"
    )
    html = AttachmentRef(
        name="y.png",
        content_type="image/png",
        data_url="data:text/html;base64,AAAA",
    )
    mismatched = AttachmentRef(
        name="z.png", content_type="image/jpeg", data_url="data:image/png;base64,AAAA"
    )
    assert chat._image_parts([evil, html, mismatched]) == []


def test_attachments_are_bounded(monkeypatch) -> None:
    attachments = [
        AttachmentRef(name=f"note-{index}.md", content_type="text/markdown", text="x" * 500)
        for index in range(9)
    ]

    block = chat._attachment_block(attachments)

    assert block.count("[Attached file:") == chat.MAX_ATTACHMENTS


def test_attachment_text_is_truncated(monkeypatch) -> None:
    block = chat._attachment_block(
        [AttachmentRef(name="big.md", content_type="text/markdown", text="y" * 50_000)]
    )

    assert len(block) < 50_000
    assert chat.MAX_ATTACHMENT_TEXT < 50_000


def test_a_bmp_file_at_the_client_limit_arrives_whole(monkeypatch) -> None:
    """The client cap and the sidecar cap agree for BMP text.

    The studio refuses a text file longer than `MAX_ATTACHMENT_CHARS` (20,000)
    before it is sent, and the sidecar slices at `MAX_ATTACHMENT_TEXT` (20,000).
    For BMP text every character is one UTF-16 unit on the client and one code
    point here, so a file the client accepts arrives whole: the sidecar slice
    only ever bites on text the client would already have refused. The two
    counts diverge for astral characters (an emoji is two UTF-16 units but one
    code point), which makes the client the stricter of the two; that is
    deliberate and neither limit is changed to paper over it.
    """
    at_limit = "a" * chat.MAX_ATTACHMENT_TEXT
    assert len(at_limit) == chat.MAX_ATTACHMENT_TEXT

    block = chat._attachment_block(
        [AttachmentRef(name="notes.md", content_type="text/markdown", text=at_limit)]
    )

    # The whole 20,000-character file is in the block, unshortened: the body
    # between the label lines is exactly the text that was attached.
    body = block.split("\n", 1)[1].rsplit("\n", 1)[0]
    assert body == at_limit
    assert len(body) == chat.MAX_ATTACHMENT_TEXT


def test_a_client_accepted_file_with_an_emoji_arrives_whole() -> None:
    """A 20,000-UTF-16-unit file with one emoji reaches the sidecar intact.

    The client counts UTF-16 code units (`String.length`); the sidecar counts
    code points (`len()` on a Python `str`). 19,998 BMP characters plus one
    astral emoji is 20,000 units on the client — exactly what it allows — but
    only 19,999 code points here, so the sidecar keeps every code point. The
    counts diverge for astral characters, and the client is the stricter of the
    two: nothing the client accepts is cut here. Neither limit is changed to
    paper over the difference.
    """
    text = "a" * 19_998 + "🎯"
    assert len(text.encode("utf-16-le")) // 2 == 20_000  # client units
    assert len(text) == 19_999  # sidecar code points

    block = chat._attachment_block(
        [AttachmentRef(name="notes.md", content_type="text/markdown", text=text)]
    )

    body = block.split("\n", 1)[1].rsplit("\n", 1)[0]
    assert body == text
    assert "🎯" in body


def test_a_cited_sentence_names_the_record_not_the_tool(monkeypatch) -> None:
    _install(
        monkeypatch,
        [
            _FakeStream([_chunk(tool_calls=[_tool_call("{}", "list_evidence")])]),
            _FakeStream([_chunk(content="Three accounts stalled. [[ev:E-1]]")]),
        ],
    )
    _Mcp.tool_result = '[{"id": "E-1", "name": "Call with Acme", "source_name": "Gong"}]'

    events = _parse(_collect(_request()))

    message = next(data for name, data in events if name == "message")
    assert message["content"] == "Three accounts stalled. [[ev:E-1]]"
    assert message["claims"] == [
        {
            "index": 0,
            "text": "Three accounts stalled.",
            "status": "cited",
            "evidence": [{"id": "E-1", "name": "Call with Acme", "source_name": "Gong"}],
            "reason": None,
        }
    ]


def test_an_id_the_turn_never_received_is_downgraded(monkeypatch) -> None:
    _install(
        monkeypatch,
        [
            _FakeStream([_chunk(tool_calls=[_tool_call("{}", "list_evidence")])]),
            _FakeStream([_chunk(content="They churned. [[ev:E-9]]")]),
        ],
    )
    _Mcp.tool_result = "[]"

    events = _parse(_collect(_request()))

    claim = next(data for name, data in events if name == "message")["claims"][0]
    assert claim["status"] == "uncited"
    assert claim["reason"] == "unknown_evidence_id"
    assert claim["evidence"] == []


def test_a_hypothesis_and_an_unmarked_sentence_still_reach_the_reader(monkeypatch) -> None:
    _install(
        monkeypatch,
        [_FakeStream([_chunk(content="Nobody said why. [[hypothesis]] It is a guess.")])],
    )

    events = _parse(_collect(_request()))

    claims = next(data for name, data in events if name == "message")["claims"]
    assert [claim["status"] for claim in claims] == ["hypothesis", "uncited"]
    assert [name for name, _ in events if name in {"message", "error"}] == ["message"]


def test_an_offline_reply_carries_no_claims(monkeypatch) -> None:
    async def _unhealthy(*args: Any, **kwargs: Any) -> tuple[bool, str]:
        return False, "down"

    monkeypatch.setattr(chat, "check_llm_health", _unhealthy)
    monkeypatch.setattr(chat, "is_endpoint_reachable", lambda url, timeout: True)

    events = _parse(_collect(_request()))

    message = next(data for name, data in events if name == "message")
    assert "claims" not in message


def test_claims_are_persisted_with_the_turn(monkeypatch) -> None:
    _install(
        monkeypatch,
        [
            _FakeStream([_chunk(tool_calls=[_tool_call("{}", "list_evidence")])]),
            _FakeStream([_chunk(content="Three accounts stalled. [[ev:E-1]]")]),
        ],
    )
    _Mcp.tool_result = '[{"id": "E-1", "name": "Call with Acme", "source_name": "Gong"}]'
    memory = StudioMemory(":memory:")

    async def _run() -> list[str]:
        return [frame async for frame in chat.stream_chat(_request(), memory=memory)]

    asyncio.run(_run())

    conversation = memory.latest_conversation()
    assert conversation is not None
    assistant = memory.conversation_tree(conversation.id)[-1]
    assert assistant.claims[0].status == "cited"
    assert assistant.claims[0].evidence[0].name == "Call with Acme"


def _offline(monkeypatch) -> None:
    """Force the deterministic tier: no MCP, no model, one short reply."""

    async def _unhealthy(*args: Any, **kwargs: Any) -> tuple[bool, str]:
        return False, "down"

    monkeypatch.setattr(chat, "check_llm_health", _unhealthy)
    monkeypatch.setattr(chat, "is_endpoint_reachable", lambda url, timeout: True)


def _memory_that_forgets_replies(monkeypatch) -> StudioMemory:
    """A store that keeps what the person typed and fails on every reply."""
    memory = StudioMemory(":memory:")
    real_append = memory.append_turn

    def _append(*args: Any, **kwargs: Any) -> int:
        role = kwargs.get("role", args[1] if len(args) > 1 else "")
        if role == "assistant":
            raise RuntimeError("the store is closed")
        return real_append(*args, **kwargs)

    monkeypatch.setattr(memory, "append_turn", _append)
    return memory


def _ask_and_answer(memory: StudioMemory) -> list[str]:
    async def _run() -> list[str]:
        return [
            frame
            async for frame in chat.stream_chat(_request(), memory=memory, request_id="req-466")
        ]

    return asyncio.run(_run())


def _warnings(caplog) -> list[str]:
    return [r.getMessage() for r in caplog.records if r.levelname == "WARNING"]


def test_a_reply_that_is_not_stored_still_finishes(monkeypatch) -> None:
    _offline(monkeypatch)
    memory = _memory_that_forgets_replies(monkeypatch)

    frames = _ask_and_answer(memory)

    message = next(data for name, data in _parse(frames) if name == "message")
    assert message["content"]


def test_a_reply_that_is_not_stored_logs_a_warning(monkeypatch, caplog) -> None:
    _offline(monkeypatch)
    memory = _memory_that_forgets_replies(monkeypatch)

    with caplog.at_level(logging.WARNING, logger="agentic_odi_studio_api.studio.chat"):
        _ask_and_answer(memory)

    assert len(_warnings(caplog)) == 1


def test_the_persistence_warning_names_the_request_and_the_error(monkeypatch, caplog) -> None:
    _offline(monkeypatch)
    memory = _memory_that_forgets_replies(monkeypatch)

    with caplog.at_level(logging.WARNING, logger="agentic_odi_studio_api.studio.chat"):
        _ask_and_answer(memory)

    warning = _warnings(caplog)[0]
    assert "req-466" in warning
    assert "RuntimeError" in warning
    assert "assistant" in warning


def test_the_persistence_warning_quotes_nothing_anyone_said(monkeypatch, caplog) -> None:
    _offline(monkeypatch)
    memory = _memory_that_forgets_replies(monkeypatch)
    secret_words = "Propagate the quarterly hiring freeze"
    request = _request(
        api_key="sk-supersecret",
        messages=[ChatMessage(role="user", content=secret_words, id="m-1")],
    )

    async def _run() -> None:
        async for _frame in chat.stream_chat(request, memory=memory, request_id="req-466"):
            pass

    with caplog.at_level(logging.WARNING, logger="agentic_odi_studio_api.studio.chat"):
        asyncio.run(_run())
    logged = "\n".join(_warnings(caplog))
    assert logged
    assert secret_words not in logged
    assert "sk-supersecret" not in logged


def _turn_payload(caplog) -> dict[str, Any]:
    records = [
        record
        for record in caplog.records
        if record.name == "agentic_odi_studio_api.studio.observability"
    ]
    assert records, "expected one turn log line"
    return json.loads(records[-1].getMessage())


def test_a_usage_chunk_lands_in_the_turn_line(monkeypatch, caplog) -> None:
    chat._USAGE_UNSUPPORTED.clear()
    _install(
        monkeypatch,
        [_FakeStream([_chunk(content="Done."), _usage_chunk(120, 40, 160)])],
    )

    with caplog.at_level(logging.INFO, logger="agentic_odi_studio_api.studio.observability"):
        _collect(_request())

    payload = _turn_payload(caplog)
    assert payload["prompt_tokens"] == 120
    assert payload["completion_tokens"] == 40
    assert payload["total_tokens"] == 160
    assert payload["model"] == "model"


def test_a_backend_without_usage_records_null_counts(monkeypatch, caplog) -> None:
    chat._USAGE_UNSUPPORTED.clear()
    _install(monkeypatch, [_FakeStream([_chunk(content="Done.")])])

    with caplog.at_level(logging.INFO, logger="agentic_odi_studio_api.studio.observability"):
        _collect(_request())

    payload = _turn_payload(caplog)
    assert payload["prompt_tokens"] is None
    assert payload["completion_tokens"] is None
    assert payload["total_tokens"] is None


def test_a_rejected_include_usage_is_retried_without_it(monkeypatch, caplog) -> None:
    """A backend that 400s on include_usage still completes, without counts."""
    chat._USAGE_UNSUPPORTED.clear()
    calls: list[dict[str, Any]] = []

    class _Rejecting:
        def __init__(self, **kwargs: Any) -> None:
            self.chat = SimpleNamespace(completions=self)

        async def create(self, **kwargs: Any) -> Any:
            calls.append(kwargs)
            if "stream_options" in kwargs:
                raise _bad_request()
            return _FakeStream([_chunk(content="Done.")])

    def _bad_request() -> Any:
        import httpx2

        request = httpx2.Request("POST", "http://llm/v1/chat/completions")
        response = httpx2.Response(400, request=request)
        return chat.openai.BadRequestError("unsupported", response=response, body=None)

    async def _healthy(*args: Any, **kwargs: Any) -> tuple[bool, str]:
        return True, "ok"

    monkeypatch.setattr(chat, "check_llm_health", _healthy)
    monkeypatch.setattr(mcp_data, "McpClient", _Mcp)
    monkeypatch.setattr(mcp_data, "load_token", lambda: None)
    monkeypatch.setattr(chat, "is_endpoint_reachable", lambda url, timeout: True)
    monkeypatch.setattr(chat, "AsyncOpenAI", lambda **kwargs: _Rejecting(**kwargs))

    with caplog.at_level(logging.INFO, logger="agentic_odi_studio_api.studio.observability"):
        events = _parse(_collect(_request()))

    assert any(name == "message" for name, _ in events)
    assert "stream_options" in calls[0]
    assert "stream_options" not in calls[1]
    # The backend is remembered, so the probe is not repeated for this process.
    assert "http://llm/v1" in chat._USAGE_UNSUPPORTED
    assert _turn_payload(caplog)["total_tokens"] is None


def _study_with_service() -> tuple[Any, Any]:
    client = TestClient(create_app(InMemoryRepository()))
    service = client.app.state.service  # type: ignore[attr-defined]
    job = service.add_job("Reconcile supplier invoices")
    study = service.open_study(job.id, "Q3 sweep", wave=1)
    return service, study


def test_a_completed_turn_records_usage_against_the_selected_study(monkeypatch) -> None:
    service, study = _study_with_service()
    _install(monkeypatch, [_FakeStream([_chunk(content="Done."), _usage_chunk(100, 40, 140)])])

    events = _parse(_collect(_request(study_id=study.id), local_service=service))

    assert any(name == "message" for name, _ in events)
    records = service.list_study_usage(study.id)
    assert len(records) == 1
    assert records[0].input_tokens == 100
    assert records[0].output_tokens == 40
    assert records[0].duration_ms is not None
    assert service.study_usage_totals(study.id) == {
        "runs": 1,
        "input_tokens": 100,
        "output_tokens": 40,
        "complete": True,
    }


def test_a_turn_without_a_study_records_nothing(monkeypatch) -> None:
    service, study = _study_with_service()
    _install(monkeypatch, [_FakeStream([_chunk(content="Done."), _usage_chunk(100, 40, 140)])])

    _parse(_collect(_request(), local_service=service))

    assert service.list_study_usage(study.id) == []


def test_a_turn_for_an_unknown_study_still_answers_and_records_nothing(monkeypatch) -> None:
    service, _ = _study_with_service()
    _install(monkeypatch, [_FakeStream([_chunk(content="Done."), _usage_chunk(100, 40, 140)])])

    events = _parse(_collect(_request(study_id="STUDY-MISSING"), local_service=service))

    assert any(name == "message" for name, _ in events)
    assert service.list_study_usage("STUDY-MISSING") == []


class _HangCallMcp(_Mcp):
    async def call_tool(self, name: str, arguments: dict[str, Any]) -> str:
        await asyncio.sleep(10)
        return "ok"


class _HangListMcp(_Mcp):
    async def list_tools(self) -> list[Any]:
        await asyncio.sleep(10)
        return []


def test_hung_tool_call_times_out_into_a_tool_error_frame(monkeypatch) -> None:
    monkeypatch.setattr(chat, "MCP_TOOL_CALL_TIMEOUT_S", 0.05)
    _install(
        monkeypatch,
        [
            _FakeStream([_chunk(tool_calls=[_tool_call('{"ignored": true}')])]),
            _FakeStream([_chunk(content="done")]),
        ],
    )
    monkeypatch.setattr(mcp_data, "McpClient", _HangCallMcp)
    _HangCallMcp.calls = []

    events = _parse(_collect(_request()))

    tool_events = [data for name, data in events if name == "tool"]
    assert any(
        d.get("status") == "error"
        and "Error calling get_jobs" in str(d.get("preview", ""))
        and "timed out" in str(d.get("preview", ""))
        for d in tool_events
    )
    assert not any(name == "canvas_dirty" for name, _ in events)
    assert any(name == "message" for name, _data in events)


def test_hung_mutating_tool_call_marks_canvas_dirty(monkeypatch) -> None:
    monkeypatch.setattr(chat, "MCP_TOOL_CALL_TIMEOUT_S", 0.05)
    _install(
        monkeypatch,
        [
            _FakeStream([_chunk(tool_calls=[_tool_call('{"name": "J"}', name="add_job")])]),
            _FakeStream([_chunk(content="done")]),
        ],
    )
    monkeypatch.setattr(mcp_data, "McpClient", _HangCallMcp)
    _HangCallMcp.calls = []

    events = _parse(_collect(_request(approvals=False)))

    tool_events = [data for name, data in events if name == "tool"]
    assert any(
        d.get("status") == "error"
        and "Error calling add_job" in str(d.get("preview", ""))
        and "timed out" in str(d.get("preview", ""))
        for d in tool_events
    )
    canvas_dirty_events = [data for name, data in events if name == "canvas_dirty"]
    assert any(d.get("value") is True for d in canvas_dirty_events)


def test_hung_list_tools_times_out_into_a_clean_error_frame(monkeypatch) -> None:
    monkeypatch.setattr(chat, "MCP_LIST_TOOLS_TIMEOUT_S", 0.05)
    _install(monkeypatch, [_FakeStream([_chunk(content="hi")])])
    monkeypatch.setattr(mcp_data, "McpClient", _HangListMcp)

    events = _parse(_collect(_request()))

    errors = [data for name, data in events if name == "error"]
    assert errors
    assert errors[-1]["error"]["code"] == "mcp_unreachable"


def test_chat_turn_closes_the_llm_client(monkeypatch) -> None:
    closed: list[bool] = []

    class _ClosingOpenAI(_FakeOpenAI):
        async def close(self) -> None:
            closed.append(True)

    streams = [_FakeStream([_chunk(content="hi")])]
    _install(monkeypatch, streams)
    monkeypatch.setattr(chat, "AsyncOpenAI", lambda **kwargs: _ClosingOpenAI(streams, **kwargs))

    _collect(_request())

    assert closed == [True]
