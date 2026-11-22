"""Tests for status-aware retries in ConnectorHTTPClient."""

from __future__ import annotations

import httpx
import pytest
from agentic_odi_connectors import ConnectorHTTPClient
from agentic_odi_connectors.http import BACKOFF_CAP


@pytest.fixture(autouse=True)
def _clear_http_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in (
        "AGENTIC_ODI_HTTP_POOL_SIZE",
        "AGENTIC_ODI_HTTP_TIMEOUT",
        "AGENTIC_ODI_HTTP_RETRIES",
    ):
        monkeypatch.delenv(name, raising=False)


class _RecordingSleep:
    def __init__(self) -> None:
        self.calls: list[float] = []

    async def __call__(self, delay: float) -> None:
        self.calls.append(delay)


async def _handler_429_then_200(request: httpx.Request) -> httpx.Response:
    if not hasattr(_handler_429_then_200, "call_count"):
        _handler_429_then_200.call_count = 0
    _handler_429_then_200.call_count += 1
    if _handler_429_then_200.call_count == 1:
        return httpx.Response(429, headers={"Retry-After": "0"})
    return httpx.Response(200, json={"ok": True})


async def _handler_always_503(request: httpx.Request) -> httpx.Response:
    return httpx.Response(503)


async def _handler_500(request: httpx.Request) -> httpx.Response:
    return httpx.Response(500)


async def _handler_transport_error(request: httpx.Request) -> httpx.Response:
    raise httpx.ConnectError("connection failed")


@pytest.mark.asyncio
async def test_a_429_with_retry_after_is_retried() -> None:
    sleep = _RecordingSleep()
    client = ConnectorHTTPClient(retries=3, sleep=sleep)
    transport = httpx.MockTransport(_handler_429_then_200)
    client.client = httpx.AsyncClient(transport=transport)

    try:
        response = await client.get("http://example.com/api")
    finally:
        await client.aclose()

    assert response.status_code == 200
    assert _handler_429_then_200.call_count == 2
    assert len(sleep.calls) == 1
    assert sleep.calls[0] < 0.1


@pytest.mark.asyncio
async def test_a_500_is_not_retried() -> None:
    sleep = _RecordingSleep()
    client = ConnectorHTTPClient(retries=3, sleep=sleep)
    transport = httpx.MockTransport(_handler_500)
    client.client = httpx.AsyncClient(transport=transport)

    try:
        response = await client.get("http://example.com/api")
    finally:
        await client.aclose()

    assert response.status_code == 500
    assert len(sleep.calls) == 0


@pytest.mark.asyncio
async def test_attempts_are_bounded() -> None:
    sleep = _RecordingSleep()
    client = ConnectorHTTPClient(retries=2, sleep=sleep)
    transport = httpx.MockTransport(_handler_always_503)
    client.client = httpx.AsyncClient(transport=transport)

    try:
        response = await client.get("http://example.com/api")
    finally:
        await client.aclose()

    assert response.status_code == 503
    assert len(sleep.calls) == 2
    assert sleep.calls[0] > 0
    assert sleep.calls[1] > 0


@pytest.mark.asyncio
async def test_a_transport_error_before_the_budget_is_spent_raises() -> None:
    sleep = _RecordingSleep()
    client = ConnectorHTTPClient(retries=1, sleep=sleep)
    transport = httpx.MockTransport(_handler_transport_error)
    client.client = httpx.AsyncClient(transport=transport)

    try:
        with pytest.raises(httpx.ConnectError):
            await client.get("http://example.com/api")
    finally:
        await client.aclose()

    assert len(sleep.calls) == 1


@pytest.mark.asyncio
async def test_retry_after_is_clamped_to_max() -> None:
    call_count = 0

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal call_count
        call_count += 1
        if call_count == 1:
            return httpx.Response(429, headers={"Retry-After": "100"})
        return httpx.Response(200, json={"ok": True})

    sleep = _RecordingSleep()
    client = ConnectorHTTPClient(retries=3, sleep=sleep)
    transport = httpx.MockTransport(handler)
    client.client = httpx.AsyncClient(transport=transport)

    try:
        response = await client.get("http://example.com/api")
    finally:
        await client.aclose()

    assert response.status_code == 200
    assert call_count == 2
    assert len(sleep.calls) == 1
    assert sleep.calls[0] == 10.0


