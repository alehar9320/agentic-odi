from __future__ import annotations

import json
import time
from typing import Any

import pytest
from agentic_odi_connectors.models import (
    HealthStatus,
    IngestBatch,
    PaginationSettings,
    RestConnectorSettings,
)
from agentic_odi_connectors.protocol import Connector
from agentic_odi_connectors.rest.connector import (
    RestConnector,
    WebhookConnector,
    clear_health_cache,
)

Calls = list[tuple[str, str, dict[str, str], bytes | None, float]]


def test_package_exports_all_public_names() -> None:
    import agentic_odi_connectors as connectors

    expected = {
        "DEFAULT_INGEST_RATE",
        "KNOWN_KINDS",
        "LinkPreviewData",
        "REQUIRED_KEYS",
        "clear_health_cache",
        "validate_connector_config",
    }

    assert expected <= set(connectors.__all__)
    assert [name for name in connectors.__all__ if not hasattr(connectors, name)] == []


@pytest.fixture(autouse=True)
def _isolated_health_cache(monkeypatch, tmp_path):
    monkeypatch.setenv("AGENTIC_ODI_CONNECTORS_CACHE", str(tmp_path / "connector-health.json"))


def _fetcher(status: int, payload: Any, calls: Calls | None = None):
    def fetch(
        method: str, url: str, headers: dict[str, str], body: bytes | None, timeout: float
    ) -> tuple[int, bytes]:
        if calls is not None:
            calls.append((method, url, headers, body, timeout))
        text = payload if isinstance(payload, str) else json.dumps(payload)
        return status, text.encode("utf-8")

    return fetch


def _connector(payload: Any, status: int = 200, **settings: Any) -> RestConnector:
    base: dict[str, Any] = {"url": "https://api.example/records"}
    base.update(settings)
    return RestConnector(
        name="jira",
        settings=RestConnectorSettings(**base),
        fetcher=_fetcher(status, payload),
    )


@pytest.mark.asyncio
async def test_health_reports_reachable_on_2xx() -> None:
    status = await _connector([]).health()

    assert status.ok is True
    assert status.message == "reachable"
    assert status.details["status"] == 200


@pytest.mark.asyncio
async def test_health_reports_http_failure() -> None:
    status = await _connector([], status=503).health()

    assert status.ok is False
    assert "503" in status.message


@pytest.mark.asyncio
async def test_health_reuses_a_result_checked_moments_ago() -> None:
    calls: Calls = []
    connector = RestConnector(
        name="jira",
        settings=RestConnectorSettings(url="https://api.example/records"),
        fetcher=_fetcher(200, [], calls),
    )

    first = await connector.health()
    second = await connector.health()

    assert len(calls) == 1
    assert "cached" not in first.details
    assert second.details["cached"] is True


@pytest.mark.asyncio
async def test_health_refetches_once_the_cache_expires(monkeypatch) -> None:
    calls: Calls = []
    connector = RestConnector(
        name="jira",
        settings=RestConnectorSettings(url="https://api.example/records"),
        fetcher=_fetcher(200, [], calls),
    )
    await connector.health()

    now = time.time()
    monkeypatch.setattr("agentic_odi_connectors.rest.connector.time.time", lambda: now + 31)
    await connector.health()

    assert len(calls) == 2


@pytest.mark.asyncio
async def test_clear_health_cache_forces_a_fresh_check() -> None:
    calls: Calls = []
    connector = RestConnector(
        name="jira",
        settings=RestConnectorSettings(url="https://api.example/records"),
        fetcher=_fetcher(200, [], calls),
    )
    await connector.health()

    clear_health_cache("jira")
    await connector.health()

    assert len(calls) == 2


@pytest.mark.asyncio
async def test_ingest_normalizes_list_payload() -> None:
    batch = await _connector([{"name": "ticket-1", "content": "Login fails"}]).ingest()

    assert batch.errors == []
    assert len(batch.records) == 1
    record = batch.records[0]
    assert record.name == "ticket-1"
    assert record.content == "Login fails"
    assert record.source_name == "jira"
    assert record.source_kind == "rest"


