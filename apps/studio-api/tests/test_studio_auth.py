"""Authentication requirements for the Living Studio sidecar API (``/api/*``)."""

from __future__ import annotations

from agentic_odi_core import InMemoryRepository, manual_claim_check
from agentic_odi_studio_api.app import create_app
from fastapi.testclient import TestClient


def _raw_client() -> TestClient:
    return TestClient(create_app(InMemoryRepository()))


def _authenticated_client() -> tuple[TestClient, str]:
    """Return a client with the owner's bearer token and the token itself."""
    app = create_app(InMemoryRepository())
    token = app.state.studio_token
    client = TestClient(app)
    client.headers.update({"Authorization": f"Bearer {token}"})
    return client, token


def _seeded_app() -> tuple:
    """Create a seeded app with outcomes, evidence, segment, and strategy."""
    repo = InMemoryRepository()
    app = create_app(repo, backend="local")
    service = app.state.service
    token = app.state.studio_token

    job = service.add_job("Rotate a leaked secret")
    gather = service.add_step(
        job.id, "Gather the current values", order=1, allow_empty_job_map=True
    )
    verify = service.add_step(job.id, "Verify the new value", order=2, allow_empty_job_map=True)
    first = service.add_outcome(
        job.id,
        statement="Minimize the time it takes to rotate a secret when it leaks",
        importance=9,
        satisfaction=2,
        step_id=gather.id,
        claim_check=manual_claim_check(),
    )
    service.add_outcome(
        job.id,
        statement="Minimize the number of missed values after rotation",
        importance=8,
        satisfaction=3,
        step_id=gather.id,
        claim_check=manual_claim_check(),
    )
    # A served outcome the bet differentiates from, so a strategy has support.
    service.add_outcome(
        job.id,
        statement="Minimize the time it takes to verify the new value when deploying",
        importance=5,
        satisfaction=5,
        step_id=verify.id,
        claim_check=manual_claim_check(),
    )
    evidence = service.add_evidence(
        source_name="Gong",
        source_kind="mcp",
        name="Acme rotation call",
        content="A junior engineer broke staging because the secret was not copied.",
        raw={"token": "connector-secret", "headers": {"Authorization": "Bearer abc"}},
        outcome_id=first.id,
        step_id=gather.id,
    )
    segment = service.segment_market()[0]
    strategy = service.propose_strategy()

    return (
        app,
        token,
        {
            "outcome": first.id,
            "segment": segment.id,
            "strategy": strategy.id,
            "evidence": evidence.id,
        },
    )


def _authenticated_client_for_app(app, token: str) -> TestClient:
    """Create an authenticated client for the given app."""
    client = TestClient(app)
    client.headers.update({"Authorization": f"Bearer {token}"})
    return client


def _unauthenticated_client_for_app(app) -> TestClient:
    """Create an unauthenticated client for the given app."""
    return TestClient(app)


def _mint_share(client: TestClient, kind: str, artifact_id: str) -> dict:
    body: dict = {"artifact_kind": kind, "artifact_id": artifact_id}
    response = client.post("/api/share", json=body)
    assert response.status_code == 200, response.text
    return response.json()


def test_missing_token_gets_401() -> None:
    client = _raw_client()
    response = client.get("/api/config")
    assert response.status_code == 401
    # The 401 response should have the full StudioError shape
    body = response.json()
    assert "error" in body
    assert body["error"]["code"] == "unauthorized"
    assert body["error"]["message"]
    assert body["error"]["suggestion"]
    assert body["error"]["retryable"] is False


def test_wrong_token_gets_401() -> None:
    client = _raw_client()
    response = client.get("/api/config", headers={"Authorization": "Bearer wrong"})
    assert response.status_code == 401
    body = response.json()
    assert "error" in body
    assert body["error"]["code"] == "unauthorized"
    assert body["error"]["message"]
    assert body["error"]["suggestion"]
    assert body["error"]["retryable"] is False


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


# -- Share endpoint: unauthenticated reads --------------------------------------


def test_unauthenticated_share_read_returns_200() -> None:
    """A minted share token allows unauthenticated GET /api/share/{token}."""
    app, token, ids = _seeded_app()
    auth_client = _authenticated_client_for_app(app, token)
    minted = _mint_share(auth_client, "outcome", ids["outcome"])
    share_token = minted["token"]

    # Unauthenticated client (no Authorization header) using the same app
    unauth_client = _unauthenticated_client_for_app(app)
    response = unauth_client.get(f"/api/share/{share_token}")

    assert response.status_code == 200
    body = response.json()
    assert body["artifact_kind"] == "outcome"
    assert body["artifact"]["id"] == ids["outcome"]
    assert body["evidence"]
    assert all("job_id" in record and "step_id" in record for record in body["evidence"])


def test_unauthenticated_unknown_share_returns_404_not_401() -> None:
    """An unknown share token returns 404, not 401, even without auth."""
    app, _, _ = _seeded_app()
    unauth_client = _unauthenticated_client_for_app(app)
    response = unauth_client.get("/api/share/odi_sh_unknown-token")

    assert response.status_code == 404
    body = response.json()
    assert body["error"]["code"] == "not_found"


def test_unauthenticated_share_write_endpoints_require_auth() -> None:
    """POST /api/share, GET /api/shares, DELETE /api/share/{id} require auth."""
    app, _, _ = _seeded_app()
    unauth_client = _unauthenticated_client_for_app(app)

    # POST /api/share (mint)
    response = unauth_client.post(
        "/api/share", json={"artifact_kind": "outcome", "artifact_id": "x"}
    )
    assert response.status_code == 401
    body = response.json()
    assert body["error"]["code"] == "unauthorized"
    assert body["error"]["message"]
    assert body["error"]["suggestion"]
    assert body["error"]["retryable"] is False

    # GET /api/shares (list)
    response = unauth_client.get("/api/shares")
    assert response.status_code == 401
    body = response.json()
    assert body["error"]["code"] == "unauthorized"

    # DELETE /api/share/{id} (revoke)
    response = unauth_client.delete("/api/share/shr_does_not_exist")
    assert response.status_code == 401
    body = response.json()
    assert body["error"]["code"] == "unauthorized"


def test_unauthenticated_head_share_read_returns_200() -> None:
    """HEAD /api/share/{token} is also allowed unauthenticated."""
    app, token, ids = _seeded_app()
    auth_client = _authenticated_client_for_app(app, token)
    minted = _mint_share(auth_client, "outcome", ids["outcome"])
    share_token = minted["token"]

    unauth_client = _unauthenticated_client_for_app(app)
    response = unauth_client.head(f"/api/share/{share_token}")

    assert response.status_code == 200