@pytest.mark.asyncio
async def test_post_is_also_retried_on_429() -> None:
    call_count = 0

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal call_count
        call_count += 1
        if call_count == 1:
            return httpx.Response(429, headers={"Retry-After": "0"})
        return httpx.Response(201, json={"created": True})

    sleep = _RecordingSleep()
    client = ConnectorHTTPClient(retries=3, sleep=sleep)
    transport = httpx.MockTransport(handler)
    client.client = httpx.AsyncClient(transport=transport)

    try:
        response = await client.post("http://example.com/api", json={"data": "test"})
    finally:
        await client.aclose()

    assert response.status_code == 201
    assert call_count == 2
    assert len(sleep.calls) == 1


@pytest.mark.asyncio
async def test_502_503_504_are_retried() -> None:
    for status in (502, 503, 504):
        call_count = 0

        async def handler(request: httpx.Request, status=status) -> httpx.Response:
            nonlocal call_count
            call_count += 1
            if call_count == 1:
                return httpx.Response(status)
            return httpx.Response(200, json={"ok": True})

        sleep = _RecordingSleep()
        client = ConnectorHTTPClient(retries=3, sleep=sleep)
        transport = httpx.MockTransport(handler)
        client.client = httpx.AsyncClient(transport=transport)

        try:
            response = await client.get("http://example.com/api")
        finally:
            await client.aclose()

        assert response.status_code == 200, f"status {status} should be retried"
        assert call_count == 2, f"status {status} should retry once"
        assert len(sleep.calls) == 1, f"status {status} should sleep once"


@pytest.mark.asyncio
async def test_400_401_404_are_not_retried() -> None:
    for status in (400, 401, 404):
        call_count = 0

        async def handler(request: httpx.Request, status=status) -> httpx.Response:
            nonlocal call_count
            call_count += 1
            return httpx.Response(status)

        sleep = _RecordingSleep()
        client = ConnectorHTTPClient(retries=3, sleep=sleep)
        transport = httpx.MockTransport(handler)
        client.client = httpx.AsyncClient(transport=transport)

        try:
            response = await client.get("http://example.com/api")
        finally:
            await client.aclose()

        assert response.status_code == status, f"status {status} should not be retried"
        assert call_count == 1, f"status {status} should not retry"
        assert len(sleep.calls) == 0, f"status {status} should not sleep"


@pytest.mark.asyncio
async def test_retry_after_non_numeric_is_ignored() -> None:
    call_count = 0

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal call_count
        call_count += 1
        if call_count == 1:
            return httpx.Response(429, headers={"Retry-After": "not-a-number"})
        return httpx.Response(200, json={"ok": True})

    sleep = _RecordingSleep()
    client = ConnectorHTTPClient(retries=3, sleep=sleep)
    transport = httpx.MockTransport(handler)
    client.client = httpx.AsyncClient(transport=transport)

    try:
        response = await client.get("http://example.com/api")
    finally:
        await client.aclose()

    assert response.status_code == 200
    assert call_count == 2
    assert len(sleep.calls) == 1
    assert sleep.calls[0] > 0


@pytest.mark.asyncio
async def test_backoff_uses_jitter() -> None:
    call_count = 0

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal call_count
        call_count += 1
        if call_count <= 2:
            return httpx.Response(503)
        return httpx.Response(200, json={"ok": True})

    sleep = _RecordingSleep()
    client = ConnectorHTTPClient(retries=3, sleep=sleep)
    transport = httpx.MockTransport(handler)
    client.client = httpx.AsyncClient(transport=transport)

    try:
        response = await client.get("http://example.com/api")
    finally:
        await client.aclose()

    assert response.status_code == 200
    assert call_count == 3
    assert len(sleep.calls) == 2
    assert sleep.calls[0] > 0
    assert sleep.calls[1] > 0
    assert sleep.calls[0] < BACKOFF_CAP
    assert sleep.calls[1] < BACKOFF_CAP
    # Full jitter means each delay is independently sampled from [0, cap];
    # we only assert both are within bounds, not that they increase monotonically.