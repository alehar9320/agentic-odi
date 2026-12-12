"""Tests for the Living Studio's local memory store."""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator

import pytest
from agentic_odi_core.errors import SchemaVersionError
from agentic_odi_studio_api.studio.memory import (
    OBSERVATION_KINDS,
    STUDIO_MIGRATIONS,
    ConversationNotFoundError,
    MemoryError,
    ObservationNotFoundError,
    StudioMemory,
    default_db_path,
)


@pytest.fixture()
def memory() -> Iterator[StudioMemory]:
    store = StudioMemory(":memory:")
    yield store
    store.close()


def test_create_conversation_starts_untitled(memory: StudioMemory) -> None:
    conversation = memory.create_conversation()
    assert conversation.id
    assert conversation.title == ""
    assert memory.latest_conversation() == conversation


def test_studio_memory_refuses_a_future_schema_version(tmp_path) -> None:
    path = tmp_path / "studio.db"
    conn = sqlite3.connect(str(path))
    conn.execute("PRAGMA user_version = 999")
    conn.execute("CREATE TABLE future_only (x)")
    conn.commit()
    conn.close()

    with pytest.raises(SchemaVersionError, match="newer build"):
        StudioMemory(path)

    conn = sqlite3.connect(str(path))
    try:
        assert conn.execute("PRAGMA user_version").fetchone()[0] == 999
        tables = [
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
            )
        ]
    finally:
        conn.close()
    assert tables == ["future_only"]


def test_first_user_turn_names_the_conversation(memory: StudioMemory) -> None:
    conversation = memory.create_conversation()
    memory.append_turn(conversation.id, "user", "  I own activation for self-serve trials  ")
    memory.append_turn(conversation.id, "assistant", "Tell me where it breaks.")

    latest = memory.latest_conversation()
    assert latest is not None
    assert latest.id == conversation.id
    assert latest.title == "I own activation for self-serve trials"


def test_assistant_turn_does_not_replace_the_title(memory: StudioMemory) -> None:
    conversation = memory.create_conversation()
    memory.append_turn(conversation.id, "user", "First message")
    memory.append_turn(conversation.id, "assistant", "Reply")
    latest = memory.latest_conversation()
    assert latest is not None
    assert latest.title == "First message"


def test_turns_round_trip_in_order(memory: StudioMemory) -> None:
    conversation = memory.create_conversation()
    memory.append_turn(conversation.id, "user", "one")
    memory.append_turn(conversation.id, "assistant", "two")

    turns = memory.list_turns(conversation.id)
    assert [turn.role for turn in turns] == ["user", "assistant"]
    assert [turn.content for turn in turns] == ["one", "two"]


def test_appending_the_same_message_id_twice_is_a_retry_not_a_second_turn(
    memory: StudioMemory,
) -> None:
    conversation = memory.create_conversation()

    first = memory.append_turn(conversation.id, "user", "Hello there", message_id="msg-1")
    retry = memory.append_turn(conversation.id, "user", "Hello there", message_id="msg-1")

    assert retry == first
    turns = memory.list_turns(conversation.id)
    assert [(turn.role, turn.content, turn.message_id) for turn in turns] == [
        ("user", "Hello there", "msg-1")
    ]


def test_append_turn_first_write_wins_for_a_reused_message_id(
    memory: StudioMemory,
) -> None:
    conversation = memory.create_conversation()
    first = memory.append_turn(conversation.id, "user", "Original", message_id="msg-1")

    retry = memory.append_turn(conversation.id, "user", "Changed", message_id="msg-1")

    assert retry == first
    assert [turn.content for turn in memory.list_turns(conversation.id)] == ["Original"]


def test_distinct_and_anonymous_message_ids_still_append(
    memory: StudioMemory,
) -> None:
    conversation = memory.create_conversation()
    memory.append_turn(conversation.id, "user", "one", message_id="msg-1")
    memory.append_turn(conversation.id, "user", "two", message_id="msg-2")
    memory.append_turn(conversation.id, "user", "three")
    memory.append_turn(conversation.id, "user", "four")

    assert [turn.content for turn in memory.list_turns(conversation.id)] == [
        "one",
        "two",
        "three",
        "four",
    ]


