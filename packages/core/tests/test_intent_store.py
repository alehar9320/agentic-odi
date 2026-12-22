"""Tests for the append-only Intent Store."""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from pathlib import Path

import pytest
from agentic_odi_core.errors import ConflictError, StoreCorrupt, ValidationError
from agentic_odi_core.events import Event
from agentic_odi_core.intent_store import IntentStore


@pytest.fixture()
def store(tmp_path: Path) -> Iterator[IntentStore]:
    instance = IntentStore(str(tmp_path / "events.db"))
    try:
        yield instance
    finally:
        instance.close()


def _remote(
    event_id: str,
    server_seq: int | None,
    *,
    workspace_id: str = "local",
    event_type: str = "JOB_CREATED",
    payload: dict[str, object] | None = None,
) -> Event:
    return Event(
        id=0,
        event_id=event_id,
        workspace_id=workspace_id,
        device_id="remote",
        timestamp="2026-01-01T00:00:00+00:00",
        type=event_type,
        payload={"id": event_id} if payload is None else payload,
        server_seq=server_seq,
    )


def test_append_and_get_stream_return_events_in_order(tmp_path) -> None:
    store = IntentStore(str(tmp_path / "events.db"))
    try:
        store.append("JOB_CREATED", {"id": "job-1"})
        store.append("STEP_CREATED", {"id": "step-1", "job_id": "job-1"})

        stream = store.get_stream()
    finally:
        store.close()

    assert [event["type"] for event in stream] == ["JOB_CREATED", "STEP_CREATED"]
    assert [event["payload"] for event in stream] == [
        {"id": "job-1"},
        {"id": "step-1", "job_id": "job-1"},
    ]
    assert [event["id"] for event in stream] == [1, 2]
    assert all(event["timestamp"] for event in stream)


def test_clear_removes_every_event(tmp_path) -> None:
    store = IntentStore(str(tmp_path / "events.db"))
    try:
        store.append("JOB_CREATED", {"id": "job-1"})
        store.clear()
        assert store.get_stream() == []
    finally:
        store.close()


def test_get_stream_treats_blank_payload_as_empty_dict(tmp_path) -> None:
    store = IntentStore(str(tmp_path / "events.db"))
    try:
        store.conn.execute(
            "INSERT INTO events (timestamp, event_type, payload) VALUES (?, ?, ?)",
            ("2026-01-01T00:00:00", "LEGACY", ""),
        )
        store.conn.commit()

        assert store.get_stream()[0]["payload"] == {}
    finally:
        store.close()


def test_appending_the_same_event_id_twice_keeps_one_row(store: IntentStore) -> None:
    first = store.append("JOB_CREATED", {"id": "job-1"}, event_id="evt-1")
    second = store.append("JOB_CREATED", {"id": "job-1"}, event_id="evt-1")

    assert second["id"] == first["id"]
    assert [event["event_id"] for event in store.get_stream()] == ["evt-1"]


def test_an_event_id_from_another_workspace_is_a_conflict(store: IntentStore) -> None:
    store.append("JOB_CREATED", {"id": "job-1"}, event_id="evt-1", workspace_id="alpha")

    with pytest.raises(ConflictError):
        store.append("JOB_CREATED", {"id": "job-2"}, event_id="evt-1", workspace_id="beta")


def test_get_stream_scopes_to_one_workspace_and_resumes_after_an_id(store: IntentStore) -> None:
    first = store.append("JOB_CREATED", {"id": "job-1"}, workspace_id="local")
    store.append("JOB_CREATED", {"id": "job-2"}, workspace_id="alpha")
    second = store.append("STEP_CREATED", {"id": "step-1"}, workspace_id="local")

    local = store.get_stream(workspace_id="local")
    resumed = store.get_stream(workspace_id="local", after_id=first["id"])

    assert [event["id"] for event in local] == [first["id"], second["id"]]
    assert [event["id"] for event in resumed] == [second["id"]]


def test_unsynced_only_excludes_events_that_already_have_a_server_sequence(
    store: IntentStore,
) -> None:
    pending = store.append("JOB_CREATED", {"id": "job-1"}, event_id="evt-1")
    store.append("JOB_CREATED", {"id": "job-2"}, event_id="evt-2")
    store.mark_synced({"evt-2": 7})

    unsynced = store.get_stream(unsynced_only=True)

    assert [event["event_id"] for event in unsynced] == ["evt-1"]
    assert unsynced[0]["id"] == pending["id"]


