from __future__ import annotations

from typing import Any, cast

import httpx
import pytest
from agentic_odi_connectors import ConnectorHTTPClient, new_http_client, new_sync_http_client


@pytest.fixture(autouse=True)
def _clear_http_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in (
        "AGENTIC_ODI_HTTP_POOL_SIZE",
        "AGENTIC_ODI_HTTP_TIMEOUT",
        "AGENTIC_ODI_HTTP_RETRIES",
    ):
        monkeypatch.delenv(name, raising=False)


@pytest.mark.asyncio
async def test_absent_values_use_defaults() -> None:
    async with new_http_client() as client:
        assert client.pool_size == 10
        assert client.timeout == 30.0
        assert client.retries == 3
        assert client.client.timeout.read == 30.0


@pytest.mark.asyncio
async def test_pool_size_comes_from_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGENTIC_ODI_HTTP_POOL_SIZE", "20")

    async with new_http_client() as client:
        assert client.pool_size == 20
        pool = cast(Any, client.client._transport)._pool
        assert pool._max_connections == 20


@pytest.mark.asyncio
async def test_timeout_comes_from_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGENTIC_ODI_HTTP_TIMEOUT", "60")

    async with new_http_client() as client:
        assert client.timeout == 60.0
        assert client.client.timeout.read == 60.0


@pytest.mark.asyncio
async def test_retries_come_from_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGENTIC_ODI_HTTP_RETRIES", "0")

    async with new_http_client() as client:
        assert client.retries == 0