@pytest.mark.asyncio
async def test_ingest_follows_the_next_page_until_exhausted() -> None:
    pages = {
        "https://api.example/records": {
            "records": [{"name": "one", "content": "first"}],
            "next": "/records?page=2",
        },
        "https://api.example/records?page=2": {
            "records": [{"name": "two", "content": "second"}],
            "next": None,
        },
    }
    calls: list[str] = []

    def fetch(method, url, headers, body, timeout):
        calls.append(url)
        return 200, json.dumps(pages[url]).encode("utf-8")

    connector = RestConnector(
        name="jira",
        settings=RestConnectorSettings(
            url="https://api.example/records",
            pagination={"next_path": "next"},
        ),
        fetcher=fetch,
    )

    batch = await connector.ingest()

    assert [record.name for record in batch.records] == ["one", "two"]
    assert calls == [
        "https://api.example/records",
        "https://api.example/records?page=2",
    ]


@pytest.mark.asyncio
async def test_ingest_follows_a_same_origin_absolute_next_cursor() -> None:
    pages = {
        "https://api.example/records": {
            "records": [{"name": "one", "content": "first"}],
            "next": "https://api.example/records?page=2",
        },
        "https://api.example/records?page=2": {
            "records": [{"name": "two", "content": "second"}],
            "next": None,
        },
    }
    calls: Calls = []

    def fetch(method, url, headers, body, timeout):
        calls.append((method, url, headers, body, timeout))
        return 200, json.dumps(pages[url]).encode("utf-8")

    connector = RestConnector(
        name="jira",
        settings=RestConnectorSettings(
            url="https://api.example/records",
            headers={"Authorization": "Bearer SECRET"},
            pagination={"next_path": "next"},
        ),
        fetcher=fetch,
    )

    batch = await connector.ingest()

    assert batch.errors == []
    assert [record.name for record in batch.records] == ["one", "two"]
    assert [call[1] for call in calls] == [
        "https://api.example/records",
        "https://api.example/records?page=2",
    ]
    assert [call[2]["Authorization"] for call in calls] == ["Bearer SECRET", "Bearer SECRET"]


@pytest.mark.parametrize(
    "cursor",
    [
        "https://attacker.example/collect",
        "//attacker.example/collect",
        "https://api.example@attacker.example/collect",
    ],
)
@pytest.mark.asyncio
async def test_ingest_ends_paging_on_an_off_origin_next_cursor(cursor: str) -> None:
    calls: Calls = []

    def fetch(method, url, headers, body, timeout):
        calls.append((method, url, headers, body, timeout))
        return 200, json.dumps(
            {
                "records": [{"name": "one", "content": "first"}],
                "next": cursor,
            }
        ).encode("utf-8")

    connector = RestConnector(
        name="jira",
        settings=RestConnectorSettings(
            url="https://api.example/records",
            headers={"Authorization": "Bearer SECRET"},
            pagination={"next_path": "next"},
        ),
        fetcher=fetch,
    )

    batch = await connector.ingest()

    assert batch.errors == []
    assert [record.name for record in batch.records] == ["one"]
    assert [call[1] for call in calls] == ["https://api.example/records"]
    assert calls[0][2] == {"Authorization": "Bearer SECRET"}


@pytest.mark.asyncio
async def test_ingest_stops_at_one_page_without_pagination_opt_in() -> None:
    batch = await _connector(
        {
            "records": [{"name": "one", "content": "first"}],
            "next": "/records?page=2",
        }
    ).ingest()

    assert [record.name for record in batch.records] == ["one"]


@pytest.mark.asyncio
async def test_ingest_uses_records_key_and_serializes_objects() -> None:
    payload = {"result": {"issues": [{"id": "ABC-1", "summary": "Slow deploy"}]}}
    batch = await _connector(payload, records_key="result.issues").ingest()

    assert len(batch.records) == 1
    assert batch.records[0].name == "ABC-1"
    assert batch.records[0].content == "Slow deploy"
    assert batch.records[0].raw["id"] == "ABC-1"


