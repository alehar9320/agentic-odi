"""The client spends one bounded retry budget across transient statuses and connection failures.

``httpx.AsyncHTTPTransport(retries=...)`` only retries connection failures, so
a 429 with ``Retry-After`` or a 503 mid-ingest reached the caller on the first
attempt. These tests pin the status-aware loop that sits above it, plus the
guards that keep a retry from duplicating a write or replaying a spent stream.
"""

from __future__ import annotations

import math
from collections.abc import Callable
from typing import Any, cast

import httpx
import pytest
from agentic_odi_connectors import ConnectorHTTPClient
from agentic_odi_connectors.http import (
    BACKOFF_BASE,
    BACKOFF_CAP,
    MAX_RETRY_AFTER,
    RETRY_STATUSES,
)


class SleepRecorder:
    """Stands in for ``asyncio.sleep`` so a test never waits."""

    def __init__(self) -> None:
        self.delays: list[float] = []

    async def __call__(self, delay: float) -> None:
        self.delays.append(delay)


def client_with(
    handler: Callable[[httpx.Request], httpx.Response],
    *,
    retries: int = 3,
    sleep: SleepRecorder | None = None,
) -> ConnectorHTTPClient:
    return ConnectorHTTPClient(
        retries=retries,
        sleep=sleep,
        transport=httpx.MockTransport(handler),
    )


@pytest.mark.asyncio
async def test_a_429_with_retry_after_is_retried_after_the_upstream_pause() -> None:
    calls: list[httpx.Request] = []
    sleep = SleepRecorder()

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        if len(calls) == 1:
            return httpx.Response(429, headers={"Retry-After": "0"})
        return httpx.Response(200, json={"ok": True})

    async with client_with(handler, sleep=sleep) as client:
        response = await client.get("https://api.example.test/records")

    assert response.status_code == 200
    assert len(calls) == 2
    assert sleep.delays == [0.0]


@pytest.mark.asyncio
async def test_a_503_is_retried_with_backoff_when_no_retry_after_is_sent() -> None:
    calls: list[httpx.Request] = []
    sleep = SleepRecorder()

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(503) if len(calls) == 1 else httpx.Response(200)

    async with client_with(handler, sleep=sleep) as client:
        response = await client.get("https://api.example.test/records")

    assert response.status_code == 200
    assert len(calls) == 2
    assert len(sleep.delays) == 1
    assert BACKOFF_BASE * 0.5 <= sleep.delays[0] <= BACKOFF_CAP


@pytest.mark.asyncio
async def test_retry_after_is_clamped_to_the_ceiling() -> None:
    sleep = SleepRecorder()

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, headers={"Retry-After": "999"})

    async with client_with(handler, retries=1, sleep=sleep) as client:
        await client.get("https://api.example.test/records")

    assert sleep.delays == [MAX_RETRY_AFTER]


@pytest.mark.asyncio
async def test_a_non_numeric_retry_after_falls_back_to_backoff() -> None:
    sleep = SleepRecorder()

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503, headers={"Retry-After": "Wed, 21 Oct 2026 07:28:00 GMT"})

    async with client_with(handler, retries=1, sleep=sleep) as client:
        await client.get("https://api.example.test/records")

    assert len(sleep.delays) == 1
    assert BACKOFF_BASE * 0.5 <= sleep.delays[0] <= BACKOFF_CAP


@pytest.mark.asyncio
@pytest.mark.parametrize("value", ["NaN", "nan", "inf", "-inf"])
async def test_a_non_finite_retry_after_falls_back_to_a_finite_backoff(value: str) -> None:
    """A `Retry-After` that parses but is not a pause must not reach `sleep`."""
    sleep = SleepRecorder()

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503, headers={"Retry-After": value})

    async with client_with(handler, retries=1, sleep=sleep) as client:
        await client.get("https://api.example.test/records")

    assert len(sleep.delays) == 1
    assert math.isfinite(sleep.delays[0])
    assert BACKOFF_BASE * 0.5 <= sleep.delays[0] <= BACKOFF_CAP


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [400, 401, 404, 500])
async def test_a_non_retryable_status_is_returned_on_the_first_attempt(status: int) -> None:
    calls: list[httpx.Request] = []
    sleep = SleepRecorder()

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(status)

    async with client_with(handler, sleep=sleep) as client:
        response = await client.get("https://api.example.test/records")

    assert response.status_code == status
    assert len(calls) == 1
    assert sleep.delays == []


