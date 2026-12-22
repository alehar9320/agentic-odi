"""Intra-turn stream resumption: id frames, retry, replay, honest expiry."""

from __future__ import annotations

import asyncio
import json
import time
from typing import Any

from agentic_odi_core import InMemoryRepository
from agentic_odi_studio_api.app import create_app
from agentic_odi_studio_api.studio import chat
from fastapi.testclient import TestClient

OFFLINE = {
    "base_url": "http://127.0.0.1:1/v1",
    "api_key": "k",
    "model": "m",
    "mcp_url": "http://127.0.0.1:1/mcp",
}


def _client() -> TestClient:
    app = create_app(InMemoryRepository())
    client = TestClient(app)
    client.headers.update({"Authorization": f"Bearer {app.state.studio_token}"})
    return client


def _body(assistant_id: str) -> dict[str, Any]:
    return {
        **OFFLINE,
        "messages": [{"role": "user", "content": "hello world", "id": "m-1"}],
        "assistant_id": assistant_id,
    }


def _ids(body: str) -> list[str]:
    return [line[len("id: ") :] for line in body.splitlines() if line.startswith("id: ")]


def test_post_carries_retry_and_sequential_ids() -> None:
    with _client().stream("POST", "/api/chat", json=_body("turn-1")) as response:
        text = "".join(response.iter_text())

    assert "retry: 1500\n" in text
    ids = _ids(text)
    assert ids == [f"turn-1:{seq}" for seq in range(1, len(ids) + 1)]
    assert "event: message" in text


def test_get_streams_replays_exclusively_after_last_event_id() -> None:
    client = _client()
    with client.stream("POST", "/api/chat", json=_body("turn-2")) as response:
        posted = "".join(response.iter_text())
    last_id = _ids(posted)[-1]

    with client.stream(
        "GET",
        "/api/chat/streams/turn-2",
        headers={"Last-Event-ID": last_id},
    ) as replay:
        replayed = "".join(replay.iter_text())

    assert replayed == ""


def test_get_streams_replays_from_the_start_without_a_header() -> None:
    client = _client()
    with client.stream("POST", "/api/chat", json=_body("turn-3")) as response:
        posted = "".join(response.iter_text())

    with client.stream("GET", "/api/chat/streams/turn-3") as replay:
        replayed = "".join(replay.iter_text())

    assert _ids(replayed) == _ids(posted)
    assert "event: message" in replayed


def test_get_streams_unknown_id_says_the_reply_is_no_longer_resumable() -> None:
    with _client().stream("GET", "/api/chat/streams/never-seen") as response:
        text = "".join(response.iter_text())

    assert "event: error" in text
    payload = json.loads(text.split("data: ", 1)[1].splitlines()[0])
    error = payload["error"]
    assert error["code"] == "internal"
    assert error["retryable"] is True
    assert "no longer resumable" in error["message"]


def test_expired_buffer_is_no_longer_resumable() -> None:
    async def _agen() -> Any:
        yield 'event: delta\ndata: {"text":"hi"}\n\n'

    async def _run() -> None:
        buffer = chat.start_turn_stream("turn-old", _agen())
        async for _frame in chat.drain_turn(buffer, after_seq=0):
            pass
        buffer.finished_at = time.monotonic() - chat.RESUME_BUFFER_TTL_SECONDS - 1
        assert chat.get_turn_stream("turn-old") is None

    asyncio.run(_run())


def test_starting_a_turn_purges_buffers_past_their_ttl() -> None:
    async def _agen() -> Any:
        yield 'event: delta\ndata: {"text":"hi"}\n\n'

    async def _run() -> None:
        stale = chat.start_turn_stream("turn-stale", _agen())
        assert stale.task is not None
        await stale.task
        stale.finished_at = time.monotonic() - chat.RESUME_BUFFER_TTL_SECONDS - 1

        fresh = chat.start_turn_stream("turn-fresh", _agen())
        assert fresh.task is not None
        await fresh.task

        # The sweep runs on the next turn: retention stays bounded even when
        # nobody asks for the expired id again.
        assert "turn-stale" not in chat._TURN_STREAMS
        assert "turn-fresh" in chat._TURN_STREAMS

    asyncio.run(_run())


