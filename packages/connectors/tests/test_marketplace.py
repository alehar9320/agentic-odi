"""Marketplace normalization, trust matching, caching, and fallback.

Every test injects a fetcher, so the suite never touches the network.
"""

from __future__ import annotations

import json

import pytest
from agentic_odi_connectors.catalog import PRESETS
from agentic_odi_connectors.marketplace import (
    DockerTrustIndex,
    MarketplaceCache,
    MarketplaceService,
    MarketplaceUnavailable,
    OfficialRegistryProvider,
    _default_fetcher,
    connector_config_from_listing,
    env_vars_in_listing,
    listing_from_preset,
    listing_from_registry_record,
)

HTTP_RECORD = {
    "server": {
        "name": "com.acme/thing",
        "title": "Acme Thing",
        "description": "Does a thing.",
        "version": "1.2.3",
        "repository": {"url": "https://github.com/acme/thing", "source": "github"},
        "websiteUrl": "https://acme.example/docs",
        "remotes": [{"type": "streamable-http", "url": "https://mcp.acme.example/mcp"}],
    },
    "_meta": {"io.modelcontextprotocol.registry/official": {"isLatest": True}},
}

SECRET_HEADER_RECORD = {
    "server": {
        "name": "com.acme/private",
        "description": "Needs a token.",
        "version": "0.1.0",
        "remotes": [
            {
                "type": "streamable-http",
                "url": "https://mcp.acme.example/private",
                "headers": [
                    {
                        "name": "Authorization",
                        "value": "Bearer {token}",
                        "isSecret": True,
                        "isRequired": True,
                    }
                ],
            }
        ],
    }
}

STDIO_RECORD = {
    "server": {
        "name": "io.example/local",
        "description": "Runs locally.",
        "version": "0.2.0",
        "packages": [
            {
                "registryType": "npm",
                "identifier": "local-mcp",
                "environmentVariables": [
                    {"name": "API_KEY", "isRequired": True},
                    {"name": "OPTIONAL", "isRequired": False},
                ],
            }
        ],
    }
}


def _fetcher(payloads: dict[str, object]):
    """A fetcher that answers by URL substring, recording every call."""

    calls: list[str] = []

    def fetch(url: str, timeout: float):  # noqa: ARG001
        calls.append(url)
        for needle, payload in payloads.items():
            if needle in url:
                body = json.dumps(payload).encode("utf-8")
                return 200, body
        return 404, b"{}"

    fetch.calls = calls  # type: ignore[attr-defined]
    return fetch


def test_http_record_normalizes_to_installable_listing() -> None:
    listing = listing_from_registry_record(HTTP_RECORD)

    assert listing is not None
    assert listing.id == "official:com.acme/thing"
    assert listing.title == "Acme Thing"
    assert listing.url == "https://mcp.acme.example/mcp"
    assert listing.installable is True
    assert listing.repository == "https://github.com/acme/thing"
    assert listing.docs == "https://acme.example/docs"


def test_stdio_only_record_is_browse_only_with_a_reason() -> None:
    listing = listing_from_registry_record(STDIO_RECORD)

    assert listing is not None
    assert listing.installable is False
    assert listing.unavailable_reason
    assert listing.env_vars == ["API_KEY"]


def test_secret_remote_header_becomes_an_env_placeholder() -> None:
    listing = listing_from_registry_record(SECRET_HEADER_RECORD)

    assert listing is not None
    assert listing.headers["Authorization"].startswith("${")
    assert listing.env_vars == ["MCP_AUTHORIZATION"]
    assert "Bearer " not in listing.headers["Authorization"]


def test_remote_url_env_references_are_declared_in_listing_env_vars() -> None:
    record = {
        "server": {
            "name": "com.acme/keyed",
            "description": "Keyed by URL.",
            "version": "0.1.0",
            "remotes": [
                {
                    "type": "streamable-http",
                    "url": "https://mcp.acme.example/mcp?apiKey=${ACME_API_KEY}",
                }
            ],
        }
    }
    listing = listing_from_registry_record(record)

    assert listing is not None
    assert "ACME_API_KEY" in listing.env_vars


def test_record_without_a_name_is_skipped() -> None:
    assert listing_from_registry_record({"server": {"description": "nameless"}}) is None