def test_after_server_seq_skips_unsynced_rows_and_the_boundary(store: IntentStore) -> None:
    store.append("JOB_CREATED", {"id": "job-1"}, event_id="evt-1")
    store.append("JOB_CREATED", {"id": "job-2"}, event_id="evt-2")
    store.mark_synced({"evt-2": 3})

    assert [event["event_id"] for event in store.get_stream(after_server_seq=2)] == ["evt-2"]
    assert store.get_stream(after_server_seq=3) == []


def test_get_stream_refuses_contradictory_unsynced_and_after_seq(store: IntentStore) -> None:
    store.append("JOB_CREATED", {"id": "job-1"}, event_id="evt-1")
    store.append("JOB_CREATED", {"id": "job-2"}, event_id="evt-2")
    store.mark_synced({"evt-2": 5})

    with pytest.raises(ValueError, match="unsynced_only"):
        store.get_stream(unsynced_only=True, after_server_seq=1)

    # The falsy default still combines: after_server_seq=0 adds no clause.
    assert [
        event["event_id"] for event in store.get_stream(unsynced_only=True, after_server_seq=0)
    ] == ["evt-1"]


@pytest.mark.parametrize("kwargs", [{"after_server_seq": -1}, {"after_id": -1}])
def test_get_stream_refuses_negative_cursors(store: IntentStore, kwargs: dict) -> None:
    store.append("JOB_CREATED", {"id": "job-1"}, event_id="evt-1")

    with pytest.raises(ValueError, match="non-negative"):
        store.get_stream(**kwargs)


def test_replay_order_sorts_synced_events_by_sequence_then_unsynced_by_append(
    store: IntentStore,
) -> None:
    store.append("JOB_CREATED", {"id": "local-1"}, event_id="evt-1")
    store.append("JOB_CREATED", {"id": "local-2"}, event_id="evt-2")
    store.insert_remote([_remote("evt-r", 1)])
    store.mark_synced({"evt-1": 2, "evt-2": 3})
    store.append("JOB_CREATED", {"id": "local-3"}, event_id="evt-3")

    assert [event["event_id"] for event in store.get_stream()] == [
        "evt-1",
        "evt-2",
        "evt-r",
        "evt-3",
    ]
    assert [event["event_id"] for event in store.get_stream(replay_order=True)] == [
        "evt-r",
        "evt-1",
        "evt-2",
        "evt-3",
    ]


def test_insert_remote_advances_the_matching_local_event(store: IntentStore) -> None:
    local = store.append("JOB_CREATED", {"id": "job-1"}, event_id="evt-1")

    store.insert_remote([_remote("evt-1", 4), _remote("evt-2", 5)])

    events = {event["event_id"]: event for event in store.get_stream()}
    assert sorted(events) == ["evt-1", "evt-2"]
    assert events["evt-1"]["id"] == local["id"]
    assert events["evt-1"]["server_seq"] == 4
    assert events["evt-2"]["server_seq"] == 5
    assert store.pending_count("local") == 0


def test_insert_remote_counts_only_newly_inserted_rows(store: IntentStore) -> None:
    batch = [_remote("evt-a", 1), _remote("evt-b", 2)]
    assert store.insert_remote(batch) == 2
    assert store.insert_remote(batch) == 0
    assert store.insert_remote([_remote("evt-c", 3), _remote("evt-a", 1)]) == 1
    assert [event["event_id"] for event in store.get_stream()] == ["evt-a", "evt-b", "evt-c"]


def test_insert_remote_rejects_an_event_id_owned_by_another_workspace(
    store: IntentStore,
) -> None:
    store.insert_remote([_remote("evt-a", 1)])
    with pytest.raises(ConflictError):
        store.insert_remote([_remote("evt-new", 2), _remote("evt-a", 3, workspace_id="other")])
    # The whole batch rolls back: evt-new was not imported either.
    assert [event["event_id"] for event in store.get_stream()] == ["evt-a"]