@pytest.mark.asyncio
async def test_attempts_are_bounded_and_the_last_response_is_returned() -> None:
    calls: list[httpx.Request] = []
    sleep = SleepRecorder()

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(503)

    async with client_with(handler, retries=3, sleep=sleep) as client:
        response = await client.get("https://api.example.test/records")

    assert response.status_code == 503
    assert len(calls) == 4
    assert len(sleep.delays) == 3


@pytest.mark.asyncio
async def test_zero_retries_means_one_attempt() -> None:
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(429)

    async with client_with(handler, retries=0) as client:
        response = await client.get("https://api.example.test/records")

    assert response.status_code == 429
    assert len(calls) == 1


@pytest.mark.asyncio
async def test_a_transport_error_inside_the_budget_is_retried() -> None:
    calls: list[httpx.Request] = []
    sleep = SleepRecorder()

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        if len(calls) == 1:
            raise httpx.ConnectError("connection refused")
        return httpx.Response(200)

    async with client_with(handler, sleep=sleep) as client:
        response = await client.get("https://api.example.test/records")

    assert response.status_code == 200
    assert len(calls) == 2


@pytest.mark.asyncio
async def test_a_transport_error_after_the_budget_is_spent_raises() -> None:
    calls: list[httpx.Request] = []
    sleep = SleepRecorder()

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        raise httpx.ConnectError("connection refused")

    async with client_with(handler, retries=2, sleep=sleep) as client:
        with pytest.raises(httpx.TransportError):
            await client.get("https://api.example.test/records")

    assert len(calls) == 3


@pytest.mark.asyncio
async def test_post_is_retried_too() -> None:
    calls: list[httpx.Request] = []
    sleep = SleepRecorder()

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(502) if len(calls) == 1 else httpx.Response(201)

    async with client_with(handler, sleep=sleep) as client:
        response = await client.post("https://api.example.test/records", json={"a": 1})

    assert response.status_code == 201
    assert len(calls) == 2
    assert calls[0].method == "POST"


def test_the_retryable_statuses_are_the_transient_ones() -> None:
    assert RETRY_STATUSES == frozenset({429, 502, 503, 504})


@pytest.mark.asyncio
async def test_a_streamed_post_body_is_sent_once() -> None:
    calls: list[httpx.Request] = []

    async def records():
        yield b'{"a": 1}'

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(503)

    async with client_with(handler, sleep=SleepRecorder()) as client:
        response = await client.post("https://api.example.test/records", content=records())

    assert response.status_code == 503
    assert len(calls) == 1


@pytest.mark.asyncio
async def test_a_post_is_not_replayed_after_a_read_timeout() -> None:
    calls: list[httpx.Request] = []
    sleep = SleepRecorder()

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        raise httpx.ReadTimeout("server took too long", request=request)

    async with client_with(handler, sleep=sleep) as client:
        with pytest.raises(httpx.ReadTimeout):
            await client.post("https://api.example.test/records", json={"a": 1})

    assert len(calls) == 1
    assert sleep.delays == []


@pytest.mark.asyncio
async def test_a_post_is_retried_when_the_connection_never_opened() -> None:
    calls: list[httpx.Request] = []
    sleep = SleepRecorder()

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        if len(calls) == 1:
            raise httpx.ConnectError("connection refused", request=request)
        return httpx.Response(201)

    async with client_with(handler, sleep=sleep) as client:
        response = await client.post("https://api.example.test/records", json={"a": 1})

    assert response.status_code == 201
    assert len(calls) == 2


@pytest.mark.asyncio
async def test_a_get_is_retried_after_a_read_timeout() -> None:
    calls: list[httpx.Request] = []
    sleep = SleepRecorder()

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        if len(calls) == 1:
            raise httpx.ReadTimeout("server took too long", request=request)
        return httpx.Response(200)

    async with client_with(handler, sleep=sleep) as client:
        response = await client.get("https://api.example.test/records")

    assert response.status_code == 200
    assert len(calls) == 2


@pytest.mark.asyncio
async def test_connection_retries_have_a_single_owner() -> None:
    async with ConnectorHTTPClient(retries=3) as client:
        pool = cast(Any, client.client._transport)._pool
        assert pool._retries == 0


@pytest.mark.asyncio
async def test_read_bytes_retries_get_on_streaming_read_timeout() -> None:
    import httpx as _httpx

    attempts = 0
    sleep = SleepRecorder()

    class _FailingStream(_httpx.AsyncByteStream):
        def __init__(self, request: _httpx.Request) -> None:
            self._request = request

        async def __aiter__(self):
            yield b'{"partial":'
            raise _httpx.ReadTimeout("stream stalled", request=self._request)

    def handler(request: _httpx.Request) -> _httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return _httpx.Response(200, stream=_FailingStream(request))
        return _httpx.Response(200, content=b'{"ok": true}')

    async with client_with(handler, retries=2, sleep=sleep) as client:
        status, body = await client.read_bytes(
            "GET", "https://api.example.test/records", max_bytes=1024
        )

    assert status == 200
    assert body == b'{"ok": true}'
    assert attempts == 2
    assert len(sleep.delays) == 1


