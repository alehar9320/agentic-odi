"""Manual CRUD endpoints: the Studio must work without a model."""

from __future__ import annotations

from agentic_odi_core import InMemoryRepository
from agentic_odi_studio_api.app import create_app
from fastapi.testclient import TestClient


def _client() -> TestClient:
    return TestClient(create_app(InMemoryRepository(), backend="local"))


def test_job_can_be_created_renamed_and_deleted_by_hand() -> None:
    client = _client()

    created = client.post("/api/jobs", json={"name": "Ship a service", "description": "Platform"})
    assert created.status_code == 200
    job = created.json()
    job_id = job["id"]
    assert job["name"] == "Ship a service"

    renamed = client.patch(f"/api/jobs/{job_id}", json={"name": "Ship a service safely"})
    assert renamed.status_code == 200
    assert renamed.json()["name"] == "Ship a service safely"

    removed = client.delete(f"/api/jobs/{job_id}")
    assert removed.status_code == 200
    assert removed.json() == {"deleted": job_id}
    assert client.get("/api/canvas").json()["jobs"] == []


def test_missing_job_returns_404() -> None:
    response = _client().patch("/api/jobs/does-not-exist", json={"name": "Nope"})
    assert response.status_code == 404


def test_outcome_accepts_and_returns_sample_metadata() -> None:
    client = _client()
    job = client.post("/api/jobs", json={"name": "Ship a service"}).json()

    created = client.post(
        "/api/outcomes",
        json={
            "mcp_url": "",
            "job_id": job["id"],
            "statement": "Minimize the time it takes to deploy when releasing",
            "importance": 8.0,
            "satisfaction": 4.0,
            "importance_n": 40,
            "satisfaction_n": 40,
            "score_method": "survey",
        },
    )

    assert created.status_code == 200
    body = created.json()
    assert body["score_method"] == "survey"
    assert body["importance_n"] == 40
    assert body["satisfaction_n"] == 40


def test_outcome_keeps_the_step_a_capture_names() -> None:
    client = _client()
    job = client.post("/api/jobs", json={"name": "Ship a service"}).json()

    # The step is forwarded rather than silently dropped: an unknown one is
    # refused, so a replay cannot lose the association it was queued with.
    refused = client.post(
        "/api/outcomes",
        json={
            "mcp_url": "",
            "job_id": job["id"],
            "statement": "Minimize the time it takes to deploy when releasing",
            "importance": 8.0,
            "satisfaction": 4.0,
            "step_id": "does-not-exist",
        },
    )

    assert refused.status_code == 404


def test_outcome_defaults_to_an_estimate() -> None:
    client = _client()
    job = client.post("/api/jobs", json={"name": "Ship a service"}).json()

    created = client.post(
        "/api/outcomes",
        json={
            "mcp_url": "",
            "job_id": job["id"],
            "statement": "Minimize the time it takes to deploy when releasing",
            "importance": 8.0,
            "satisfaction": 4.0,
        },
    )

    assert created.status_code == 200
    assert created.json()["score_method"] == "estimate"
    assert created.json()["importance_n"] is None


def test_step_can_be_edited_and_removed() -> None:
    client = _client()
    job = client.post("/api/jobs", json={"name": "Ship a service"}).json()
    # An outcome must exist before steps can be added.
    client.post(
        "/api/outcomes",
        json={
            "mcp_url": "",
            "job_id": job["id"],
            "statement": "Minimize the time it takes to deploy when releasing",
            "importance": 8.0,
            "satisfaction": 4.0,
        },
    )
    step = client.post(
        "/api/steps",
        json={"mcp_url": "", "job_id": job["id"], "name": "Prepare", "order": 3},
    ).json()
    step_id = step["id"]

    edited = client.patch(f"/api/steps/{step_id}", json={"name": "Prepare payload", "order": 2})
    assert edited.status_code == 200
    assert edited.json()["name"] == "Prepare payload"

    assert client.delete(f"/api/steps/{step_id}").status_code == 200
    assert client.get("/api/canvas").json()["steps"] == []


