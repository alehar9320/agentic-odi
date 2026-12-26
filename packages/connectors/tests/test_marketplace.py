"""Marketplace normalization, trust matching, caching, and fallback.

Every test injects a fetcher, so the suite never touches the network.
"""

from __future__ import annotations

import json

import pytest
from agentic_odi_connectors.catalog import PRESETS
from agentic_odi_connectors.marketplace import (
    DOCKER_HUB_NAMESPACE_URL,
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


def _named_http_record(name: str) -> dict[str, object]:
    return {
        "server": {
            "name": name,
            "title": "Acme Thing",
            "description": "Does a thing.",
            "version": "1.2.3",
            "repository": {"url": "https://github.com/acme/thing", "source": "github"},
            "websiteUrl": "https://acme.example/docs",
            "remotes": [{"type": "streamable-http", "url": "https://mcp.acme.example/mcp"}],
        }
    }


def _fetcher(payloads: dict[str, object]):
    """A fetcher that answers by URL substring, recording every call."""

    calls: list[str] = []

    async def fetch(url: str, timeout: float):  # noqa: ARG001
        calls.append(url)
        for needle, payload in payloads.items():
            if needle in url:
                body = json.dumps(payload).encode("utf-8")
                return 200, body
        return 404, b"{}"

    fetch.calls = calls  # type: ignore[attr-defined]
    return fetch


async def _unavailable_fetch(url: str, timeout: float) -> tuple[int, bytes]:  # noqa: ARG001
    return 500, b"{}"


async def _offline_fetch(url: str, timeout: float) -> tuple[int, bytes]:  # noqa: ARG001
    raise OSError("network down")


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


@pytest.mark.asyncio
async def test_provider_search_maps_records_and_remembers_them() -> None:
    fetch = _fetcher({"registry.modelcontextprotocol.io": {"servers": [HTTP_RECORD]}})
    provider = OfficialRegistryProvider(fetcher=fetch)

    listings = await provider.search("acme", 10)

    assert [item.name for item in listings] == ["com.acme/thing"]
    assert await provider.get("official:com.acme/thing") is not None
    assert "search=acme" in fetch.calls[0]  # type: ignore[attr-defined]
    assert "version=latest" in fetch.calls[0]  # type: ignore[attr-defined]


@pytest.mark.asyncio
async def test_provider_raises_when_the_registry_errors() -> None:
    provider = OfficialRegistryProvider(fetcher=_unavailable_fetch)

    with pytest.raises(MarketplaceUnavailable):
        await provider.search("acme", 10)


@pytest.mark.asyncio
async def test_provider_raises_unavailable_for_a_non_object_payload() -> None:
    fetch = _fetcher({"registry.modelcontextprotocol.io": []})
    provider = OfficialRegistryProvider(fetcher=fetch)

    with pytest.raises(MarketplaceUnavailable):
        await provider.search("acme", 10)


@pytest.mark.asyncio
async def test_provider_raises_unavailable_for_a_non_list_servers() -> None:
    fetch = _fetcher({"registry.modelcontextprotocol.io": {"servers": None}})
    provider = OfficialRegistryProvider(fetcher=fetch)

    with pytest.raises(MarketplaceUnavailable):
        await provider.search("acme", 10)


@pytest.mark.asyncio
async def test_provider_skips_malformed_records_and_keeps_valid_listings() -> None:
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

    listings = await provider.search("acme", 10)

    assert [item.name for item in listings] == ["com.acme/thing", "com.acme/stringrepo"]
    assert listings[1].title is None
    assert listings[1].repository is None
    assert listings[1].docs is None


@pytest.mark.asyncio
async def test_service_falls_back_to_presets_on_a_malformed_payload() -> None:
    fetch = _fetcher({"registry.modelcontextprotocol.io": []})
    service = MarketplaceService(
        provider=OfficialRegistryProvider(fetcher=fetch),
        trust=DockerTrustIndex(fetcher=_unavailable_fetch),
    )

    listings, from_cache = await service.search("acme", 5)

    assert from_cache is True
    assert listings
    assert all(item.source == "preset" for item in listings)


@pytest.mark.asyncio
async def test_trust_index_load_raises_unavailable_for_a_non_object_payload() -> None:
    fetch = _fetcher({"hub.docker.com": []})

    with pytest.raises(MarketplaceUnavailable):
        await DockerTrustIndex(fetcher=fetch).load()
    assert await DockerTrustIndex(fetcher=fetch).lookup("thing") is None


def test_cache_read_treats_a_corrupt_fetched_at_as_a_miss(tmp_path) -> None:
    cache = MarketplaceCache(tmp_path / "marketplace.json")
    cache.path.write_text(json.dumps({"fetched_at": "soon", "listings": []}), encoding="utf-8")
    assert cache.read() is None

    cache.path.write_text(json.dumps({"fetched_at": [], "listings": []}), encoding="utf-8")
    assert cache.read() is None


@pytest.mark.asyncio
async def test_a_slug_collision_does_not_mark_verified_or_transfer_pulls() -> None:
    # com.acme/thing merely shares the slug "thing" with a Docker catalog
    # entry: that collision must not forge the reviewed badge or the pulls.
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

    listings, from_cache = await service.search("acme", 10)

    assert from_cache is False
    assert listings[0].verified is False
    assert listings[0].pull_count == 0


@pytest.mark.asyncio
async def test_a_docker_published_listing_matching_the_catalog_is_verified() -> None:
    fetch = _fetcher(
        {
            "registry.modelcontextprotocol.io": {
                "servers": [
                    _named_http_record("com.docker/thing"),
                    _named_http_record("io.github.docker/thing"),
                ]
            },
            "hub.docker.com": {"results": [{"name": "thing", "pull_count": 153521}]},
        }
    )
    service = MarketplaceService(
        provider=OfficialRegistryProvider(fetcher=fetch),
        trust=DockerTrustIndex(fetcher=fetch),
    )

    listings, _ = await service.search("thing", 10)

    by_name = {listing.name: listing for listing in listings}
    assert by_name["com.docker/thing"].verified is True
    assert by_name["com.docker/thing"].pull_count == 153521
    assert by_name["io.github.docker/thing"].verified is True
    assert by_name["io.github.docker/thing"].pull_count == 153521


@pytest.mark.asyncio
async def test_a_docker_identity_normalizes_case_and_rejects_malformed_names() -> None:
    names = [
        "COM.DOCKER/Thing",
        "io.github.docker/thing/",
        "io.github.docker/evil/thing",
        "io.github.attacker/thing",
        "thing",
    ]
    fetch = _fetcher(
        {
            "registry.modelcontextprotocol.io": {"servers": [_named_http_record(n) for n in names]},
            "hub.docker.com": {"results": [{"name": "thing", "pull_count": 42}]},
        }
    )
    service = MarketplaceService(
        provider=OfficialRegistryProvider(fetcher=fetch),
        trust=DockerTrustIndex(fetcher=fetch),
    )

    listings, _ = await service.search("thing", 10)

    by_name = {listing.name: listing for listing in listings}
    assert by_name["COM.DOCKER/Thing"].verified is True
    assert by_name["COM.DOCKER/Thing"].pull_count == 42
    for name in names[1:]:
        assert by_name[name].verified is False
        assert by_name[name].pull_count == 0


@pytest.mark.asyncio
async def test_a_curated_upstream_listing_maps_to_its_docker_catalog_slug() -> None:
    fetch = _fetcher(
        {
            "registry.modelcontextprotocol.io": {
                "servers": [
                    _named_http_record("io.github.modelcontextprotocol/server-fetch"),
                    _named_http_record("io.github.attacker/server-fetch"),
                    _named_http_record("io.github.modelcontextprotocol/server-fetch/"),
                ]
            },
            "hub.docker.com": {"results": [{"name": "fetch", "pull_count": 2043245}]},
        }
    )
    service = MarketplaceService(
        provider=OfficialRegistryProvider(fetcher=fetch),
        trust=DockerTrustIndex(fetcher=fetch),
    )

    listings, _ = await service.search("fetch", 10)

    by_name = {listing.name: listing for listing in listings}
    curated = by_name["io.github.modelcontextprotocol/server-fetch"]
    assert curated.verified is True
    assert curated.pull_count == 2043245
    for name in (
        "io.github.attacker/server-fetch",
        "io.github.modelcontextprotocol/server-fetch/",
    ):
        assert by_name[name].verified is False
        assert by_name[name].pull_count == 0


@pytest.mark.asyncio
async def test_trust_index_failure_degrades_to_unverified() -> None:
    fetch = _fetcher(
        {"registry.modelcontextprotocol.io": {"servers": [_named_http_record("com.docker/thing")]}}
    )
    service = MarketplaceService(
        provider=OfficialRegistryProvider(fetcher=fetch),
        trust=DockerTrustIndex(fetcher=fetch),
    )

    listings, _ = await service.search("thing", 10)

    assert listings[0].verified is False
    assert listings[0].installable is True
    assert any(url.startswith(DOCKER_HUB_NAMESPACE_URL) for url in fetch.calls)  # type: ignore[attr-defined]


@pytest.mark.asyncio
async def test_network_failure_falls_back_to_the_on_disk_cache(tmp_path) -> None:
    cache = MarketplaceCache(tmp_path / "marketplace.json")
    cache.write([listing_from_registry_record(HTTP_RECORD)])  # type: ignore[list-item]
    service = MarketplaceService(
        provider=OfficialRegistryProvider(fetcher=_offline_fetch),
        trust=DockerTrustIndex(fetcher=_unavailable_fetch),
        cache=cache,
    )

    listings, from_cache = await service.search("", 10)

    assert from_cache is True
    assert [item.name for item in listings] == ["com.acme/thing"]


@pytest.mark.asyncio
async def test_upgrade_cache_strips_untrusted_verification_on_fallback_read(tmp_path) -> None:
    cache = MarketplaceCache(tmp_path / "marketplace.json")
    acme = listing_from_registry_record(HTTP_RECORD)
    docker_owned = listing_from_registry_record(_named_http_record("com.docker/thing"))
    curated = listing_from_registry_record(
        _named_http_record("io.github.modelcontextprotocol/server-fetch")
    )
    preset = listing_from_preset(next(p for p in PRESETS if p.id == "github"))
    assert acme is not None and docker_owned is not None and curated is not None

    cache.write(
        [
            acme.model_copy(update={"verified": True, "pull_count": 999}),
            docker_owned.model_copy(update={"verified": True, "pull_count": 153521}),
            curated.model_copy(update={"verified": True, "pull_count": 2043245}),
            preset.model_copy(update={"verified": True, "pull_count": 42}),
        ]
    )
    service = MarketplaceService(
        provider=OfficialRegistryProvider(fetcher=_offline_fetch),
        trust=DockerTrustIndex(fetcher=_unavailable_fetch),
        cache=cache,
    )

    listings, from_cache = await service.search("", 10)

    assert from_cache is True
    by_name = {item.name: item for item in listings}
    assert by_name["com.acme/thing"].verified is False
    assert by_name["com.acme/thing"].pull_count == 0
    assert by_name["com.docker/thing"].verified is True
    assert by_name["com.docker/thing"].pull_count == 153521
    assert by_name["io.github.modelcontextprotocol/server-fetch"].verified is True
    assert by_name["io.github.modelcontextprotocol/server-fetch"].pull_count == 2043245
    assert by_name["github"].source == "preset"
    assert by_name["github"].verified is False
    assert by_name["github"].pull_count == 0


def test_stale_cache_is_ignored(tmp_path) -> None:
    cache = MarketplaceCache(tmp_path / "marketplace.json", ttl=-1)
    cache.write([listing_from_registry_record(HTTP_RECORD)])  # type: ignore[list-item]

    assert cache.read() is None


@pytest.mark.asyncio
async def test_no_cache_and_no_network_falls_back_to_presets(tmp_path) -> None:
    service = MarketplaceService(
        provider=OfficialRegistryProvider(fetcher=_unavailable_fetch),
        trust=DockerTrustIndex(fetcher=_unavailable_fetch),
        cache=MarketplaceCache(tmp_path / "marketplace.json"),
    )

    listings, from_cache = await service.search("", 5)

    assert from_cache is True
    assert listings
    assert all(item.source == "preset" for item in listings)


def test_a_preset_listing_is_not_docker_verified() -> None:
    preset = next(p for p in PRESETS if p.id == "github")

    listing = listing_from_preset(preset)

    assert listing.source == "preset"
    # Presets are our curation, not a Docker review: _decorate skips them.
    assert listing.verified is False


@pytest.mark.asyncio
async def test_featured_presets_are_not_verified() -> None:
    service = MarketplaceService(trust=DockerTrustIndex(fetcher=_unavailable_fetch))

    listings, _ = await service.featured(4)

    assert listings
    assert all(listing.verified is False for listing in listings)
    assert listings[0].is_recommended is True


@pytest.mark.asyncio
async def test_featured_presets_stay_unverified_when_docker_index_matches_a_slug() -> None:
    fetch = _fetcher({"hub.docker.com": {"results": [{"name": "github", "pull_count": 99}]}})
    service = MarketplaceService(trust=DockerTrustIndex(fetcher=fetch))

    listings, _ = await service.featured(20)

    by_name = {listing.name: listing for listing in listings}
    assert by_name["github"].verified is False
    assert by_name["github"].pull_count == 0
    assert all(listing.verified is False for listing in listings)


@pytest.mark.asyncio
async def test_decorate_strips_verified_from_a_non_official_listing() -> None:
    service = MarketplaceService(trust=DockerTrustIndex(fetcher=_unavailable_fetch))
    preset = next(p for p in PRESETS if p.id == "github")
    forged = listing_from_preset(preset).model_copy(update={"verified": True, "pull_count": 12})

    await service._decorate([forged])

    assert forged.verified is False
    assert forged.pull_count == 0


@pytest.mark.asyncio
async def test_featured_ranks_recommended_presets_first() -> None:
    service = MarketplaceService(trust=DockerTrustIndex(fetcher=_unavailable_fetch))

    listings, _ = await service.featured(4)

    assert len(listings) == 4
    assert listings[0].is_recommended is True
    assert all(item.source == "preset" for item in listings)


@pytest.mark.asyncio
async def test_featured_negative_limit_returns_nothing() -> None:
    service = MarketplaceService(trust=DockerTrustIndex(fetcher=_unavailable_fetch))

    assert (await service.featured(-1))[0] == []
    assert (await service.featured(-14))[0] == []


@pytest.mark.asyncio
async def test_resolve_finds_a_preset_listing() -> None:
    service = MarketplaceService(trust=DockerTrustIndex(fetcher=_unavailable_fetch))

    listing = await service.resolve("preset:notion")

    assert listing is not None
    assert listing.title == "Notion"


@pytest.mark.asyncio
async def test_resolve_unknown_preset_returns_none() -> None:
    service = MarketplaceService(trust=DockerTrustIndex(fetcher=_unavailable_fetch))

    assert await service.resolve("preset:nope") is None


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


@pytest.mark.asyncio
async def test_fetcher_refuses_a_non_http_listing_url() -> None:
    # Listing URLs come from a remote registry, so a hostile response could
    # point at file:// and turn a fetch into a local file read.
    with pytest.raises(MarketplaceUnavailable):
        await _default_fetcher("file:///etc/passwd", timeout=1.0)


def _install_default_client(monkeypatch, handler, *, retries: int = 0) -> None:
    import httpx
    from agentic_odi_connectors import ConnectorHTTPClient
    from agentic_odi_connectors import marketplace as marketplace_module

    async def _noop_sleep(_delay: float) -> None:
        return None

    client = ConnectorHTTPClient(
        transport=httpx.MockTransport(handler), retries=retries, sleep=_noop_sleep
    )
    monkeypatch.setattr(marketplace_module, "new_http_client", lambda: client)


@pytest.mark.asyncio
async def test_default_fetcher_returns_a_small_response(monkeypatch) -> None:
    import httpx

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b"{}")

    _install_default_client(monkeypatch, handler)

    assert await _default_fetcher("https://registry.example/v0/servers", timeout=1.0) == (
        200,
        b"{}",
    )