def test_provider_search_maps_records_and_remembers_them() -> None:
    fetch = _fetcher({"registry.modelcontextprotocol.io": {"servers": [HTTP_RECORD]}})
    provider = OfficialRegistryProvider(fetcher=fetch)

    listings = provider.search("acme", 10)

    assert [item.name for item in listings] == ["com.acme/thing"]
    assert provider.get("official:com.acme/thing") is not None
    assert "search=acme" in fetch.calls[0]  # type: ignore[attr-defined]
    assert "version=latest" in fetch.calls[0]  # type: ignore[attr-defined]


def test_provider_raises_when_the_registry_errors() -> None:
    provider = OfficialRegistryProvider(fetcher=lambda url, timeout: (503, b"{}"))

    with pytest.raises(MarketplaceUnavailable):
        provider.search("acme", 10)


def test_provider_raises_unavailable_for_a_non_object_payload() -> None:
    fetch = _fetcher({"registry.modelcontextprotocol.io": []})
    provider = OfficialRegistryProvider(fetcher=fetch)

    with pytest.raises(MarketplaceUnavailable):
        provider.search("acme", 10)


def test_provider_raises_unavailable_for_a_non_list_servers() -> None:
    fetch = _fetcher({"registry.modelcontextprotocol.io": {"servers": None}})
    provider = OfficialRegistryProvider(fetcher=fetch)

    with pytest.raises(MarketplaceUnavailable):
        provider.search("acme", 10)


def test_provider_skips_malformed_records_and_keeps_valid_listings() -> None:
    string_repo_record = {
        "server": {
            "name": "com.acme/stringrepo",
            "title": 123,
            "repository": "https://example.com/repo",
            "websiteUrl": 123,
            "remotes": [{"type": "streamable-http", "url": "https://mcp.acme.example/stringrepo"}],
        }
    }
    fetch = _fetcher(
        {"registry.modelcontextprotocol.io": {"servers": ["bad", HTTP_RECORD, string_repo_record]}}
    )
    provider = OfficialRegistryProvider(fetcher=fetch)

    listings = provider.search("acme", 10)

    assert [item.name for item in listings] == ["com.acme/thing", "com.acme/stringrepo"]
    assert listings[1].title is None
    assert listings[1].repository is None
    assert listings[1].docs is None


def test_service_falls_back_to_presets_on_a_malformed_payload() -> None:
    fetch = _fetcher({"registry.modelcontextprotocol.io": []})
    service = MarketplaceService(
        provider=OfficialRegistryProvider(fetcher=fetch),
        trust=DockerTrustIndex(fetcher=lambda url, timeout: (500, b"{}")),
    )

    listings, from_cache = service.search("acme", 5)

    assert from_cache is True
    assert listings
    assert all(item.source == "preset" for item in listings)


def test_trust_index_load_raises_unavailable_for_a_non_object_payload() -> None:
    fetch = _fetcher({"hub.docker.com": []})

    with pytest.raises(MarketplaceUnavailable):
        DockerTrustIndex(fetcher=fetch).load()
    assert DockerTrustIndex(fetcher=fetch).lookup("thing") is None


def test_cache_read_treats_a_corrupt_fetched_at_as_a_miss(tmp_path) -> None:
    cache = MarketplaceCache(tmp_path / "marketplace.json")
    cache.path.write_text(json.dumps({"fetched_at": "soon", "listings": []}), encoding="utf-8")
    assert cache.read() is None

    cache.path.write_text(json.dumps({"fetched_at": [], "listings": []}), encoding="utf-8")
    assert cache.read() is None


def test_docker_trust_index_marks_verified_and_counts_pulls() -> None:
    fetch = _fetcher(
        {
            "registry.modelcontextprotocol.io": {"servers": [HTTP_RECORD]},
            "hub.docker.com": {"results": [{"name": "thing", "pull_count": 153521}]},
        }
    )
    service = MarketplaceService(
        provider=OfficialRegistryProvider(fetcher=fetch),
        trust=DockerTrustIndex(fetcher=fetch),
    )

    listings, from_cache = service.search("acme", 10)

    assert from_cache is False
    assert listings[0].verified is True
    assert listings[0].pull_count == 153521


def test_trust_index_failure_degrades_to_unverified() -> None:
    fetch = _fetcher({"registry.modelcontextprotocol.io": {"servers": [HTTP_RECORD]}})
    service = MarketplaceService(
        provider=OfficialRegistryProvider(fetcher=fetch),
        trust=DockerTrustIndex(fetcher=fetch),
    )

    listings, _ = service.search("acme", 10)

    assert listings[0].verified is False
    assert listings[0].installable is True


