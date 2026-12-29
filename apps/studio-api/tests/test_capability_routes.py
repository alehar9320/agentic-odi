"""The MCP health route and the capability probe must agree on one method.

`registry.ts` used to probe `/api/health/mcp` with a GET, but the route only
accepts POST, so a healthy sidecar answered 405 and the capability list told the
person MCP was missing (#515). This test pins the route's method so the two
sides cannot drift apart again.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from agentic_odi_core import InMemoryRepository
from agentic_odi_studio_api import app as app_module
from agentic_odi_studio_api.app import create_app
from fastapi.testclient import TestClient


def _client() -> TestClient:
    return TestClient(create_app(repo=InMemoryRepository()))


def test_mcp_health_route_is_post_only() -> None:
    client = _client()

    assert client.get("/api/health/mcp").status_code == 405

    response = client.post("/api/health/mcp", json={"mcp_url": "http://127.0.0.1:1/mcp"})

    assert response.status_code == 200
    assert set(response.json()) == {"reachable"}
    assert response.json()["reachable"] is False


def _spa_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    # With a built shell present, the SPA catch-all must not mask a
    # wrong-method API call as a missing page: Starlette answers 405 for a
    # known path under another method, and the fallback keeps that promise
    # instead of reporting every unmatched API GET as 404. The fallback is
    # registered only when the SPA is not disabled, so clear that env var or
    # an inherited value would silently leave the fallback unregistered.
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<html>studio</html>", encoding="utf-8")
    monkeypatch.setattr(app_module, "SPA_DIST", dist)
    monkeypatch.delenv("AGENTIC_ODI_DISABLE_SPA", raising=False)

    return TestClient(create_app(repo=InMemoryRepository()))


def test_wrong_method_on_an_api_route_is_405_even_with_the_spa_built(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = _spa_client(tmp_path, monkeypatch)

    response = client.get("/api/health/mcp")
    assert response.status_code == 405
    assert "POST" in response.headers.get("allow", "")


def test_unknown_api_route_is_404_even_with_the_spa_built(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = _spa_client(tmp_path, monkeypatch)

    assert client.get("/api/definitely-not-a-route").status_code == 404


def test_spa_shell_is_served_at_the_root_with_the_spa_built(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    client = _spa_client(tmp_path, monkeypatch)

    assert client.get("/").status_code == 200


def test_capabilities_manifest_still_names_the_mcp_capability() -> None:
    body = _client().get("/api/capabilities").json()

    ids = {item["id"] for item in body["capabilities"]}

    assert "sidecar-mcp" in ids