@pytest.mark.asyncio
async def test_read_bytes_does_not_retry_post_on_streaming_read_timeout() -> None:
    import httpx as _httpx

    attempts = 0
    sleep = SleepRecorder()

    class _FailingStream(_httpx.AsyncByteStream):
        def __init__(self, request: _httpx.Request) -> None:
            self._request = request

        async def __aiter__(self):
            raise _httpx.ReadTimeout("stream stalled", request=self._request)
            yield b""  # pragma: no cover

    def handler(request: _httpx.Request) -> _httpx.Response:
        nonlocal attempts
        attempts += 1
        return _httpx.Response(200, stream=_FailingStream(request))

    async with client_with(handler, retries=2, sleep=sleep) as client:
        with pytest.raises(_httpx.ReadTimeout):
            await client.read_bytes("POST", "https://api.example.test/records", max_bytes=1024)

    assert attempts == 1
    assert sleep.delays == []


@pytest.mark.asyncio
async def test_read_bytes_bounds_gzip_decompression() -> None:
    import gzip

    import httpx as _httpx

    compressed_bomb = gzip.compress(b"x" * 200_000)

    class _CompressedStream(_httpx.AsyncByteStream):
        def __init__(self, data: bytes) -> None:
            self._data = data

        async def __aiter__(self):
            yield self._data

    def handler(_request: _httpx.Request) -> _httpx.Response:
        return _httpx.Response(
            200,
            headers={"Content-Encoding": "gzip"},
            stream=_CompressedStream(compressed_bomb),
        )

    async with client_with(handler, retries=0) as client:
        with pytest.raises(ValueError, match="exceeds"):
            await client.read_bytes("GET", "https://api.example.test/bomb", max_bytes=64)


@pytest.mark.asyncio
@pytest.mark.parametrize("encoding", ["gzip", "deflate"])
async def test_read_bytes_decompresses_valid_streams_within_limit(encoding: str) -> None:
    import gzip
    import zlib

    import httpx as _httpx

    raw = b'{"ok": true}'
    compressed = gzip.compress(raw) if encoding == "gzip" else zlib.compress(raw)

    class _CompressedStream(_httpx.AsyncByteStream):
        async def __aiter__(self):
            yield compressed[:6]
            yield compressed[6:]

    def handler(_request: _httpx.Request) -> _httpx.Response:
        return _httpx.Response(
            200,
            headers={"Content-Encoding": encoding},
            stream=_CompressedStream(),
        )

    async with client_with(handler, retries=0) as client:
        status, body = await client.read_bytes("GET", "https://api.example.test/ok", max_bytes=1024)

    assert status == 200
    assert body == raw


@pytest.mark.asyncio
async def test_read_bytes_strips_credentials_on_cross_origin_redirect_and_blocks_file_redirect() -> (
    None
):
    import httpx as _httpx

    seen_headers: list[dict[str, str]] = []

    def cross_origin_handler(request: _httpx.Request) -> _httpx.Response:
        seen_headers.append(dict(request.headers))
        if request.url.host == "api.example.test":
            return _httpx.Response(302, headers={"Location": "https://cdn.example.test/data"})
        return _httpx.Response(200, content=b'{"ok": true}')

    async with client_with(cross_origin_handler, retries=0) as client:
        status, body = await client.read_bytes(
            "GET",
            "https://api.example.test/records",
            max_bytes=1024,
            headers={
                "Authorization": "Bearer secret",
                "Cookie": "sid=abc",
                "Proxy-Authorization": "Basic xyz",
                "X-API-Key": "k-123",
                "Accept": "application/json",
            },
        )

    assert status == 200
    assert body == b'{"ok": true}'
    assert "authorization" in seen_headers[0]
    for sensitive in ("authorization", "cookie", "proxy-authorization", "x-api-key"):
        assert sensitive not in seen_headers[1]
    assert seen_headers[1]["accept"] == "application/json"

    def file_redirect_handler(_request: _httpx.Request) -> _httpx.Response:
        return _httpx.Response(302, headers={"Location": "file:///etc/passwd"})

    async with client_with(file_redirect_handler, retries=0) as client:
        with pytest.raises(ValueError, match="unsupported URL scheme"):
            await client.read_bytes("GET", "https://api.example.test/records", max_bytes=1024)