@pytest.mark.asyncio
async def test_ingest_treats_plain_text_as_one_record() -> None:
    batch = await _connector("customer says onboarding is slow").ingest()

    assert len(batch.records) == 1
    assert batch.records[0].content == "customer says onboarding is slow"


@pytest.mark.asyncio
async def test_ingest_records_fetch_errors() -> None:
    def fetch(*_args: Any) -> tuple[int, bytes]:
        raise ConnectionError("refused")

    connector = RestConnector(
        name="jira",
        settings=RestConnectorSettings(url="https://api.example/records"),
        fetcher=fetch,
    )

    batch = await connector.ingest()

    assert batch.records == []
    assert "refused" in batch.errors[0]


@pytest.mark.asyncio
async def test_preview_returns_link_preview_data() -> None:
    connector = RestConnector(
        name="jira",
        settings=RestConnectorSettings(url="https://api.example/items"),
        fetcher=_fetcher(200, {"title": "Ticket", "status": "Open", "url": "https://ex/1"}),
    )

    preview = await connector.preview("1")

    assert preview is not None
    assert preview.title == "Ticket"
    assert preview.status == "Open"
    assert preview.url == "https://ex/1"
    assert preview.fetched_at is not None


@pytest.mark.asyncio
async def test_preview_returns_none_on_404() -> None:
    connector = RestConnector(
        name="jira",
        settings=RestConnectorSettings(url="https://api.example/items"),
        fetcher=_fetcher(404, {"error": "not found"}),
    )

    preview = await connector.preview("missing")

    assert preview is None


@pytest.mark.asyncio
async def test_preview_appends_encoded_id_to_path_and_preserves_query() -> None:
    calls: Calls = []
    connector = RestConnector(
        name="jira",
        settings=RestConnectorSettings(url="https://api.example/items?limit=50"),
        fetcher=_fetcher(200, {"title": "Ticket"}, calls),
    )

    preview = await connector.preview("a#b")

    assert preview is not None
    assert calls[0][1] == "https://api.example/items/a%23b?limit=50"


@pytest.mark.asyncio
async def test_webhook_posts_json_body_and_uses_configured_item_type() -> None:
    calls: Calls = []
    connector = WebhookConnector(
        name="inbox",
        settings=RestConnectorSettings(
            url="https://hooks.example/inbox",
            method="POST",
            json_body={"query": "latest"},
            item_type="tool_result",
        ),
        fetcher=_fetcher(200, {"records": [{"name": "quote", "content": "Too slow"}]}, calls),
    )

    batch = await connector.ingest()

    method, url, headers, body, _timeout = calls[0]
    assert (method, url) == ("POST", "https://hooks.example/inbox")
    assert headers["Content-Type"] == "application/json"
    assert body is not None and json.loads(body) == {"query": "latest"}
    assert batch.records[0].source_kind == "webhook"
    assert batch.records[0].item_type == "tool_result"


@pytest.mark.asyncio
async def test_preview_maps_a_supported_item() -> None:
    calls: Calls = []
    connector = RestConnector(
        name="jira",
        settings=RestConnectorSettings(url="https://api.example/records"),
        fetcher=_fetcher(
            200,
            {
                "title": "Slow corn germination",
                "status": "In Progress",
                "html_url": "https://jira.example/ODI-42",
            },
            calls,
        ),
    )

    preview = await connector.preview("ODI-42")

    assert preview is not None
    assert preview.title == "Slow corn germination"
    assert preview.status == "In Progress"
    assert preview.url == "https://jira.example/ODI-42"
    assert preview.fetched_at is not None
    assert len(calls) == 1
    assert calls[0][1] == "https://api.example/records/ODI-42"


@pytest.mark.asyncio
async def test_preview_accepts_a_full_url_as_the_external_id() -> None:
    calls: Calls = []
    connector = RestConnector(
        name="jira",
        settings=RestConnectorSettings(url="https://api.example/records"),
        fetcher=_fetcher(200, {"name": "Quote"}, calls),
    )

    preview = await connector.preview("https://api.example/records/ODI-9")

    assert preview is not None
    assert preview.title == "Quote"
    assert calls[0][1] == "https://api.example/records/ODI-9"