def test_unknown_conversation_is_rejected(memory: StudioMemory) -> None:
    with pytest.raises(ConversationNotFoundError):
        memory.append_turn("missing", "user", "hello")
    with pytest.raises(ConversationNotFoundError):
        memory.list_turns("missing")


def test_add_observation_defaults_to_suggested(memory: StudioMemory) -> None:
    observation = memory.add_observation("career", "Wants to be known for activation.")
    assert observation.status == "suggested"
    assert observation.confidence == 0.5
    assert observation.data == {}
    assert memory.list_observations() == [observation]


def test_observation_kinds_are_validated(memory: StudioMemory) -> None:
    with pytest.raises(ValueError):
        memory.add_observation("nonsense", "text")
    assert "career" in OBSERVATION_KINDS


def test_observation_text_must_be_present(memory: StudioMemory) -> None:
    with pytest.raises(ValueError):
        memory.add_observation("career", "   ")


def test_observations_round_trip_data(memory: StudioMemory) -> None:
    observation = memory.add_observation(
        "opportunity", "Activation is stuck.", data={"job_id": "job-1"}, confidence=0.8
    )
    stored = memory.list_observations()[0]
    assert stored.id == observation.id
    assert stored.data == {"job_id": "job-1"}
    assert stored.confidence == 0.8


def test_dismissed_observations_are_hidden_by_default(memory: StudioMemory) -> None:
    keep = memory.add_observation("business", "Growth is the mandate.")
    drop = memory.add_observation("business", "A wrong guess.")
    memory.update_observation(drop.id, status="dismissed")

    assert [item.id for item in memory.list_observations()] == [keep.id]
    assert len(memory.list_observations(include_dismissed=True)) == 2


def test_update_observation_fields(memory: StudioMemory) -> None:
    observation = memory.add_observation("constraint", "Approval is slow.")
    updated = memory.update_observation(
        observation.id, text="Legal review is slow.", status="confirmed", confidence=0.9
    )
    assert updated.text == "Legal review is slow."
    assert updated.status == "confirmed"
    assert updated.confidence == 0.9


def test_update_observation_text_onto_an_active_duplicate_is_rejected(
    memory: StudioMemory,
) -> None:
    memory.add_observation("career", "Owns activation.", subject_type="outcome", subject_id="O-12")
    other = memory.add_observation(
        "career", "Drives activation.", subject_type="outcome", subject_id="O-12"
    )

    with pytest.raises(MemoryError, match="already states"):
        memory.update_observation(other.id, text="Owns activation.")

    assert [item.text for item in memory.list_observations()] == [
        "Owns activation.",
        "Drives activation.",
    ]


def test_update_observation_text_onto_a_dismissed_row_is_allowed(
    memory: StudioMemory,
) -> None:
    dismissed = memory.add_observation(
        "career", "Owns activation.", subject_type="outcome", subject_id="O-12"
    )
    memory.update_observation(dismissed.id, status="dismissed")
    other = memory.add_observation(
        "career", "Drives activation.", subject_type="outcome", subject_id="O-12"
    )

    updated = memory.update_observation(other.id, text="Owns activation.")

    assert updated.text == "Owns activation."
    assert [item.id for item in memory.list_observations()] == [other.id]


def test_update_observation_same_text_resubmission_is_allowed(memory: StudioMemory) -> None:
    observation = memory.add_observation("career", "Owns activation.")

    updated = memory.update_observation(observation.id, text="Owns activation.", confidence=0.9)

    assert updated.confidence == 0.9


def test_update_unknown_observation_is_rejected(memory: StudioMemory) -> None:
    with pytest.raises(ObservationNotFoundError):
        memory.update_observation("missing", status="confirmed")


def test_delete_observation(memory: StudioMemory) -> None:
    observation = memory.add_observation("preference", "Prefers short updates.")
    memory.delete_observation(observation.id)
    assert memory.list_observations() == []
    with pytest.raises(ObservationNotFoundError):
        memory.delete_observation(observation.id)


def test_memory_context_marks_status(memory: StudioMemory) -> None:
    memory.add_observation("career", "Owns activation.", status="confirmed")
    memory.add_observation("constraint", "Legal review is slow.")
    memory.add_observation("business", "Ignore this.", status="dismissed")

    context = memory.memory_context()
    assert "Owns activation." in context
    assert "Legal review is slow." in context
    assert "Ignore this." not in context
    assert "confirmed" in context


