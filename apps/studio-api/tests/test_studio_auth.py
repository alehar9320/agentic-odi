"""Authentication requirements for the Living Studio sidecar API (``/api/*``)."""

from __future__ import annotations

from agentic_odi_core import InMemoryRepository, manual_claim_check
from agentic_odi_studio_api.app import create_app
from fastapi.testclient import TestClient


def _raw_client() -> TestClient:
    return TestClient(create_app(InMemoryRepository()))


def _seeded_app() -> tuple[TestClient, str]:
    """Create an app with a job, outcome, and a minted share token.

    Returns the unauthenticated client and the raw share token.
    """
    repo = InMemoryRepository()
    app = create_app(repo, backend="local")
    service = app.state.service  # type: ignore[attr-defined]

    job = service.add_job("Rotate a leaked secret")
    gather = service.add_step(
        job.id, "Gather the current values", order=1, allow_empty_job_map=True
    )
    outcome = service.add_outcome(
        job.id,
        statement="Minimize the time it takes to rotate a secret when it leaks",
        importance=9,
        satisfaction=2,
        step_id=gather.id,
        claim_check=manual_claim_check(),
    )
    # Mint a share token for the outcome
    minted = app.state.sharing.mint("outcome", outcome.id)
    return TestClient(app), minted.token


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


# -- public share read -----------------------------------------------------------


def test_unauthenticated_get_share_token_returns_200() -> None:
    """External recipients can read a shared artifact without the owner's token."""
    client, token = _seeded_app()

    response = client.get(f"/api/share/{token}")

    assert response.status_code == 200
    body = response.json()
    assert body["artifact_kind"] == "outcome"
    assert "artifact" in body
    assert "evidence" in body


def test_unauthenticated_get_share_token_with_trailing_slash_is_401() -> None:
    """A token with a trailing slash (extra segment) is not a public share read."""
    client, token = _seeded_app()

    response = client.get(f"/api/share/{token}/extra")

    # The middleware should not treat this as a public share read
    assert response.status_code == 401
    error = response.json()["error"]
    assert error["code"] == "unauthorized"


def test_unauthenticated_unknown_share_token_returns_404_not_401() -> None:
    """An unknown share token returns 404, not 401 (no probing)."""
    client, _ = _seeded_app()

    response = client.get("/api/share/odi_sh_unknown-token")

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"


def test_unauthenticated_post_share_requires_token() -> None:
    """POST /api/share requires the owner's token."""
    client, token = _seeded_app()

    response = client.post("/api/share", json={"artifact_kind": "outcome", "artifact_id": token})

    assert response.status_code == 401
    error = response.json()["error"]
    assert error["code"] == "unauthorized"
    assert "message" in error
    assert "suggestion" in error
    assert "retryable" in error
    assert error["retryable"] is False
    assert "request_id" in error


def test_unauthenticated_get_shares_list_requires_token() -> None:
    """GET /api/share (list) requires the owner's token."""
    client, _ = _seeded_app()

    response = client.get("/api/share")

    assert response.status_code == 401
    error = response.json()["error"]
    assert error["code"] == "unauthorized"
    assert "message" in error
    assert "suggestion" in error
    assert "retryable" in error
    assert error["retryable"] is False
    assert "request_id" in error


def test_unauthenticated_delete_share_requires_token() -> None:
    """DELETE /api/share/{id} requires the owner's token."""
    client, _ = _seeded_app()

    response = client.delete("/api/share/shr_does_not_exist")

    assert response.status_code == 401
    error = response.json()["error"]
    assert error["code"] == "unauthorized"
    assert "message" in error
    assert "suggestion" in error
    assert "retryable" in error
    assert error["retryable"] is False
    assert "request_id" in error


def test_401_response_has_full_studio_error_fields() -> None:
    """All 401 responses include the complete StudioError shape."""
    client = _raw_client()

    response = client.get("/api/config")

    assert response.status_code == 401
    error = response.json()["error"]
    assert error["code"] == "unauthorized"
    assert error["message"] == "The Studio token was refused."
    assert error["suggestion"] == "Check the Studio token (AGENTIC_ODI_STUDIO_TOKEN) and try again."
    assert error["retryable"] is False
    assert "request_id" in error
    assert isinstance(error["request_id"], str)