def test_outcome_scores_recompute_on_edit_and_delete() -> None:
    client = _client()
    job = client.post("/api/jobs", json={"name": "Ship a service"}).json()
    outcome = client.post(
        "/api/outcomes",
        json={
            "mcp_url": "",
            "job_id": job["id"],
            "statement": "Minimize the time to ship a release when the build is green",
            "importance": 8.0,
            "satisfaction": 4.0,
        },
    ).json()

    outcome_id = outcome["id"]

    edited = client.patch(
        f"/api/outcomes/{outcome_id}", json={"importance": 9.0, "satisfaction": 3.0}
    )
    assert edited.status_code == 200
    assert edited.json()["opportunity_score"] == 15.0

    assert client.delete(f"/api/outcomes/{outcome_id}").status_code == 200
    assert client.get("/api/canvas").json()["outcomes"] == []


def test_out_of_range_scores_are_rejected() -> None:
    client = _client()
    job = client.post("/api/jobs", json={"name": "Ship a service"}).json()
    outcome = client.post(
        "/api/outcomes",
        json={
            "mcp_url": "",
            "job_id": job["id"],
            "statement": "Minimize the time to ship a release when the build is green",
            "importance": 8.0,
            "satisfaction": 4.0,
        },
    ).json()

    outcome_id = outcome["id"]

    response = client.patch(f"/api/outcomes/{outcome_id}", json={"importance": 42})
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "out_of_range"


def test_outcome_history_records_each_accepted_change() -> None:
    client = _client()
    job = client.post("/api/jobs", json={"name": "Ship a service"}).json()
    outcome = client.post(
        "/api/outcomes",
        json={
            "mcp_url": "",
            "job_id": job["id"],
            "statement": "Minimize the time to ship a release when the build is green",
            "importance": 8.0,
            "satisfaction": 4.0,
            "note": "first pass",
        },
    ).json()

    client.patch(
        f"/api/outcomes/{outcome['id']}",
        json={"satisfaction": 6.0, "note": "after the review"},
    )

    history = client.get(f"/api/outcomes/{outcome['id']}/history").json()["result"]

    assert [row["satisfaction"] for row in history] == [4.0, 6.0]
    assert [row["note"] for row in history] == ["first pass", "after the review"]
    assert all(row["outcome_id"] == outcome["id"] for row in history)


def test_outcome_delta_is_signed_from_the_baseline_snapshot() -> None:
    client = _client()
    job = client.post("/api/jobs", json={"name": "Ship a service"}).json()
    outcome = client.post(
        "/api/outcomes",
        json={
            "mcp_url": "",
            "job_id": job["id"],
            "statement": "Minimize the time to ship a release when the build is green",
            "importance": 8.0,
            "satisfaction": 4.0,
        },
    ).json()
    client.patch(f"/api/outcomes/{outcome['id']}", json={"satisfaction": 6.0})

    delta = client.get(f"/api/outcomes/{outcome['id']}/delta").json()["result"]

    # Satisfaction rose by 2, so the opportunity score fell: the direction
    # follows the opportunity sign, not the dimension that moved.
    assert delta["satisfaction"] == 2.0
    assert delta["direction"] == "down"


def test_outcome_history_for_a_missing_outcome_is_404() -> None:
    response = _client().get("/api/outcomes/does-not-exist/history")
    assert response.status_code == 404


def test_outcome_note_is_snapshot_metadata_not_a_record_field() -> None:
    client = _client()
    job = client.post("/api/jobs", json={"name": "Ship a service"}).json()
    outcome = client.post(
        "/api/outcomes",
        json={
            "mcp_url": "",
            "job_id": job["id"],
            "statement": "Minimize the time to ship a release when the build is green",
            "importance": 8.0,
            "satisfaction": 4.0,
        },
    ).json()

    edited = client.patch(f"/api/outcomes/{outcome['id']}", json={"note": "why not"})

    assert edited.status_code == 200
    assert "note" not in edited.json()


def test_outcome_interval_reports_no_band_for_an_estimate() -> None:
    client = _client()
    job = client.post("/api/jobs", json={"name": "Ship a service"}).json()
    outcome = client.post(
        "/api/outcomes",
        json={
            "mcp_url": "",
            "job_id": job["id"],
            "statement": "Minimize the time to ship a release when the build is green",
            "importance": 8.0,
            "satisfaction": 4.0,
        },
    ).json()

    interval = client.get(f"/api/outcomes/{outcome['id']}/interval").json()["result"]

    assert interval == {"outcome_id": outcome["id"], "band": None}