def test_memory_context_caps_suggestions(memory: StudioMemory) -> None:
    memory.add_observation("career", "confirmed fact", status="confirmed")
    for index in range(15):
        memory.add_observation("evidence", f"suggestion {index}")

    context = memory.memory_context()
    assert "confirmed fact" in context
    assert "suggestion 14" not in context


def test_clear_memory_removes_conversations_and_observations(memory: StudioMemory) -> None:
    conversation = memory.create_conversation()
    memory.append_turn(conversation.id, "user", "hello")
    memory.add_observation("career", "Owns activation.")

    memory.clear_memory()

    assert memory.latest_conversation() is None
    assert memory.list_observations() == []
    with pytest.raises(ConversationNotFoundError):
        memory.list_turns(conversation.id)


def test_default_db_path_prefers_environment(tmp_path, monkeypatch) -> None:
    target = tmp_path / "studio.db"
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_DB", str(target))
    assert default_db_path() == target


def test_default_db_path_falls_back_to_home(monkeypatch) -> None:
    monkeypatch.delenv("AGENTIC_ODI_STUDIO_DB", raising=False)
    assert default_db_path().name == "studio.db"
    assert default_db_path().parent.name == ".agentic-odi"


def test_observation_subject_round_trips(memory: StudioMemory) -> None:
    observation = memory.add_observation(
        "opportunity",
        "Activation is stuck.",
        subject_type="outcome",
        subject_id="O-12",
    )
    assert observation.subject_type == "outcome"
    assert observation.subject_id == "O-12"
    stored = memory.list_observations()[0]
    assert (stored.subject_type, stored.subject_id) == ("outcome", "O-12")


def test_observation_without_a_subject_is_legal(memory: StudioMemory) -> None:
    observation = memory.add_observation("career", "Owns activation.")
    assert observation.subject_type is None
    assert observation.subject_id is None
    assert memory.list_observations()[0].subject_type is None


def test_unknown_subject_type_is_rejected(memory: StudioMemory) -> None:
    with pytest.raises(ValueError):
        memory.add_observation(
            "opportunity", "Activation is stuck.", subject_type="planet", subject_id="O-12"
        )


def test_subject_type_requires_an_id(memory: StudioMemory) -> None:
    with pytest.raises(ValueError):
        memory.add_observation(
            "opportunity", "Activation is stuck.", subject_type="outcome", subject_id="  "
        )
    with pytest.raises(ValueError):
        memory.add_observation("opportunity", "Activation is stuck.", subject_type="outcome")


def test_subject_id_requires_a_type(memory: StudioMemory) -> None:
    with pytest.raises(ValueError):
        memory.add_observation("opportunity", "Activation is stuck.", subject_id="O-12")


def test_repeating_an_observation_updates_instead_of_duplicating(
    memory: StudioMemory,
) -> None:
    first = memory.add_observation(
        "opportunity",
        "Activation is stuck.",
        confidence=0.4,
        subject_type="outcome",
        subject_id="O-12",
    )
    second = memory.add_observation(
        "opportunity",
        "Activation is stuck.",
        confidence=0.9,
        subject_type="outcome",
        subject_id="O-12",
    )

    assert second.id == first.id
    rows = memory.list_observations()
    assert len(rows) == 1
    assert rows[0].confidence == 0.9


def test_re_adding_a_dismissed_observation_creates_a_fresh_row(
    memory: StudioMemory,
) -> None:
    first = memory.add_observation("constraint", "Legal review is slow.", confidence=0.4)
    memory.update_observation(first.id, status="dismissed")

    again = memory.add_observation("preference", "Legal review is slow.", confidence=0.95)

    assert again.id != first.id
    assert again.kind == "preference"
    assert again.status == "suggested"
    assert again.confidence == 0.95
    assert [item.id for item in memory.list_observations()] == [again.id]
    all_rows = memory.list_observations(include_dismissed=True)
    assert len(all_rows) == 2
    assert {item.status for item in all_rows} == {"dismissed", "suggested"}