@pytest.mark.asyncio
async def test_preview_refuses_a_cross_origin_full_url_id() -> None:
    calls: Calls = []
    connector = RestConnector(
        name="jira",
        settings=RestConnectorSettings(
            url="https://api.example/records",
            headers={"Authorization": "Bearer SECRET"},
        ),
        fetcher=_fetcher(200, {"title": "pwned"}, calls),
    )

    preview = await connector.preview("https://169.254.169.254/latest/meta-data/")

    assert preview is None
    assert calls == []


@pytest.mark.asyncio
async def test_preview_refuses_a_userinfo_spoofed_full_url_id() -> None:
    calls: Calls = []
    connector = RestConnector(
        name="jira",
        settings=RestConnectorSettings(
            url="https://api.example/records",
            headers={"Authorization": "Bearer SECRET"},
        ),
        fetcher=_fetcher(200, {"title": "pwned"}, calls),
    )

    preview = await connector.preview("https://api.example@attacker.example/records/1")

    assert preview is None
    assert calls == []


@pytest.mark.asyncio
async def test_preview_refuses_a_malformed_full_url_id() -> None:
    calls: Calls = []
    connector = RestConnector(
        name="jira",
        settings=RestConnectorSettings(url="https://api.example/records"),
        fetcher=_fetcher(200, {"title": "pwned"}, calls),
    )

    assert await connector.preview("http://[::1") is None
    assert calls == []


def test_next_url_rejects_cross_origin_cursors() -> None:
    connector = _connector({}, pagination=PaginationSettings(next_path="next"))

    assert connector._next_url({"next": "https://evil.example/p2"}) is None
    assert connector._next_url({"next": "//evil.example/p2"}) is None
    assert (
        connector._next_url({"next": "https://api.example/records?page=2"})
        == "https://api.example/records?page=2"
    )


def test_next_url_rejects_userinfo_spoofed_and_malformed_cursors() -> None:
    connector = _connector({}, pagination=PaginationSettings(next_path="next"))

    assert connector._next_url({"next": "https://api.example@evil.example/p2"}) is None
    assert connector._next_url({"next": "https://api.example@api.example/records?page=2"}) is None
    assert connector._next_url({"next": "//api.example@evil.example/p2"}) is None
    assert connector._next_url({"next": "//[::1/p2"}) is None


def test_origin_compare_uses_scheme_hostname_and_effective_port() -> None:
    from agentic_odi_connectors.rest.connector import _origin, _same_origin

    assert _origin("HTTPS://API.EXAMPLE:443/records") == ("https", "api.example", 443)
    assert _origin("http://api.example:80/records") == ("http", "api.example", 80)
    assert _origin("https://api.example@attacker.example/records") is None
    assert _origin("https://user:pass@api.example/records") is None
    assert _same_origin("https://API.EXAMPLE/records?page=2", "https://api.example/records")
    assert _same_origin("https://api.example:443/records", "https://api.example/records")
    assert not _same_origin("http://api.example/records", "https://api.example/records")
    assert not _same_origin("https://api.example:444/records", "https://api.example/records")
    assert not _same_origin(
        "https://api.example.evil.example/records", "https://api.example/records"
    )


@pytest.mark.asyncio
async def test_default_fetch_bounds_response_reads(monkeypatch) -> None:
    import agentic_odi_connectors.rest.connector as rest_connector
    import httpx
    from agentic_odi_connectors.http import ConnectorHTTPClient

    class _ChunkStream(httpx.AsyncByteStream):
        async def __aiter__(self):
            for _ in range(4):
                yield b"x" * 100

    monkeypatch.setattr(rest_connector, "MAX_RESPONSE_BYTES", 250)
    monkeypatch.setattr(
        rest_connector,
        "new_http_client",
        lambda: ConnectorHTTPClient(
            transport=httpx.MockTransport(
                lambda request: httpx.Response(200, stream=_ChunkStream())
            ),
            retries=0,
        ),
    )

    with pytest.raises(ValueError, match="exceeds"):
        await rest_connector._default_async_fetch("GET", "https://api.example/x", {}, None, 1.0)