def test_outcome_interval_reports_a_stored_band_and_provenance() -> None:
    repo = InMemoryRepository()
    client = TestClient(create_app(repo, backend="local"))
    job = client.post("/api/jobs", json={"name": "Ship a service"}).json()
    outcome = client.post(
        "/api/outcomes",
        json={
            "mcp_url": "",
            "job_id": job["id"],
            "statement": "Minimize the time to ship a release when the build is green",
            "importance": 8.0,
            "satisfaction": 4.0,
        },
    ).json()
    # The Studio API has no survey-import route yet, so seed the band through
    # the core service on the same repository the app reads from.
    from agentic_odi_core import ODIService

    rows = [
        {
            "outcome_id": outcome["id"],
            "importance": 8.0,
            "satisfaction": 4.0,
            "respondent_id": f"r{i}",
        }
        for i in range(40)
    ]
    ODIService(repo).import_survey(rows)

    band = client.get(f"/api/outcomes/{outcome['id']}/interval").json()["result"]["band"]

    assert band["n"] == 40
    assert band["stale"] is False
    assert band["seed"] == 0


def test_outcome_inputs_reports_no_inputs_for_an_estimate() -> None:
    client = _client()
    job = client.post("/api/jobs", json={"name": "Ship a service"}).json()
    outcome = client.post(
        "/api/outcomes",
        json={
            "mcp_url": "",
            "job_id": job["id"],
            "statement": "Minimize the time to ship a release when the build is green",
            "importance": 8.0,
            "satisfaction": 4.0,
        },
    ).json()

    inputs = client.get(f"/api/outcomes/{outcome['id']}/inputs").json()["result"]

    assert inputs == {"outcome_id": outcome["id"], "inputs": None}


def test_outcome_inputs_reports_the_retained_pairs_after_import() -> None:
    repo = InMemoryRepository()
    client = TestClient(create_app(repo, backend="local"))
    job = client.post("/api/jobs", json={"name": "Ship a service"}).json()
    outcome = client.post(
        "/api/outcomes",
        json={
            "mcp_url": "",
            "job_id": job["id"],
            "statement": "Minimize the time to ship a release when the build is green",
            "importance": 8.0,
            "satisfaction": 4.0,
        },
    ).json()
    from agentic_odi_core import ODIService

    rows = [
        {
            "outcome_id": outcome["id"],
            "importance": 8.0,
            "satisfaction": 4.0,
            "respondent_id": f"r{i}",
        }
        for i in range(3)
    ]
    ODIService(repo).import_survey(rows)

    inputs = client.get(f"/api/outcomes/{outcome['id']}/inputs").json()["result"]["inputs"]

    assert [item["importance"] for item in inputs] == [8.0, 8.0, 8.0]
    assert [item["respondent_id"] for item in inputs] == ["r0", "r1", "r2"]


def test_a_replayed_capture_stores_one_outcome() -> None:
    """A lost response must not become a second capture (#580)."""
    client = _client()
    job = client.post("/api/jobs", json={"name": "Ship a service"}).json()
    payload = {
        "mcp_url": "",
        "job_id": job["id"],
        "statement": "Minimize the time it takes to deploy when releasing",
    }
    headers = {"Idempotency-Key": "cap-6f1c"}

    first = client.post("/api/outcomes", json=payload, headers=headers)
    replayed = client.post("/api/outcomes", json=payload, headers=headers)

    assert first.status_code == 200
    assert replayed.status_code == 200
    assert replayed.json()["id"] == first.json()["id"]
    assert len(client.get("/api/canvas").json()["outcomes"]) == 1


def test_distinct_capture_keys_store_distinct_outcomes() -> None:
    client = _client()
    job = client.post("/api/jobs", json={"name": "Ship a service"}).json()
    payload = {
        "mcp_url": "",
        "job_id": job["id"],
        "statement": "Minimize the time it takes to deploy when releasing",
    }

    first = client.post("/api/outcomes", json=payload, headers={"Idempotency-Key": "cap-one"})
    second = client.post("/api/outcomes", json=payload, headers={"Idempotency-Key": "cap-two"})

    assert first.status_code == 200
    assert second.status_code == 200
    assert second.json()["id"] != first.json()["id"]
    assert len(client.get("/api/canvas").json()["outcomes"]) == 2


def test_an_overlong_capture_key_is_refused_before_writing() -> None:
    client = _client()
    job = client.post("/api/jobs", json={"name": "Ship a service"}).json()

    refused = client.post(
        "/api/outcomes",
        json={
            "mcp_url": "",
            "job_id": job["id"],
            "statement": "Minimize the time it takes to deploy when releasing",
        },
        headers={"Idempotency-Key": "x" * 201},
    )

    assert refused.status_code == 422
    assert client.get("/api/canvas").json()["outcomes"] == []