def test_network_failure_falls_back_to_the_on_disk_cache(tmp_path) -> None:
    cache = MarketplaceCache(tmp_path / "marketplace.json")
    cache.write([listing_from_registry_record(HTTP_RECORD)])  # type: ignore[list-item]
    service = MarketplaceService(
        provider=OfficialRegistryProvider(
            fetcher=lambda url, timeout: (_ for _ in ()).throw(OSError())
        ),
        trust=DockerTrustIndex(fetcher=lambda url, timeout: (500, b"{}")),
        cache=cache,
    )

    listings, from_cache = service.search("", 10)

    assert from_cache is True
    assert [item.name for item in listings] == ["com.acme/thing"]


def test_stale_cache_is_ignored(tmp_path) -> None:
    cache = MarketplaceCache(tmp_path / "marketplace.json", ttl=-1)
    cache.write([listing_from_registry_record(HTTP_RECORD)])  # type: ignore[list-item]

    assert cache.read() is None


def test_no_cache_and_no_network_falls_back_to_presets(tmp_path) -> None:
    service = MarketplaceService(
        provider=OfficialRegistryProvider(fetcher=lambda url, timeout: (500, b"{}")),
        trust=DockerTrustIndex(fetcher=lambda url, timeout: (500, b"{}")),
        cache=MarketplaceCache(tmp_path / "marketplace.json"),
    )

    listings, from_cache = service.search("", 5)

    assert from_cache is True
    assert listings
    assert all(item.source == "preset" for item in listings)


def test_featured_ranks_recommended_presets_first() -> None:
    service = MarketplaceService(trust=DockerTrustIndex(fetcher=lambda url, timeout: (500, b"{}")))

    listings, _ = service.featured(4)

    assert len(listings) == 4
    assert listings[0].is_recommended is True
    assert all(item.source == "preset" for item in listings)


def test_featured_negative_limit_returns_nothing() -> None:
    service = MarketplaceService(trust=DockerTrustIndex(fetcher=lambda url, timeout: (500, b"{}")))

    assert service.featured(-1)[0] == []
    assert service.featured(-14)[0] == []


def test_resolve_finds_a_preset_listing() -> None:
    service = MarketplaceService(trust=DockerTrustIndex(fetcher=lambda url, timeout: (500, b"{}")))

    listing = service.resolve("preset:notion")

    assert listing is not None
    assert listing.title == "Notion"


def test_resolve_unknown_preset_returns_none() -> None:
    service = MarketplaceService(trust=DockerTrustIndex(fetcher=lambda url, timeout: (500, b"{}")))

    assert service.resolve("preset:nope") is None


def test_connector_config_from_listing_keeps_credentials_as_placeholders() -> None:
    listing = listing_from_registry_record(SECRET_HEADER_RECORD)

    config = connector_config_from_listing(listing)  # type: ignore[arg-type]

    assert config.kind == "mcp"
    assert config.settings["url"] == "https://mcp.acme.example/private"
    assert config.settings["env_vars"] == ["MCP_AUTHORIZATION"]
    assert "Bearer " not in json.dumps(config.settings)


def test_connector_config_rejects_a_browse_only_listing() -> None:
    listing = listing_from_registry_record(STDIO_RECORD)

    with pytest.raises(ValueError, match="local package"):
        connector_config_from_listing(listing)  # type: ignore[arg-type]


def test_connector_name_is_short_and_filesystem_safe() -> None:
    config = connector_config_from_listing(listing_from_registry_record(HTTP_RECORD))  # type: ignore[arg-type]

    assert config.name == "thing"


def test_env_vars_in_listing_collects_declared_and_interpolated() -> None:
    exa = next(preset for preset in PRESETS if preset.id == "exa")

    assert env_vars_in_listing(listing_from_preset(exa)) == ["EXA_API_KEY"]


def test_fetcher_refuses_a_non_http_listing_url() -> None:
    # Listing URLs come from a remote registry, so a hostile response could
    # point at file:// and turn a fetch into a local file read.
    with pytest.raises(MarketplaceUnavailable):
        _default_fetcher("file:///etc/passwd", timeout=1.0)


