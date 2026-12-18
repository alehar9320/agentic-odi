"""A completed turn records its provider-reported usage against its study."""

from __future__ import annotations

from agentic_odi_core.repository import InMemoryRepository
from agentic_odi_core.services import ODIService
from agentic_odi_studio_api.studio.chat import record_turn_usage


def _service() -> tuple[ODIService, str]:
    service = ODIService(InMemoryRepository())
    service.add_job("Reconcile supplier invoices", "Match invoices to purchase orders")
    study = service.open_study(service.get_jobs()[0].id, "sweep", 1)
    return service, study.id


def test_a_turn_with_a_study_records_provider_usage() -> None:
    service, study_id = _service()

    recorded = record_turn_usage(
        service,
        study_id,
        model="gpt-4o-mini",
        provider="http://llm/v1",
        usage={"prompt_tokens": 900, "completion_tokens": 120, "total_tokens": 1020},
        elapsed_ms=1500,
    )

    assert recorded is not None
    assert (recorded.study_id, recorded.input_tokens, recorded.output_tokens) == (
        study_id,
        900,
        120,
    )
    assert service.list_study_usage(study_id) == [recorded]


def test_a_turn_without_a_study_writes_nothing() -> None:
    service, study_id = _service()

    recorded = record_turn_usage(
        service,
        None,
        model="gpt-4o-mini",
        provider=None,
        usage={"prompt_tokens": 900, "completion_tokens": 120, "total_tokens": 1020},
        elapsed_ms=1500,
    )

    assert recorded is None
    assert service.list_study_usage(study_id) == []


def test_a_turn_without_provider_usage_writes_nothing() -> None:
    service, study_id = _service()

    recorded = record_turn_usage(
        service,
        study_id,
        model="gpt-4o-mini",
        provider=None,
        usage={"prompt_tokens": None, "completion_tokens": None, "total_tokens": None},
        elapsed_ms=1500,
    )

    assert recorded is None
    assert service.list_study_usage(study_id) == []


def test_a_stale_study_id_does_not_fail_the_turn() -> None:
    service, _ = _service()

    assert (
        record_turn_usage(
            service,
            "gone",
            model="gpt-4o-mini",
            provider=None,
            usage={"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
            elapsed_ms=10,
        )
        is None
    )
