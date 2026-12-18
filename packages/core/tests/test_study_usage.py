"""Study usage records only what the provider reported.

A record exists when a completed run reported token counts; a run that omitted
them leaves no row, because a partial row would read as a complete one. The
records survive a reopen and never leak across studies.
"""

from __future__ import annotations

from datetime import datetime, timezone

import pytest
from agentic_odi_core.models import StudyUsage
from agentic_odi_core.repository import InMemoryRepository
from agentic_odi_core.schema import odi_schema
from agentic_odi_core.services import ODIService, StudyNotFoundError, ValidationError
from agentic_odi_core.sqlite_repository import SQLiteRepository


@pytest.fixture
def service() -> ODIService:
    svc = ODIService(InMemoryRepository())
    svc.add_job("Reconcile supplier invoices", "Match invoices to purchase orders")
    return svc


def _study(svc: ODIService, name: str = "reconciliation sweep", wave: int = 1) -> str:
    return svc.open_study(svc.get_jobs()[0].id, name, wave).id


def test_a_completed_run_records_provider_tokens_and_elapsed_time(service: ODIService) -> None:
    study_id = _study(service)

    usage = service.record_study_usage(
        study_id,
        model="gpt-4o-mini",
        provider="https://api.example.test/v1",
        input_tokens=1200,
        output_tokens=340,
        elapsed_ms=2500,
    )

    assert usage.study_id == study_id
    assert (usage.input_tokens, usage.output_tokens, usage.elapsed_ms) == (1200, 340, 2500)
    assert service.list_study_usage(study_id) == [usage]


def test_a_run_without_provider_usage_records_nothing(service: ODIService) -> None:
    study_id = _study(service)

    with pytest.raises(ValidationError):
        service.record_study_usage(
            study_id,
            model="gpt-4o-mini",
            input_tokens=None,
            output_tokens=None,
            elapsed_ms=900,
        )

    assert service.list_study_usage(study_id) == []


def test_a_run_without_a_study_id_cannot_record(service: ODIService) -> None:
    with pytest.raises(StudyNotFoundError):
        service.record_study_usage(
            "no-such-study",
            model="gpt-4o-mini",
            input_tokens=10,
            output_tokens=2,
            elapsed_ms=5,
        )


def test_records_are_study_scoped_and_sum_across_waves(service: ODIService) -> None:
    first = _study(service, wave=1)
    second = _study(service, wave=2)

    service.record_study_usage(first, model="m", input_tokens=100, output_tokens=20, elapsed_ms=10)
    service.record_study_usage(first, model="m", input_tokens=200, output_tokens=30, elapsed_ms=20)
    service.record_study_usage(second, model="m", input_tokens=7, output_tokens=3, elapsed_ms=1)

    first_records = service.list_study_usage(first)
    assert [record.input_tokens for record in first_records] == [100, 200]
    assert sum(record.output_tokens for record in first_records) == 50
    assert [record.input_tokens for record in service.list_study_usage(second)] == [7]


def test_usage_survives_a_reopen(tmp_path) -> None:
    path = tmp_path / "odi.db"
    service = ODIService(SQLiteRepository(str(path)))
    service.add_job("Reconcile supplier invoices", "Match invoices to purchase orders")
    study_id = service.open_study(service.get_jobs()[0].id, "sweep", 1).id
    recorded = service.record_study_usage(
        study_id,
        model="gpt-4o-mini",
        provider="local",
        input_tokens=11,
        output_tokens=4,
        elapsed_ms=42,
    )

    reopened = ODIService(SQLiteRepository(str(path)))

    assert reopened.list_study_usage(study_id) == [recorded]


def test_the_schema_publishes_study_usage() -> None:
    schema = odi_schema()["StudyUsage"]
    assert set(schema["properties"]) >= {
        "id",
        "study_id",
        "model",
        "input_tokens",
        "output_tokens",
        "elapsed_ms",
        "created_at",
    }


def test_a_record_orders_by_creation_time() -> None:
    earlier = StudyUsage(
        study_id="s",
        model="m",
        input_tokens=1,
        output_tokens=1,
        elapsed_ms=1,
        created_at=datetime(2026, 1, 1, tzinfo=timezone.utc),
    )
    later = StudyUsage(
        study_id="s",
        model="m",
        input_tokens=1,
        output_tokens=1,
        elapsed_ms=1,
        created_at=datetime(2026, 1, 2, tzinfo=timezone.utc),
    )
    repo = InMemoryRepository()
    repo.add_study_usage(later)
    repo.add_study_usage(earlier)

    assert repo.list_study_usage("s") == [earlier, later]