@pytest.mark.asyncio
async def test_default_fetcher_refuses_an_oversized_response(monkeypatch) -> None:
    import httpx
    from agentic_odi_connectors.http import MAX_RESPONSE_BYTES

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b"x" * (MAX_RESPONSE_BYTES + 1))

    _install_default_client(monkeypatch, handler)

    with pytest.raises(MarketplaceUnavailable, match="exceeds"):
        await _default_fetcher("https://registry.example/v0/servers", timeout=1.0)


@pytest.mark.asyncio
async def test_default_fetcher_follows_safe_redirects(monkeypatch) -> None:
    import httpx

    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        if request.url.path == "/v0/servers":
            return httpx.Response(302, headers={"Location": "https://registry.example/v0/other"})
        return httpx.Response(200, content=b"{}")

    _install_default_client(monkeypatch, handler)

    status, body = await _default_fetcher("https://registry.example/v0/servers", timeout=1.0)

    assert (status, body) == (200, b"{}")
    assert len(calls) == 2
    assert str(calls[1].url) == "https://registry.example/v0/other"


@pytest.mark.asyncio
async def test_default_fetcher_refuses_a_non_http_redirect(monkeypatch) -> None:
    import httpx

    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(302, headers={"Location": "ftp://127.0.0.1/x"})

    _install_default_client(monkeypatch, handler)

    with pytest.raises(MarketplaceUnavailable):
        await _default_fetcher("https://registry.example/v0/servers", timeout=1.0)

    assert len(calls) == 1