def test_buffer_pump_assigns_ids_and_drain_is_exclusive() -> None:
    async def _agen() -> Any:
        yield 'event: status\ndata: {"phase":"model"}\n\n'
        yield 'event: delta\ndata: {"text":"hi"}\n\n'

    async def _run() -> list[str]:
        buffer = chat.TurnStreamBuffer("turn-unit")
        await chat.pump_turn(buffer, _agen())
        return [frame async for frame in chat.drain_turn(buffer, after_seq=1)]

    frames = asyncio.run(_run())

    assert len(frames) == 1
    assert frames[0].startswith("id: turn-unit:2\n")
    assert '"text":"hi"' in frames[0] or '"text": "hi"' in frames[0]


def test_replay_buffer_overflow_keeps_live_delivery_to_terminal_frame() -> None:
    async def _run() -> tuple[list[str], chat.TurnStreamBuffer | None]:
        huge = "x" * (chat.RESUME_BUFFER_MAX_BYTES // 2 + 1024)

        async def _agen() -> Any:
            yield chat._sse("delta", {"text": huge})
            yield chat._sse("delta", {"text": huge})
            yield chat._sse("message", {"content": "done"})

        buffer = chat.start_turn_stream("turn-big", _agen())
        received = [frame async for frame in chat.drain_turn(buffer, after_seq=0)]
        return received, chat.get_turn_stream("turn-big")

    received, retained = asyncio.run(_run())

    assert len(received) == 3
    assert "event: message" in received[-1]
    assert retained is None


def test_parse_last_event_seq_rejects_non_ascii_and_overlong_tails() -> None:
    assert chat.parse_last_event_seq("turn-1:42", "turn-1") == 42
    assert chat.parse_last_event_seq("turn-1:²", "turn-1") == 0
    assert chat.parse_last_event_seq("turn-1:" + ("9" * 5000), "turn-1") == 0


def test_persist_turn_keeps_distinct_blank_assistant_message_ids(tmp_path: Any) -> None:
    from agentic_odi_studio_api.studio.memory import StudioMemory

    memory = StudioMemory(tmp_path / "memory.db")
    conv = memory.create_conversation("First")

    first = chat._persist_turn(memory, conv.id, "assistant", "", message_id="a-1")
    second = chat._persist_turn(memory, conv.id, "assistant", "", message_id="a-2")

    assert first is not None and second is not None
    assert first.id != second.id
    turns = memory.list_turns(conv.id)
    assert [turn.message_id for turn in turns] == ["a-1", "a-2"]
    updated = memory.get_conversation(conv.id)
    assert updated is not None
    assert updated.head_id == "a-2"


def test_cancel_route_cancels_running_turn_and_skips_usage_and_milestone(
    monkeypatch: Any,
) -> None:
    recorded_usage: list[Any] = []
    recorded_milestones: list[str] = []

    async def _slow_turn(*_args: Any, **_kwargs: Any) -> Any:
        yield chat._sse("status", {"phase": "model"})
        await asyncio.sleep(30)
        yield chat._sse("message", {"content": "should not finish"})

    monkeypatch.setattr(chat, "_turn_frames", _slow_turn)
    monkeypatch.setattr(chat, "_record_study_usage", lambda **kw: recorded_usage.append(kw))
    monkeypatch.setattr(
        chat, "count_milestone", lambda _svc, name: recorded_milestones.append(name)
    )

    async def _run() -> tuple[bool, bool, bool]:
        app = create_app(InMemoryRepository())
        buffer = chat.start_turn_stream(
            "turn-cancel",
            chat.stream_chat(
                chat.ChatRequest(**_body("turn-cancel")),
                local_service=app.state.service,
                request_id="req-cancel",
            ),
        )
        await asyncio.sleep(0.02)
        cancelled = await chat.cancel_turn_stream("turn-cancel")
        assert buffer.task is not None
        return cancelled, buffer.task.cancelled(), buffer.done

    cancelled, task_cancelled, buffer_done = asyncio.run(_run())
    assert cancelled is True
    assert task_cancelled is True
    assert buffer_done is True
    assert recorded_usage == []
    assert recorded_milestones == []

    client = _client()
    resp = client.post("/api/chat/streams/turn-cancel/cancel")
    assert resp.status_code == 200
    assert resp.json() == {"ok": True, "assistant_id": "turn-cancel", "cancelled": False}
    with client.stream("GET", "/api/chat/streams/turn-cancel") as replay:
        assert "no longer resumable" in "".join(replay.iter_text())
