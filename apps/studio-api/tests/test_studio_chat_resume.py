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
