"""Tests for the Living Studio's local memory store."""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator

import pytest
from agentic_odi_core.errors import SchemaVersionError
from agentic_odi_studio_api.studio.claims import (
    EVIDENCE_NO_LONGER_STORED,
    EvidenceIndex,
    EvidenceSnapshot,
    split_claims,
)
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


@pytest.mark.parametrize(
    "overrides",
    [
        {"importance": float("nan")},
        {"satisfaction": float("inf")},
        {"opportunity_score": float("nan")},
        {"opportunity_score": float("inf")},
    ],
)
def test_add_thesis_rejects_non_finite_scores(
    memory: StudioMemory, overrides: dict[str, float]
) -> None:
    kwargs: dict[str, object] = {
        "importance": 8.0,
        "satisfaction": 4.0,
        "opportunity_score": 12.0,
    }
    kwargs.update(overrides)

    with pytest.raises(MemoryError, match="finite"):
        memory.add_thesis("o-1", "j-1", "Bet on activation.", **kwargs)  # type: ignore[arg-type]


def test_add_thesis_still_clamps_finite_out_of_range_scores(
    memory: StudioMemory,
) -> None:
    thesis = memory.add_thesis(
        "o-1",
        "j-1",
        "Bet on activation.",
        importance=50.0,
        satisfaction=-3.0,
        opportunity_score=99.0,
    )

    assert thesis.importance == 10.0
    assert thesis.satisfaction == 1.0
    assert thesis.opportunity_score == 99.0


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


def test_clear_memory_also_forgets_brief_and_shares(memory: StudioMemory) -> None:
    conversation = memory.create_conversation()
    memory.set_preference("active_conversation_id", conversation.id)
    memory.save_brief({"product_name": "SecretProduct"})
    share = memory.create_share(
        token_hash="hash123",
        artifact_kind="brief",
        artifact_id="brief",
        expires_at="2999-01-01T00:00:00Z",
    )

    memory.clear_memory()

    assert memory.get_brief() is None
    assert memory.list_shares() == []
    assert memory.get_share_by_token_hash("hash123") is None
    assert memory.get_share(share.id) is None
    assert memory.get_preference("active_conversation_id") is None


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


def _store_a_cited_turn(store: StudioMemory) -> tuple[str, int]:
    conversation = store.create_conversation()
    index = EvidenceIndex()
    index.remember(EvidenceSnapshot("E-1", "Call with Acme", "Gong"))
    content = "Three accounts stalled. [[ev:E-1]]"
    turn_id = store.append_turn(conversation.id, "assistant", content, "m-1", None)
    store.add_citations(turn_id, split_claims(content, index))
    return conversation.id, turn_id


def test_a_cited_turn_reads_cited_while_its_evidence_exists(memory: StudioMemory) -> None:
    _, turn_id = _store_a_cited_turn(memory)

    [citation] = memory.citations_for_turn(turn_id, resolve=lambda _eid: object())

    assert citation.status == "cited"
    assert citation.reason is None


def test_a_cited_turn_reads_unavailable_when_its_evidence_is_gone(
    memory: StudioMemory,
) -> None:
    _, turn_id = _store_a_cited_turn(memory)

    [citation] = memory.citations_for_turn(turn_id, resolve=lambda _eid: None)

    assert citation.status == "unavailable"
    assert citation.reason == EVIDENCE_NO_LONGER_STORED
    # The snapshot is kept for forensics even though the record is gone.
    assert [snapshot.id for snapshot in citation.evidence] == ["E-1"]


def test_without_a_resolver_a_cited_turn_keeps_its_stored_status(
    memory: StudioMemory,
) -> None:
    _, turn_id = _store_a_cited_turn(memory)

    [citation] = memory.citations_for_turn(turn_id)

    assert citation.status == "cited"


def test_reclassifying_on_read_never_rewrites_the_stored_row(tmp_path) -> None:
    path = tmp_path / "studio.db"
    store = StudioMemory(str(path))
    try:
        _, turn_id = _store_a_cited_turn(store)
        store.citations_for_turn(turn_id, resolve=lambda _eid: None)
        store.citations_for_turn(turn_id, resolve=lambda _eid: None)
        with sqlite3.connect(path) as connection:
            row = connection.execute(
                "SELECT status, reason FROM turn_citations WHERE turn_id = ?",
                (turn_id,),
            ).fetchone()
    finally:
        store.close()

    assert row == ("cited", None)