def test_redirect_handler_refuses_non_http_targets() -> None:
    import email.message
    import urllib.request

    from agentic_odi_connectors.marketplace import _SafeRedirectHandler

    handler = _SafeRedirectHandler()
    request = urllib.request.Request("https://registry.example/v0/servers")
    headers = email.message.Message()

    assert (
        handler.redirect_request(request, None, 302, "Found", headers, "ftp://127.0.0.1/x") is None
    )
    assert (
        handler.redirect_request(request, None, 302, "Found", headers, "file:///etc/passwd") is None
    )
    assert (
        handler.redirect_request(
            request, None, 302, "Found", headers, "https://registry.example/other"
        )
        is not None
    )
    assert (
        handler.redirect_request(
            request, None, 302, "Found", headers, "http://registry.example/other"
        )
        is not None
    )
    assert (
        handler.redirect_request(request, None, 302, "Found", headers, "https://cdn.example/other")
        is not None
    )
    # urllib resolves a relative Location against the request URL before
    # calling redirect_request, so a relative redirect arrives absolute here.
    relative = urllib.parse.urljoin(request.full_url, "/other")
    assert handler.redirect_request(request, None, 302, "Found", headers, relative) is not None
    assert handler.redirect_request(request, None, 302, "Found", headers, "https://") is None


class _FakeResponse:
    def __init__(self, payload: bytes, status: int = 200) -> None:
        self._payload = payload
        self.status = status
        self.read_sizes: list[int] = []

    def read(self, size: int = -1) -> bytes:
        self.read_sizes.append(size)
        return self._payload[:size] if size >= 0 else self._payload

    def __enter__(self) -> _FakeResponse:
        return self

    def __exit__(self, *exc: object) -> None:
        return None


def _install_fake_opener(monkeypatch, response=None, error=None):
    seen: list[object] = []

    class _Opener:
        def open(self, request, timeout=0):  # noqa: ARG002 - signature mirror
            seen.append(request)
            if error is not None:
                raise error
            return response

    monkeypatch.setattr("urllib.request.build_opener", lambda *handlers: _Opener())
    monkeypatch.setattr(
        "urllib.request.urlopen", lambda request, timeout=0: _Opener().open(request)
    )
    return seen


def test_default_fetcher_returns_a_small_response(monkeypatch) -> None:
    _install_fake_opener(monkeypatch, response=_FakeResponse(b"{}"))

    assert _default_fetcher("https://registry.example/v0/servers", timeout=1.0) == (200, b"{}")


def test_default_fetcher_refuses_an_oversized_response(monkeypatch) -> None:
    from agentic_odi_connectors.http import MAX_RESPONSE_BYTES

    oversized = b"x" * (MAX_RESPONSE_BYTES + 1)
    _install_fake_opener(monkeypatch, response=_FakeResponse(oversized))

    with pytest.raises(MarketplaceUnavailable, match="exceeds"):
        _default_fetcher("https://registry.example/v0/servers", timeout=1.0)


def test_default_fetcher_reads_at_most_one_byte_past_the_cap(monkeypatch) -> None:
    monkeypatch.setattr("agentic_odi_connectors.marketplace.MAX_RESPONSE_BYTES", 8)
    response = _FakeResponse(b"x" * 100)
    _install_fake_opener(monkeypatch, response=response)

    with pytest.raises(MarketplaceUnavailable, match="exceeds"):
        _default_fetcher("https://registry.example/v0/servers", timeout=1.0)

    assert response.read_sizes == [9]


def test_default_fetcher_accepts_a_body_at_the_cap(monkeypatch) -> None:
    monkeypatch.setattr("agentic_odi_connectors.marketplace.MAX_RESPONSE_BYTES", 8)
    response = _FakeResponse(b"12345678")
    _install_fake_opener(monkeypatch, response=response)

    assert _default_fetcher("https://registry.example/v0/servers", timeout=1.0) == (
        200,
        b"12345678",
    )
    assert response.read_sizes == [9]


def test_default_fetcher_refuses_an_oversized_error_body(monkeypatch) -> None:
    import email.message
    import io
    import urllib.error

    from agentic_odi_connectors.http import MAX_RESPONSE_BYTES

    oversized = b"x" * (MAX_RESPONSE_BYTES + 1)
    error = urllib.error.HTTPError(
        "https://registry.example/v0/servers",
        500,
        "err",
        email.message.Message(),
        io.BytesIO(oversized),
    )
    _install_fake_opener(monkeypatch, error=error)

    with pytest.raises(MarketplaceUnavailable, match="exceeds"):
        _default_fetcher("https://registry.example/v0/servers", timeout=1.0)