def test_insert_remote_rejects_a_divergent_server_seq(store: IntentStore) -> None:
    store.insert_remote([_remote("evt-a", 1)])
    with pytest.raises(ConflictError):
        store.insert_remote([_remote("evt-a", 9)])
    assert store.get_stream()[0]["server_seq"] == 1


def test_insert_remote_rejects_a_divergent_payload_on_synced_event(store: IntentStore) -> None:
    store.insert_remote([_remote("evt-a", 1, payload={"id": "job-1"})])
    with pytest.raises(ConflictError, match="different content"):
        store.insert_remote([_remote("evt-new", 2), _remote("evt-a", 1, payload={"id": "job-2"})])
    stream = store.get_stream()
    assert [event["event_id"] for event in stream] == ["evt-a"]
    assert stream[0]["payload"] == {"id": "job-1"}


def test_insert_remote_rejects_a_divergent_event_type_on_synced_event(store: IntentStore) -> None:
    store.insert_remote([_remote("evt-a", 1, event_type="JOB_CREATED")])
    with pytest.raises(ConflictError, match="different content"):
        store.insert_remote([_remote("evt-a", 1, event_type="STEP_CREATED")])
    assert store.get_stream()[0]["type"] == "JOB_CREATED"


def test_insert_remote_inside_write_transaction_rolls_back_savepoint_only(
    store: IntentStore,
) -> None:
    store.insert_remote([_remote("evt-a", 1)])
    with store.write_transaction():
        store.append("JOB_CREATED", {"id": "local-1"}, event_id="evt-local")
        with pytest.raises(ConflictError):
            store.insert_remote([_remote("evt-new", 2), _remote("evt-a", 9)])
    assert [event["event_id"] for event in store.get_stream()] == ["evt-a", "evt-local"]


def test_mark_synced_counts_only_rows_that_were_pending(store: IntentStore) -> None:
    store.append("JOB_CREATED", {"id": "job-1"}, event_id="evt-1")
    store.append("JOB_CREATED", {"id": "job-2"}, event_id="evt-2")

    assert store.mark_synced({"evt-1": 10, "evt-2": 11, "missing": 12}) == 2
    assert store.mark_synced({"evt-1": 20}) == 0
    assert [event["server_seq"] for event in store.get_stream()] == [10, 11]


def test_mark_synced_refuses_a_duplicate_server_seq_in_one_call(store: IntentStore) -> None:
    store.append("JOB_CREATED", {"id": "job-1"}, event_id="evt-1")
    store.append("JOB_CREATED", {"id": "job-2"}, event_id="evt-2")

    with pytest.raises(ConflictError, match="duplicate"):
        store.mark_synced({"evt-1": 7, "evt-2": 7})

    assert [event["server_seq"] for event in store.get_stream()] == [None, None]


def test_mark_synced_refuses_a_seq_already_held_by_another_event(store: IntentStore) -> None:
    store.append("JOB_CREATED", {"id": "job-1"}, event_id="evt-1")
    store.append("JOB_CREATED", {"id": "job-2"}, event_id="evt-2")
    store.append("JOB_CREATED", {"id": "job-3"}, event_id="evt-3")
    store.mark_synced({"evt-1": 7})

    with pytest.raises(ConflictError, match="already"):
        store.mark_synced({"evt-2": 8, "evt-3": 7})

    assert store.pending_count("local") == 2


def test_mark_synced_allows_the_same_server_seq_in_different_workspaces(store: IntentStore) -> None:
    store.append("JOB_CREATED", {"id": "job-1"}, event_id="evt-a", workspace_id="alpha")
    store.append("JOB_CREATED", {"id": "job-2"}, event_id="evt-b", workspace_id="beta")
    store.mark_synced({"evt-a": 7})

    assert store.mark_synced({"evt-b": 7}) == 1
    assert store.max_server_seq("alpha") == 7
    assert store.max_server_seq("beta") == 7


@pytest.mark.parametrize("seq", [0, -1, True, 2.5])
def test_mark_synced_refuses_invalid_server_seqs(store: IntentStore, seq) -> None:
    store.append("JOB_CREATED", {"id": "job-1"}, event_id="evt-1")

    with pytest.raises(ValueError, match="positive"):
        store.mark_synced({"evt-1": seq})

    assert store.pending_count("local") == 1


