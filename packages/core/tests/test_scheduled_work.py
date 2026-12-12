import pytest
from agentic_odi_core import (
    InMemoryRepository,
    ODIService,
    RunChange,
    ScheduledWork,
    ScheduledWorkNotFoundError,
    ScheduledWorkStatus,
    ScheduledWorkTriggerType,
)


def test_schedule_work_flow():
    repo = InMemoryRepository()
    service = ODIService(repo)

    job = service.add_job("Background Cloud Job")

    work = service.schedule_work(
        name="Nightly Outcome Evaluation",
        schedule_expression="0 0 * * *",
        agent_id="eval-agent-1",
        trigger_type="cron",
        payload={"batch_size": 100},
        job_id=job.id,
    )

    assert isinstance(work, ScheduledWork)
    assert work.name == "Nightly Outcome Evaluation"
    assert work.agent_id == "eval-agent-1"
    assert work.trigger_type == ScheduledWorkTriggerType.CRON
    assert work.status == ScheduledWorkStatus.SCHEDULED
    assert work.job_id == job.id

    fetched = service.get_scheduled_work(work.id)
    assert fetched.id == work.id

    listed = service.list_scheduled_work(job_id=job.id)
    assert len(listed) == 1
    assert listed[0].id == work.id

    # Triggering executes the record and computes the next run.
    triggered = service.trigger_scheduled_work(work.id)
    assert triggered.status == ScheduledWorkStatus.COMPLETED
    assert triggered.last_run_at is not None
    assert triggered.result_summary is not None
    assert "Executed at" in triggered.result_summary
    assert "no executor" not in (triggered.result_summary or "")
    assert "successfully" not in (triggered.result_summary or "")

    # Cancel task
    work2 = service.schedule_work(name="One-time job", schedule_expression="+1h")
    cancelled = service.cancel_scheduled_work(work2.id)
    assert cancelled.status == ScheduledWorkStatus.CANCELLED


def test_scheduled_work_not_found():
    service = ODIService(InMemoryRepository())
    with pytest.raises(ScheduledWorkNotFoundError):
        service.get_scheduled_work("non-existent")


def test_finishing_a_run_writes_exactly_one_briefing():
    service = ODIService(InMemoryRepository())
    work = service.schedule_work(name="Nightly run", schedule_expression="0 0 * * *")

    briefing = service.complete_scheduled_work(
        work.id,
        changes=[RunChange("added", "A new quote mentions onboarding.", "ev-1", "evidence")],
    )

    assert service.get_scheduled_work(work.id).status == ScheduledWorkStatus.COMPLETED
    execution_id = (service.get_scheduled_work(work.id).payload or {}).get("execution_id")
    assert briefing.run_id == execution_id
    assert [item.record_id for item in briefing.items] == ["ev-1"]
    assert service.get_latest_briefing() == briefing
    assert len(service.repo.list_briefings()) == 1


def test_triggering_a_run_writes_the_briefing_a_person_reads():
    service = ODIService(InMemoryRepository())
    work = service.schedule_work(name="Nightly run", schedule_expression="0 0 * * *")

    # Triggering is the completion path the MCP tool, the CLI and the Studio
    # button reach, so the briefing has to exist after it.
    triggered = service.trigger_scheduled_work(work.id)

    briefing = service.get_latest_briefing()
    assert briefing is not None
    assert briefing.run_id == (triggered.payload or {}).get("execution_id")
    # Nothing executed here, so the briefing says so instead of inventing a line.
    assert briefing.items == ()
    assert len(service.repo.list_briefings()) == 1


def test_a_second_run_adds_a_second_briefing():
    service = ODIService(InMemoryRepository())
    first = service.schedule_work(name="Night one", schedule_expression="0 0 * * *")
    second = service.schedule_work(name="Night two", schedule_expression="0 0 * * *")

    service.complete_scheduled_work(first.id)
    service.complete_scheduled_work(
        second.id, changes=[RunChange("changed", "O-12 rose to 14.2.", "o-12", "outcome")]
    )

    assert len(service.repo.list_briefings()) == 2
    execution_id = (service.get_scheduled_work(second.id).payload or {}).get("execution_id")
    assert service.get_latest_briefing().run_id == execution_id


def test_a_rerun_of_the_same_run_replaces_its_own_briefing():
    service = ODIService(InMemoryRepository())
    work = service.schedule_work(name="Nightly run", schedule_expression="0 0 * * *")

    service.complete_scheduled_work(work.id)
    service.complete_scheduled_work(
        work.id, changes=[RunChange("added", "A new quote.", "ev-9", "evidence")]
    )

    briefings = service.repo.list_briefings()
    assert len(briefings) == 1
    assert briefings[0].items[0].record_id == "ev-9"


def test_a_run_that_changed_nothing_stores_an_honest_empty_briefing():
    service = ODIService(InMemoryRepository())
    work = service.schedule_work(name="Quiet night", schedule_expression="0 0 * * *")

    briefing = service.complete_scheduled_work(work.id)

    assert briefing.items == ()
    assert not briefing.has_items
    execution_id = (service.get_scheduled_work(work.id).payload or {}).get("execution_id")
    assert service.get_latest_briefing().run_id == execution_id


