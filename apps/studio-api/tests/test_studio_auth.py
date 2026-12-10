"""Authentication requirements for the Living Studio sidecar API (``/api/*``)."""

from __future__ import annotations

import json

from agentic_odi_core import InMemoryRepository, manual_claim_check
from agentic_odi_studio_api.app import create_app
from agentic_odi_studio_api.studio.sharing import ShareService
from agentic_odi_studio_api.studio.memory import StudioMemory
from agentic_odi_core.remote import StudioErrorCode
from fastapi.testclient import TestClient


def _raw_client() -> TestClient:
    return TestClient(create_app(InMemoryRepository()))


def _seeded_app() -> tuple:
    """Create an app with a job, outcome, and a minted share token."""
    repo = InMemoryRepository()
    memory = StudioMemory(":memory:")
    app = create_app(repo, backend="local", memory=memory)
    service = app.state.service
    job = service.add_job("Rotate a leaked secret")
    outcome = service.add_outcome(
        job.id,
        statement="Minimize the time it takes to rotate a secret when it leaks",
        importance=9,
        satisfaction=2,
        claim_check=manual_claim_check(),
    )
    sharing = ShareService(service, memory)
    app.state.sharing = sharing
    minted = sharing.mint("outcome", outcome.id)
    return app, minted.token


def test_missing_token_gets_401() -> None:
    client = _raw_client()
    response = client.get("/api/config")
    assert response.status_code == 401


def test_wrong_token_gets_401() -> None:
    client = _raw_client()
    response = client.get("/api/config", headers={"Authorization": "Bearer wrong"})
    assert response.status_code == 401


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


# -- share endpoint: unauthenticated read --------------------------------------


def test_unauthenticated_get_share_returns_200() -> None:
    """A valid share token works without the owner's bearer token."""
    app, token = _seeded_app()
    client = TestClient(app)  # no Authorization header
    response = client.get(f"/api/share/{token}")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["artifact_kind"] == "outcome"
    assert "artifact" in body
    assert "evidence" in body


def test_unauthenticated_get_unknown_share_returns_404() -> None:
    """An unknown share token returns 404, not 401."""
    app, _ = _seeded_app()
    client = TestClient(app)  # no Authorization header
    response = client.get("/api/share/odi_sh_unknown")
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"


def test_unauthenticated_head_share_not_blocked_by_auth() -> None:
    """HEAD on a valid share token is not blocked by auth (may 405 if route doesn't support HEAD)."""
    app, token = _seeded_app()
    client = TestClient(app)
    response = client.head(f"/api/share/{token}")
    # The middleware permits HEAD; a 405 means the route doesn't implement HEAD,
    # which is a separate concern. The key is it's not 401.
    assert response.status_code != 401


# -- other share routes still require auth -------------------------------------


def test_unauthenticated_post_share_returns_401_with_studio_error() -> None:
    """POST /api/share requires auth and returns a canonical StudioError."""
    app, _ = _seeded_app()
    client = TestClient(app)  # no Authorization header
    response = client.post("/api/share", json={"artifact_kind": "outcome", "artifact_id": "o-1"})
    assert response.status_code == 401
    error = response.json()["error"]
    assert error["code"] == StudioErrorCode.UNAUTHORIZED.value
    assert error["message"] == "Unauthorized"
    assert error["suggestion"] == "Provide a valid Authorization: Bearer <studio_token> header."
    assert error["retryable"] is False
    assert "request_id" in error


def test_unauthenticated_list_shares_returns_401_with_studio_error() -> None:
    """GET /api/share (list) requires auth and returns a canonical StudioError."""
    app, _ = _seeded_app()
    client = TestClient(app)  # no Authorization header
    response = client.get("/api/share")
    assert response.status_code == 401
    error = response.json()["error"]
    assert error["code"] == StudioErrorCode.UNAUTHORIZED.value
    assert error["message"] == "Unauthorized"
    assert error["suggestion"] == "Provide a valid Authorization: Bearer <studio_token> header."
    assert error["retryable"] is False
    assert "request_id" in error


def test_unauthenticated_delete_share_returns_401_with_studio_error() -> None:
    """DELETE /api/share/{id} requires auth and returns a canonical StudioError."""
    app, _ = _seeded_app()
    client = TestClient(app)  # no Authorization header
    response = client.delete("/api/share/shr_unknown")
    assert response.status_code == 401
    error = response.json()["error"]
    assert error["code"] == StudioErrorCode.UNAUTHORIZED.value
    assert error["message"] == "Unauthorized"
    assert error["suggestion"] == "Provide a valid Authorization: Bearer <studio_token> header."
    assert error["retryable"] is False
    assert "request_id" in error


def test_401_response_includes_request_id_header() -> None:
    """The 401 response echoes the request id in X-Request-ID header."""
    app, _ = _seeded_app()
    client = TestClient(app)
    request_id = "test-request-123"
    response = client.get("/api/config", headers={"X-Request-ID": request_id})
    assert response.status_code == 401
    assert response.headers.get("X-Request-ID") == request_id
    error = response.json()["error"]
    assert error["request_id"] == request_id