def test_the_sync_cursor_round_trips_and_the_last_write_wins(store: IntentStore) -> None:
    assert store.get_cursor("local") == 0

    store.set_cursor("local", "https://one.example", 4)
    assert store.get_cursor("local") == 4

    store.set_cursor("local", "https://two.example", 9)
    assert store.get_cursor("local") == 9
    assert store.get_cursor("other") == 0


def test_the_cursor_cannot_regress_for_the_same_remote(store: IntentStore) -> None:
    store.set_cursor("local", "https://remote.example", 10)

    with pytest.raises(ValueError, match="backwards"):
        store.set_cursor("local", "https://remote.example", 3)

    assert store.get_cursor("local") == 10


@pytest.mark.parametrize("seq", [-5, True, 2.5])
def test_the_cursor_refuses_invalid_seqs(store: IntentStore, seq) -> None:
    with pytest.raises(ValueError, match="non-negative"):
        store.set_cursor("local", "https://remote.example", seq)

    assert store.get_cursor("local") == 0


def test_switching_remotes_may_reset_the_cursor(store: IntentStore) -> None:
    store.set_cursor("local", "https://one.example", 9)
    store.set_cursor("local", "https://two.example", 4)

    assert store.get_cursor("local") == 4


def test_retag_workspace_moves_events_and_forgets_the_old_cursor(store: IntentStore) -> None:
    store.append("JOB_CREATED", {"id": "job-1"}, event_id="evt-1", workspace_id="alpha")
    store.set_cursor("alpha", "https://remote.example", 6)

    moved = store.retag_workspace("alpha", "beta")

    assert moved == 1
    assert store.get_stream(workspace_id="alpha") == []
    assert [event["event_id"] for event in store.get_stream(workspace_id="beta")] == ["evt-1"]
    assert store.get_cursor("alpha") == 0


def test_max_server_seq_and_pending_count_are_scoped_per_workspace(store: IntentStore) -> None:
    store.insert_remote(
        [
            _remote("evt-a", 3, workspace_id="alpha"),
            _remote("evt-b", 8, workspace_id="alpha"),
        ]
    )
    store.append("JOB_CREATED", {"id": "job-1"}, event_id="evt-l", workspace_id="local")

    assert store.max_server_seq("alpha") == 8
    assert store.max_server_seq("local") == 0
    assert store.pending_count("alpha") == 0
    assert store.pending_count("local") == 1


def test_clear_with_a_workspace_keeps_the_other_workspace_and_its_cursor(
    store: IntentStore,
) -> None:
    store.append("JOB_CREATED", {"id": "job-1"}, event_id="evt-1", workspace_id="alpha")
    store.append("JOB_CREATED", {"id": "job-2"}, event_id="evt-2", workspace_id="local")
    store.set_cursor("alpha", "https://remote.example", 5)
    store.set_cursor("local", "https://remote.example", 7)

    store.clear(workspace_id="alpha")

    assert store.get_stream(workspace_id="alpha") == []
    assert store.get_cursor("alpha") == 0
    assert [event["event_id"] for event in store.get_stream(workspace_id="local")] == ["evt-2"]
    assert store.get_cursor("local") == 7


def test_a_failed_write_transaction_leaves_no_open_transaction(store: IntentStore) -> None:
    with pytest.raises(RuntimeError):
        with store.write_transaction():
            raise RuntimeError("the read-check sequence failed")

    assert store.conn.in_transaction is False
    assert store.append("JOB_CREATED", {"id": "job-1"})["event_id"]


def test_close_is_idempotent_and_a_late_checkpoint_is_safe(tmp_path: Path) -> None:
    instance = IntentStore(str(tmp_path / "events.db"))

    instance.close()
    instance.close()
    instance.checkpoint("PASSIVE")


def test_a_second_append_inside_a_transaction_does_not_commit_the_first(store: IntentStore) -> None:
    with pytest.raises(RuntimeError):
        with store.write_transaction():
            store.append("JOB_CREATED", {"id": "job-1"})
            store.append("JOB_CREATED", {"id": "job-2"})
            raise RuntimeError("the second row failed validation")

    assert list(store.get_stream()) == []