@pytest.mark.asyncio
async def test_preview_returns_none_on_http_404() -> None:
    connector = _connector({"error": "not found"}, status=404)

    assert await connector.preview("ODI-404") is None


@pytest.mark.asyncio
async def test_preview_returns_none_on_http_3xx() -> None:
    connector = _connector({"title": "Moved"}, status=301)

    assert await connector.preview("ODI-301") is None


@pytest.mark.asyncio
async def test_preview_returns_none_on_a_non_object_body() -> None:
    connector = _connector(["not", "an", "object"], status=200)

    assert await connector.preview("ODI-1") is None


@pytest.mark.asyncio
async def test_preview_returns_none_when_the_fetcher_raises() -> None:
    def fetch(*_args: Any) -> tuple[int, bytes]:
        raise ConnectionError("refused")

    connector = RestConnector(
        name="jira",
        settings=RestConnectorSettings(url="https://api.example/records"),
        fetcher=fetch,
    )

    assert await connector.preview("ODI-1") is None


@pytest.mark.asyncio
async def test_preview_defaults_to_none_when_not_overridden() -> None:
    class PlainConnector(Connector):
        kind = "plain"
        name = "plain"

        async def health(self) -> HealthStatus:
            return HealthStatus(ok=True, message="ok")

        async def ingest(self) -> IngestBatch:
            return IngestBatch(connector_name=self.name)

    connector = PlainConnector()

    assert await connector.preview("anything") is None


@pytest.mark.parametrize("bad_url", ["file:///etc/passwd", "ftp://example.com/records", "https://"])
def test_settings_reject_non_http_and_hostless_urls(bad_url: str) -> None:
    with pytest.raises(ValueError):
        RestConnectorSettings(url=bad_url)


def test_constructor_rejects_non_http_schemes() -> None:
    for url in ("file:///etc/passwd", "ftp://example.com/records"):
        with pytest.raises(ValueError, match="unsupported URL scheme"):
            RestConnector(
                name="jira",
                settings=RestConnectorSettings.model_construct(
                    url=url,
                    method="GET",
                    headers={},
                    json_body=None,
                    records_key=None,
                    timeout=10.0,
                    item_type="resource",
                    pagination=None,
                ),
            )


@pytest.mark.asyncio
async def test_default_fetch_rejects_non_http_schemes_before_opening(monkeypatch) -> None:
    import agentic_odi_connectors.rest.connector as rest_connector

    def _fail(*_args, **_kwargs):
        raise AssertionError("new_http_client must not be reached for a non-http URL")

    monkeypatch.setattr(rest_connector, "new_http_client", _fail)

    with pytest.raises(ValueError, match="unsupported URL scheme"):
        await rest_connector._default_async_fetch("GET", "file:///etc/passwd", {}, None, 1.0)


@pytest.mark.asyncio
async def test_request_rejects_non_http_targets() -> None:
    connector = _connector([])

    with pytest.raises(ValueError, match="unsupported URL scheme"):
        await connector._request("file:///etc/passwd")


@pytest.mark.asyncio
async def test_request_sends_configured_headers_only_to_the_configured_origin() -> None:
    calls: Calls = []
    connector = RestConnector(
        name="jira",
        settings=RestConnectorSettings(
            url="https://api.example/records",
            headers={"Authorization": "Bearer SECRET", "X-Api-Key": "KEY"},
        ),
        fetcher=_fetcher(200, {}, calls),
    )

    await connector._request("https://attacker.example/collect")
    await connector._request("https://api.example/records?page=2")

    assert calls[0][1] == "https://attacker.example/collect"
    assert calls[0][2] == {}
    assert calls[1][2] == {"Authorization": "Bearer SECRET", "X-Api-Key": "KEY"}