def test_retries_reuse_the_execution_id_while_new_executions_get_fresh_ids():
    service = ODIService(InMemoryRepository())
    work = service.schedule_work(name="Nightly run", schedule_expression="0 0 * * *")

    first = service.complete_scheduled_work(work.id)
    first_execution_id = first.run_id
    assert first_execution_id == (service.get_scheduled_work(work.id).payload or {}).get(
        "execution_id"
    )

    # A retry of the same execution reuses the id: the briefing is replaced,
    # not duplicated, so only one briefing is stored for that run.
    second = service.complete_scheduled_work(
        work.id, changes=[RunChange("changed", "Retry.", "o-1", "outcome")]
    )
    assert second.run_id == first_execution_id
    assert len(service.repo.list_briefings()) == 1

    # A distinct execution gets a fresh id.
    work2 = service.schedule_work(name="Night two", schedule_expression="0 0 * * *")
    distinct = service.complete_scheduled_work(work2.id)
    assert distinct.run_id != first_execution_id
    assert distinct.run_id == (service.get_scheduled_work(work2.id).payload or {}).get(
        "execution_id"
    )
    assert len(service.repo.list_briefings()) == 2


def _fixed_now():
    from datetime import datetime, timezone

    return datetime(2026, 5, 1, 2, 0, 0, tzinfo=timezone.utc)


def test_run_records_success_and_resets_attempts():
    service = ODIService(InMemoryRepository())
    work = service.schedule_work(name="Morning brief", schedule_expression="0 2 * * *")

    def runner(_work):
        return "ok"

    ran = service.run_scheduled_work(work.id, runner, now=_fixed_now())

    assert ran.last_status == "ok"
    assert ran.attempts == 0
    assert ran.last_error is None
    assert ran.next_run_at is None
    assert ran.status == ScheduledWorkStatus.COMPLETED
    assert ran.last_run_at == _fixed_now().isoformat()


def test_failed_run_is_not_recorded_as_completed():
    service = ODIService(InMemoryRepository())
    work = service.schedule_work(name="Morning brief", schedule_expression="0 2 * * *")

    def runner(_work):
        raise RuntimeError("model unreachable")

    failed = service.run_scheduled_work(work.id, runner, now=_fixed_now())

    assert failed.last_status == "failed"
    assert failed.status != ScheduledWorkStatus.COMPLETED
    assert failed.attempts == 1
    assert failed.last_error == "RuntimeError: model unreachable"
    # First failure waits two minutes: 02:02 on the same day.
    assert failed.next_run_at == "2026-05-01T02:02:00+00:00"
    assert "retrying at 2026-05-01T02:02:00+00:00" in (failed.result_summary or "")
    assert "attempt 1 of 3" in (failed.result_summary or "")


def test_third_failure_stops_the_schedule():
    service = ODIService(InMemoryRepository())
    work = service.schedule_work(name="Morning brief", schedule_expression="0 2 * * *")

    def runner(_work):
        raise ValueError("boom")

    first = service.run_scheduled_work(work.id, runner, now=_fixed_now())
    assert first.attempts == 1
    assert first.next_run_at is not None

    second = service.run_scheduled_work(work.id, runner, now=_fixed_now())
    assert second.attempts == 2
    assert second.next_run_at == "2026-05-01T02:04:00+00:00"

    third = service.run_scheduled_work(work.id, runner, now=_fixed_now())
    assert third.attempts == 3
    assert third.next_run_at is None
    assert third.status == ScheduledWorkStatus.FAILED
    assert "needs attention" in (third.result_summary or "")

    # The fourth run is not scheduled, but the item is still listable.
    assert service.list_scheduled_work()[0].id == work.id


def test_retry_delay_is_capped():
    from agentic_odi_core.schedule import retry_delay_minutes

    assert retry_delay_minutes(1) == 2
    assert retry_delay_minutes(2) == 4
    assert retry_delay_minutes(10) == 30


def test_success_after_failures_resets_the_counter():
    service = ODIService(InMemoryRepository())
    work = service.schedule_work(name="Morning brief", schedule_expression="0 2 * * *")

    def failing(_work):
        raise RuntimeError("flaky")

    service.run_scheduled_work(work.id, failing, now=_fixed_now())
    service.run_scheduled_work(work.id, failing, now=_fixed_now())
    recovered = service.run_scheduled_work(work.id, lambda _w: "ok", now=_fixed_now())

    assert recovered.last_status == "ok"
    assert recovered.attempts == 0
    assert recovered.last_error is None
    assert recovered.next_run_at is None


def test_scheduled_work_fields_round_trip_through_sqlite(tmp_path):
    from agentic_odi_core.sqlite_repository import SQLiteRepository

    db_path = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path)
    service = ODIService(repo)
    work = service.schedule_work(name="Morning brief", schedule_expression="0 2 * * *")

    def failing(_work):
        raise RuntimeError("model unreachable")

    service.run_scheduled_work(work.id, failing, now=_fixed_now())

    # A fresh repository reads the same row back with the failure intact.
    reloaded = SQLiteRepository(db_path)
    stored = reloaded.get_scheduled_work(work.id)
    assert stored is not None
    assert stored.last_status == "failed"
    assert stored.attempts == 1
    assert stored.last_error == "RuntimeError: model unreachable"
    assert stored.next_run_at == "2026-05-01T02:02:00+00:00"

    # A payload written before the change replays with the additive defaults.
    # Writing the old row through `add_scheduled_work` would store the new
    # fields, so this appends the event a previous version actually wrote — with
    # the three fields absent — and reads it back from a fresh repository.
    legacy = ScheduledWork(name="Old row", schedule_expression="+1h")
    repo.store.append(
        "SCHEDULED_WORK_CREATED",
        legacy.model_dump(exclude={"last_status", "attempts", "last_error"}),
    )
    untouched = SQLiteRepository(db_path).get_scheduled_work(legacy.id)
    assert untouched is not None
    assert untouched.name == "Old row"
    assert untouched.schedule_expression == "+1h"
    assert untouched.last_status is None
    assert untouched.attempts == 0
    assert untouched.last_error is None