def test_nested_write_transactions_commit_once_at_the_outermost_block(store: IntentStore) -> None:
    with store.write_transaction():
        store.append("JOB_CREATED", {"id": "job-1"})
        with store.write_transaction():
            store.append("JOB_CREATED", {"id": "job-2"})
        store.append("JOB_CREATED", {"id": "job-3"})

    assert len(list(store.get_stream())) == 3


def test_an_inner_transaction_failure_rolls_back_the_outer_block(store: IntentStore) -> None:
    with pytest.raises(RuntimeError):
        with store.write_transaction():
            store.append("JOB_CREATED", {"id": "job-1"})
            with store.write_transaction():
                store.append("JOB_CREATED", {"id": "job-2"})
                raise RuntimeError("the nested write failed")

    assert list(store.get_stream()) == []
    assert store.append("JOB_CREATED", {"id": "job-3"})["event_id"]


def test_failed_outer_commit_rolls_back_and_leaves_store_usable(store: IntentStore) -> None:
    deny_next_commit = True

    def deny_commit(
        action: int,
        param1: str | None,
        param2: str | None,
        db_name: str | None,
        trigger: str | None,
    ) -> int:
        if deny_next_commit and action == sqlite3.SQLITE_TRANSACTION and param1 == "COMMIT":
            return sqlite3.SQLITE_DENY
        return sqlite3.SQLITE_OK

    store.conn.set_authorizer(deny_commit)
    try:
        with pytest.raises(sqlite3.DatabaseError):
            with store.write_transaction():
                store.append("JOB_CREATED", {"id": "job-1"})
    finally:
        deny_next_commit = False

    assert store.conn.in_transaction is False
    assert list(store.get_stream()) == []
    assert store.append("JOB_CREATED", {"id": "job-2"})["event_id"]


def test_clear_inside_write_transaction_rolls_back_and_defers_checkpoint(
    store: IntentStore,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store.append("JOB_CREATED", {"id": "job-1"})
    checkpoints: list[tuple[str, bool]] = []
    original_checkpoint = store.checkpoint

    def spy_checkpoint(mode: str = "TRUNCATE") -> None:
        checkpoints.append((mode, store.conn.in_transaction))
        original_checkpoint(mode)

    monkeypatch.setattr(store, "checkpoint", spy_checkpoint)

    with pytest.raises(RuntimeError):
        with store.write_transaction():
            store.clear()
            assert list(store.get_stream()) == []
            raise RuntimeError("abort clear")

    assert checkpoints == []
    assert [event["payload"]["id"] for event in store.get_stream()] == ["job-1"]

    with store.write_transaction():
        store.clear()
        assert checkpoints == []

    assert checkpoints == [("PASSIVE", False)]
    assert list(store.get_stream()) == []

    store.append("JOB_CREATED", {"id": "job-2"})
    store.clear()
    assert checkpoints == [("PASSIVE", False), ("PASSIVE", False)]
    assert list(store.get_stream()) == []


def test_a_corrupt_payload_raises_store_corrupt(store: IntentStore) -> None:
    appended = store.append("JOB_CREATED", {"id": "job-1"}, event_id="evt-1")
    with store.conn:
        store.conn.execute("UPDATE events SET payload = 'not json' WHERE event_id = 'evt-1'")

    with pytest.raises(StoreCorrupt) as raised:
        store.get_stream()

    assert raised.value.path.endswith("events.db")
    assert raised.value.problems
    assert f"event {appended['id']}" in raised.value.problems[0]
    assert "payload" in raised.value.problems[0]


def test_a_non_object_payload_raises_store_corrupt(store: IntentStore) -> None:
    appended = store.append("JOB_CREATED", {"id": "job-1"}, event_id="evt-2")
    with store.conn:
        store.conn.execute("UPDATE events SET payload = '[1, 2]' WHERE event_id = 'evt-2'")

    with pytest.raises(StoreCorrupt) as raised:
        store.get_stream()

    assert raised.value.path.endswith("events.db")
    assert raised.value.problems
    assert f"event {appended['id']}" in raised.value.problems[0]
    assert "JSON object" in raised.value.problems[0]


def test_blank_db_path_is_refused() -> None:
    with pytest.raises(ValidationError, match="blank"):
        IntentStore("")