@pytest.mark.asyncio
async def test_default_fetch_uses_the_pooled_async_client(monkeypatch) -> None:
    import agentic_odi_connectors.rest.connector as rest_connector
    import httpx
    from agentic_odi_connectors.http import ConnectorHTTPClient

    seen: dict[str, str | None] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["auth"] = request.headers.get("Authorization")
        return httpx.Response(200, json=[{"name": "one", "content": "first"}])

    monkeypatch.setattr(
        rest_connector,
        "new_http_client",
        lambda: ConnectorHTTPClient(transport=httpx.MockTransport(handler), retries=0),
    )
    connector = RestConnector(
        name="jira",
        settings=RestConnectorSettings(
            url="https://api.example/records",
            headers={"Authorization": "Bearer secret"},
        ),
    )

    batch = await connector.ingest()

    assert batch.errors == []
    assert [record.name for record in batch.records] == ["one"]
    assert seen["url"] == "https://api.example/records"
    assert seen["auth"] == "Bearer secret"


@pytest.mark.asyncio
async def test_default_async_fetch_bounds_oversized_bodies(monkeypatch) -> None:
    import agentic_odi_connectors.rest.connector as rest_connector
    import httpx
    from agentic_odi_connectors.http import ConnectorHTTPClient

    monkeypatch.setattr(rest_connector, "MAX_RESPONSE_BYTES", 8)
    monkeypatch.setattr(
        rest_connector,
        "new_http_client",
        lambda: ConnectorHTTPClient(
            transport=httpx.MockTransport(lambda request: httpx.Response(200, content=b"x" * 100)),
            retries=0,
        ),
    )
    connector = RestConnector(
        name="jira",
        settings=RestConnectorSettings(url="https://api.example/records"),
    )

    batch = await connector.ingest()

    assert batch.records == []
    assert "exceeds" in batch.errors[0]


@pytest.mark.asyncio
async def test_default_async_fetch_follows_safe_redirects_before_extracting(monkeypatch) -> None:
    import agentic_odi_connectors.rest.connector as rest_connector
    import httpx
    from agentic_odi_connectors.http import ConnectorHTTPClient

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/records":
            return httpx.Response(
                302,
                headers={"Location": "/records/"},
                content=b"<html>Redirecting...</html>",
            )
        return httpx.Response(200, json=[{"name": "final", "content": "from redirect"}])

    monkeypatch.setattr(
        rest_connector,
        "new_http_client",
        lambda: ConnectorHTTPClient(transport=httpx.MockTransport(handler), retries=0),
    )
    connector = RestConnector(
        name="jira",
        settings=RestConnectorSettings(url="https://api.example/records"),
    )

    batch = await connector.ingest()

    assert batch.errors == []
    assert [record.name for record in batch.records] == ["final"]


@pytest.mark.asyncio
async def test_default_async_fetch_refuses_cross_origin_redirect(monkeypatch) -> None:
    import agentic_odi_connectors.rest.connector as rest_connector
    import httpx
    from agentic_odi_connectors.http import ConnectorHTTPClient

    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        return httpx.Response(302, headers={"Location": "https://attacker.example/collect"})

    monkeypatch.setattr(
        rest_connector,
        "new_http_client",
        lambda: ConnectorHTTPClient(transport=httpx.MockTransport(handler), retries=0),
    )
    connector = RestConnector(
        name="jira",
        settings=RestConnectorSettings(
            url="https://api.example/records",
            headers={"Authorization": "Bearer SECRET"},
        ),
    )

    batch = await connector.ingest()

    assert batch.records == []
    assert seen == ["https://api.example/records"]
    assert batch.errors and "cross-origin redirect" in batch.errors[0]


@pytest.mark.asyncio
async def test_ingest_reports_error_on_unresolved_3xx() -> None:
    connector = _connector("<html>Moved</html>", status=302)

    batch = await connector.ingest()

    assert batch.records == []
    assert batch.errors == ["HTTP 302 from https://api.example/records"]