@pytest.mark.asyncio
async def test_invalid_environment_values_raise(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGENTIC_ODI_HTTP_POOL_SIZE", "not-a-number")
    monkeypatch.setenv("AGENTIC_ODI_HTTP_TIMEOUT", "-5")

    with pytest.raises(ValueError, match="AGENTIC_ODI_HTTP_POOL_SIZE"):
        new_http_client()


def test_a_typo_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGENTIC_ODI_HTTP_POOL_SIZE", "not-a-number")

    with pytest.raises(ValueError, match="AGENTIC_ODI_HTTP_POOL_SIZE"):
        new_http_client()


def test_a_zero_timeout_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGENTIC_ODI_HTTP_TIMEOUT", "0")

    with pytest.raises(ValueError, match="AGENTIC_ODI_HTTP_TIMEOUT"):
        new_http_client()


def test_a_nan_timeout_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGENTIC_ODI_HTTP_TIMEOUT", "nan")

    with pytest.raises(ValueError, match="AGENTIC_ODI_HTTP_TIMEOUT"):
        new_http_client()


def test_a_negative_pool_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGENTIC_ODI_HTTP_POOL_SIZE", "-1")

    with pytest.raises(ValueError, match="AGENTIC_ODI_HTTP_POOL_SIZE"):
        new_http_client()


@pytest.mark.asyncio
async def test_a_valid_value_is_used(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGENTIC_ODI_HTTP_TIMEOUT", "2.5")

    async with new_http_client() as client:
        assert client.timeout == 2.5


@pytest.mark.asyncio
async def test_the_client_is_usable_as_an_async_context_manager() -> None:
    async with ConnectorHTTPClient(pool_size=4) as client:
        assert client.client.is_closed is False
    assert client.client.is_closed is True


def test_sync_client_uses_env_pool_and_timeout(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGENTIC_ODI_HTTP_POOL_SIZE", "20")
    monkeypatch.setenv("AGENTIC_ODI_HTTP_TIMEOUT", "60")

    with new_sync_http_client() as client:
        assert client.timeout.read == 60.0
        pool = cast(Any, client._transport)._pool
        assert pool._max_connections == 20


def test_sync_client_round_trips_through_a_mock_transport() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b"ok")

    with new_sync_http_client(transport=httpx.MockTransport(handler)) as client:
        response = client.get("http://example.test/x")

    assert response.status_code == 200
    assert response.content == b"ok"


def _clear_proxy_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in (
        "http_proxy",
        "https_proxy",
        "all_proxy",
        "no_proxy",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "ALL_PROXY",
        "NO_PROXY",
    ):
        monkeypatch.delenv(name, raising=False)


def test_sync_client_preserves_environment_proxy_routing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _clear_proxy_env(monkeypatch)
    monkeypatch.setenv("AGENTIC_ODI_HTTP_POOL_SIZE", "7")
    monkeypatch.setenv("http_proxy", "http://proxy.example:8080")
    monkeypatch.setenv("https_proxy", "http://secure.example:8443")
    monkeypatch.setenv("no_proxy", "localhost")

    with new_sync_http_client() as client:
        mounts = {
            str(cast(Any, pattern).pattern): transport
            for pattern, transport in cast(Any, client._mounts).items()
        }

    http_pool = mounts["http://"]._pool
    assert http_pool._proxy_url.host == b"proxy.example"
    assert http_pool._proxy_url.port == 8080
    assert http_pool._max_connections == 7
    https_pool = mounts["https://"]._pool
    assert https_pool._proxy_url.host == b"secure.example"
    # NO_PROXY hosts keep httpx's own direct (None) mount.
    assert mounts["all://localhost"] is None


def test_sync_client_honors_no_proxy_star(monkeypatch: pytest.MonkeyPatch) -> None:
    _clear_proxy_env(monkeypatch)
    monkeypatch.setenv("http_proxy", "http://proxy.example:8080")
    monkeypatch.setenv("no_proxy", "*")

    with new_sync_http_client() as client:
        mounts = {
            str(cast(Any, pattern).pattern): transport
            for pattern, transport in cast(Any, client._mounts).items()
        }

    # NO_PROXY=* bypasses every proxy, so no scheme mount may route
    # through one; only the direct fallback remains.
    assert "http://" not in mounts
    assert "https://" not in mounts


@pytest.mark.parametrize(
    ("method", "status", "followed"),
    [
        ("POST", 307, False),
        ("POST", 308, False),
        ("PUT", 302, False),
        ("POST", 301, True),
        ("POST", 302, True),
        ("POST", 303, True),
        ("GET", 307, True),
        ("GET", 308, True),
    ],
)
def test_sync_client_redirect_policy_matches_urllib(
    method: str, status: int, followed: bool
) -> None:
    seen: list[tuple[str, bytes]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.method, request.content))
        if request.url.path == "/start":
            return httpx.Response(status, headers={"Location": "https://elsewhere.test/target"})
        return httpx.Response(200, content=b"final")

    with new_sync_http_client(transport=httpx.MockTransport(handler)) as client:
        if followed:
            response = client.request(method, "https://api.example.test/start", content=b'{"q": 1}')
            assert response.status_code == 200
            assert response.content == b"final"
            assert [call[0] for call in seen] == [method, "GET"]
        else:
            with pytest.raises(httpx.HTTPStatusError):
                client.request(method, "https://api.example.test/start", content=b'{"q": 1}')
            # The redirect target never receives the request (or its body).
            assert seen == [(method, b'{"q": 1}')]


@pytest.mark.asyncio
async def test_env_proxy_is_preserved_for_default_client(monkeypatch: pytest.MonkeyPatch) -> None:
    import httpx

    monkeypatch.setenv("HTTPS_PROXY", "http://proxy.internal:8443")

    async with new_http_client() as default_client:
        assert any("https://" in str(pattern.pattern) for pattern in default_client.client._mounts)

    async with ConnectorHTTPClient(
        transport=httpx.MockTransport(lambda r: httpx.Response(200))
    ) as mocked:
        assert mocked.client._mounts == {}


@pytest.mark.asyncio
async def test_async_read_bytes_rejects_a_post_307_without_sending_body() -> None:
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(307, headers={"Location": "https://elsewhere.test/target"})

    async with ConnectorHTTPClient(transport=httpx.MockTransport(handler), retries=0) as client:
        with pytest.raises(httpx.HTTPStatusError, match="307"):
            await client.read_bytes(
                "POST",
                "https://api.example.test/start",
                max_bytes=100,
                content=b'{"q": 1}',
            )

    assert len(calls) == 1
    assert calls[0].content == b'{"q": 1}'