def test_dismiss_readd_cycles_and_active_dedupe_still_holds(
    memory: StudioMemory,
) -> None:
    first = memory.add_observation("career", "Owns activation.")
    memory.update_observation(first.id, status="dismissed")
    second = memory.add_observation("career", "Owns activation.")
    assert second.id != first.id

    # While the new row is active, repeats still dedupe onto it.
    repeat = memory.add_observation("career", "Owns activation.", confidence=0.9)
    assert repeat.id == second.id

    memory.update_observation(second.id, status="dismissed")
    third = memory.add_observation("career", "Owns activation.")
    assert third.id != second.id
    assert [item.id for item in memory.list_observations()] == [third.id]


def test_the_same_text_on_a_different_subject_is_a_new_row(
    memory: StudioMemory,
) -> None:
    memory.add_observation(
        "opportunity", "Activation is stuck.", subject_type="outcome", subject_id="O-12"
    )
    other = memory.add_observation(
        "opportunity", "Activation is stuck.", subject_type="outcome", subject_id="O-13"
    )
    assert len(memory.list_observations()) == 2
    assert other.id


def test_observations_can_be_filtered_by_subject(memory: StudioMemory) -> None:
    memory.add_observation(
        "opportunity", "Activation is stuck.", subject_type="outcome", subject_id="O-12"
    )
    memory.add_observation(
        "opportunity", "Retention is stuck.", subject_type="outcome", subject_id="O-13"
    )
    memory.add_observation("career", "Owns activation.")

    found = memory.list_observations(subject_type="outcome", subject_id="O-12")
    assert [item.text for item in found] == ["Activation is stuck."]


def test_a_database_without_the_subject_columns_migrates_in_place(tmp_path) -> None:
    path = tmp_path / "studio.db"
    connection = sqlite3.connect(str(path))
    connection.executescript(
        """
        CREATE TABLE observations (
            id TEXT PRIMARY KEY,
            kind TEXT NOT NULL,
            text TEXT NOT NULL,
            data TEXT NOT NULL DEFAULT '{}',
            status TEXT NOT NULL DEFAULT 'suggested',
            confidence REAL NOT NULL DEFAULT 0.5,
            source_turn INTEGER,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        """
    )
    connection.execute(
        "INSERT INTO observations (id, kind, text, status, confidence, created_at, updated_at) "
        "VALUES ('old-1', 'career', 'Owns activation.', 'confirmed', 0.9, '2026-01-01', '2026-01-01')"
    )
    connection.commit()
    connection.close()

    store = StudioMemory(str(path))
    try:
        rows = store.list_observations()
        assert len(rows) == 1
        assert rows[0].id == "old-1"
        assert rows[0].subject_type is None
        assert rows[0].subject_id is None
    finally:
        store.close()


def test_studio_memory_records_its_schema_version_and_reopens_as_a_no_op(tmp_path) -> None:
    from agentic_odi_core.migrations import current_version

    path = tmp_path / "studio.db"
    store = StudioMemory(str(path))
    store.close()

    connection = sqlite3.connect(str(path))
    try:
        version = current_version(connection)
    finally:
        connection.close()
    assert version == max(step.version for step in STUDIO_MIGRATIONS)

    reopened = StudioMemory(str(path))
    try:
        assert reopened.list_observations() == []
    finally:
        reopened.close()

    check = sqlite3.connect(str(path))
    try:
        assert current_version(check) == version
    finally:
        check.close()


def test_memory_context_names_a_subject_only_when_one_exists(
    memory: StudioMemory,
) -> None:
    memory.add_observation(
        "opportunity",
        "Activation is stuck.",
        status="confirmed",
        subject_type="outcome",
        subject_id="O-12",
    )
    memory.add_observation("career", "Owns activation.", status="confirmed")

    context = memory.memory_context()
    assert "[outcome O-12] Activation is stuck." in context
    assert "[career] Owns activation." in context


def test_a_file_backed_store_is_configured_for_concurrent_writers(tmp_path) -> None:
    store = StudioMemory(str(tmp_path / "studio.db"))
    try:
        connection = store._connection
        assert connection.execute("PRAGMA journal_mode").fetchone()[0].lower() == "wal"
        assert connection.execute("PRAGMA busy_timeout").fetchone()[0] == 5000
        assert connection.execute("PRAGMA foreign_keys").fetchone()[0] == 1
    finally:
        store.close()
