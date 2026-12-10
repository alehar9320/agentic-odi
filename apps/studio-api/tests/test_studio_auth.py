"""Authentication requirements for the Living Studio sidecar API (``/api/*``)."""

from __future__ import annotations

from agentic_odi_core import InMemoryRepository
from agentic_odi_studio_api.app import create_app
from agentic_odi_studio_api.studio.sharing import ShareService
from fastapi.testclient import TestClient


def _raw_client() -> TestClient:
    return TestClient(create_app(InMemoryRepository()))


def _seeded_client() -> tuple[TestClient, dict[str, str]]:
    """A local canvas with one outcome and a share service."""
    repo = InMemoryRepository()
    app = create_app(repo, backend="local")
    client = TestClient(app)
    service = client.app.state.service  # type: ignore[attr-defined]
    memory = client.app.state.memory  # type: ignore[attr-defined]

    job = service.add_job("Rotate a leaked secret")
    # Add outcome first (required before steps without allow_empty_job_map)
    outcome = service.add_outcome(
        job.id,
        statement="Minimize the time it takes to rotate a secret when it leaks",
        importance=9,
        satisfaction=2,
    )
    step = service.add_step(job.id, "Gather the current values", order=1)

    sharing = ShareService(service, memory)
    app.state.sharing = sharing

    return client, {"outcome": outcome.id, "token": sharing.mint("outcome", outcome.id).token}


def test_missing_token_gets_401() -> None:
    client = _raw_client()
    response = client.get("/api/config")
    assert response.status_code == 401
    # 401 body matches StudioError shape
    body = response.json()
    assert body["error"]["code"] == "unauthorized"
    assert "message" in body["error"]
    assert "suggestion" in body["error"]
    assert "retryable" in body["error"]
    assert body["error"]["retryable"] is False


def test_wrong_token_gets_401() -> None:
    client = _raw_client()
    response = client.get("/api/config", headers={"Authorization": "Bearer wrong"})
    assert response.status_code == 401
    body = response.json()
    assert body["error"]["code"] == "unauthorized"


def test_health_stays_open_without_token() -> None:
    client = _raw_client()
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json()["status"] == "ok"


def test_valid_token_passes() -> None:
    app = create_app(InMemoryRepository())
    token = app.state.studio_token
    client = TestClient(app)
    client.headers.update({"Authorization": f"Bearer {token}"})
    response = client.get("/api/config")
    assert response.status_code == 200
    assert "defaults" in response.json()


# -- unauthenticated /api/share/{token} ------------------------------------------


def test_unauthenticated_get_share_token_succeeds() -> None:
    """External recipients can read a shared artifact without the owner's token."""
    client, ids = _seeded_client()
    token = ids["token"]

    # Clear any auto-attached auth header (the authenticated_clients fixture
    # doesn't apply to this test file, but we're explicit).
    client.headers.clear()

    response = client.get(f"/api/share/{token}")
    assert response.status_code == 200
    body = response.json()
    assert body["artifact_kind"] == "outcome"
    assert body["artifact"]["id"] == ids["outcome"]


def test_unauthenticated_get_share_token_with_invalid_token_format_is_404() -> None:
    """A malformed share token (missing prefix) returns 404, not 401."""
    client = _raw_client()
    client.headers.clear()

    response = client.get("/api/share/not-a-real-token")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"


def test_unauthenticated_unknown_share_token_is_404_not_401() -> None:
    """An unknown share token returns 404, not 401, even without auth."""
    client = _raw_client()
    client.headers.clear()

    response = client.get("/api/share/odi_sh_unknown-token")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"


def test_unauthenticated_post_share_is_401() -> None:
    """POST /api/share (mint) still requires authentication."""
    client = _raw_client()
    client.headers.clear()

    response = client.post("/api/share", json={"artifact_kind": "outcome", "artifact_id": "o-1"})
    assert response.status_code == 401
    body = response.json()
    assert body["error"]["code"] == "unauthorized"
    assert "suggestion" in body["error"]
    assert "retryable" in body["error"]


def test_unauthenticated_get_shares_list_is_401() -> None:
    """GET /api/shares (list) still requires authentication."""
    client = _raw_client()
    client.headers.clear()

    response = client.get("/api/shares")
    assert response.status_code == 401
    body = response.json()
    assert body["error"]["code"] == "unauthorized"


def test_unauthenticated_delete_share_is_401() -> None:
    """DELETE /api/share/{id} (revoke) still requires authentication."""
    client = _raw_client()
    client.headers.clear()

    response = client.delete("/api/share/shr_unknown")
    assert response.status_code == 401
    body = response.json()
    assert body["error"]["code"] == "unauthorized"
