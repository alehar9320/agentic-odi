"""Conversations keep a branch tree, and old rows still open."""

from __future__ import annotations

import sqlite3

import pytest
from agentic_odi_core import Evidence, InMemoryRepository
from agentic_odi_studio_api.app import create_app
from agentic_odi_studio_api.studio.claims import (
    EvidenceIndex,
    EvidenceSnapshot,
    split_claims,
)
from agentic_odi_studio_api.studio.memory import (
    MAX_CONVERSATIONS,
    ConversationNotFoundError,
    MemoryError,
    StudioMemory,
    Turn,
)
from fastapi.testclient import TestClient


def _memory() -> StudioMemory:
    return StudioMemory(":memory:")


def test_turns_keep_the_client_message_ids() -> None:
    memory = _memory()
    conversation = memory.create_conversation()

    memory.append_turn(conversation.id, "user", "list jobs", "m-1", None)
    memory.append_turn(conversation.id, "assistant", "here they are", "m-2", "m-1")

    turns = memory.list_turns(conversation.id)
    assert [(turn.message_id, turn.parent_id) for turn in turns] == [
        ("m-1", None),
        ("m-2", "m-1"),
    ]
    assert memory.get_conversation(conversation.id).head_id == "m-2"  # type: ignore[union-attr]


def test_a_second_answer_to_the_same_question_is_a_sibling() -> None:
    memory = _memory()
    conversation = memory.create_conversation()

    memory.append_turn(conversation.id, "user", "list jobs", "m-1", None)
    memory.append_turn(conversation.id, "assistant", "first", "m-2", "m-1")
    memory.append_turn(conversation.id, "assistant", "second", "m-3", "m-1")

    parents = {
        turn.message_id: turn.parent_id for turn in memory.conversation_tree(conversation.id)
    }
    assert parents == {"m-1": None, "m-2": "m-1", "m-3": "m-1"}

    memory.set_head(conversation.id, "m-2")
    assert memory.get_conversation(conversation.id).head_id == "m-2"  # type: ignore[union-attr]


def test_legacy_rows_are_read_as_a_linear_chain(tmp_path) -> None:
    path = tmp_path / "studio.db"
    connection = sqlite3.connect(path)
    connection.executescript(
        """
        CREATE TABLE conversations (
            id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE TABLE turns (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            conversation_id TEXT NOT NULL, role TEXT NOT NULL,
            content TEXT NOT NULL, created_at TEXT NOT NULL
        );
        INSERT INTO conversations VALUES ('c1', 'Old', 'now', 'now');
        INSERT INTO turns (conversation_id, role, content, created_at)
            VALUES ('c1', 'user', 'hello', 'now');
        INSERT INTO turns (conversation_id, role, content, created_at)
            VALUES ('c1', 'assistant', 'hi', 'now');
        """
    )
    connection.commit()
    connection.close()

    memory = StudioMemory(path)
    turns = memory.conversation_tree("c1")

    assert [(turn.message_id, turn.parent_id) for turn in turns] == [
        ("turn-1", None),
        ("turn-2", "turn-1"),
    ]
    assert memory.get_conversation("c1").head_id is None  # type: ignore[union-attr]


def test_rename_keeps_the_tree() -> None:
    memory = _memory()
    conversation = memory.create_conversation()

    renamed = memory.update_title(conversation.id, "Retention work")

    assert renamed.title == "Retention work"
    assert renamed.head_id is None


def test_the_conversation_list_is_ordered_by_the_last_touch(tmp_path) -> None:
    path = tmp_path / "studio.db"
    memory = StudioMemory(path)
    # Created in one order, touched in the other: the list follows recency.
    revisited = memory.create_conversation("Quarterly review")
    untouched = memory.create_conversation("Activation model")
    memory.close()

    connection = sqlite3.connect(path)
    with connection:
        connection.execute(
            "UPDATE conversations SET created_at = ?, updated_at = ? WHERE id = ?",
            ("2026-01-01T00:00:00+00:00", "2026-02-09T00:00:00+00:00", revisited.id),
        )
        connection.execute(
            "UPDATE conversations SET created_at = ?, updated_at = ? WHERE id = ?",
            ("2026-02-05T00:00:00+00:00", "2026-02-05T00:00:00+00:00", untouched.id),
        )
    connection.close()

    listed = StudioMemory(path).list_conversations()

    assert [item.id for item in listed] == [revisited.id, untouched.id]


def test_the_conversation_list_counts_the_turns_of_each_conversation() -> None:
    memory = _memory()
    talked = memory.create_conversation()
    quiet = memory.create_conversation()
    memory.append_turn(talked.id, "user", "How do I score this?", "m-1", None)
    memory.append_turn(talked.id, "assistant", "By importance and satisfaction.", "m-2", "m-1")

    counts = {item.id: item.turn_count for item in memory.list_conversations()}

    assert counts == {talked.id: 2, quiet.id: 0}


def test_the_conversation_list_keeps_the_fields_a_switcher_needs() -> None:
    memory = _memory()
    blank = memory.create_conversation()
    branch = memory.create_conversation("Activation model")
    memory.append_turn(branch.id, "user", "list jobs", "m-1", None)
    memory.append_turn(branch.id, "assistant", "first", "m-2", "m-1")
    memory.append_turn(branch.id, "assistant", "second", "m-3", "m-1")
    memory.set_head(branch.id, "m-3")

    listed = {item.id: item for item in memory.list_conversations()}

    assert listed[blank.id].to_dict() == {
        "id": blank.id,
        "title": "",
        "created_at": blank.created_at,
        "updated_at": blank.updated_at,
        "head_id": None,
        "turn_count": 0,
    }
    assert listed[branch.id].head_id == "m-3"


def test_the_conversation_list_returns_the_recent_threads_newest_first(tmp_path) -> None:
    path = tmp_path / "studio.db"
    memory = StudioMemory(path)
    older = memory.create_conversation("First question")
    newer = memory.create_conversation("Second question")
    memory.close()

    connection = sqlite3.connect(path)
    with connection:
        connection.execute(
            "UPDATE conversations SET updated_at = ? WHERE id = ?",
            ("2026-02-01T00:00:00+00:00", older.id),
        )
        connection.execute(
            "UPDATE conversations SET updated_at = ? WHERE id = ?",
            ("2026-02-09T00:00:00+00:00", newer.id),
        )
    connection.close()

    client = TestClient(create_app(repo=InMemoryRepository(), memory=StudioMemory(path)))
    listed = client.get("/api/conversations").json()["conversations"]

    assert [item["id"] for item in listed] == [newer.id, older.id]
    # The title is derived from the first question; nothing here carries prose.
    assert listed[0]["title"] == "Second question"


def test_the_conversation_list_caps_at_twenty_and_keeps_the_newest(tmp_path) -> None:
    path = tmp_path / "studio.db"
    memory = StudioMemory(path)
    ids = [memory.create_conversation(f"Thread {index}").id for index in range(25)]
    memory.close()

    connection = sqlite3.connect(path)
    with connection:
        for index, conversation_id in enumerate(ids):
            # Ascending timestamps, so the newest thread is unambiguous.
            stamp = f"2026-02-{index + 1:02d}T00:00:00+00:00"
            connection.execute(
                "UPDATE conversations SET updated_at = ? WHERE id = ?",
                (stamp, conversation_id),
            )
    connection.close()

    client = TestClient(create_app(repo=InMemoryRepository(), memory=StudioMemory(path)))
    listed = client.get("/api/conversations").json()["conversations"]

    assert len(listed) == MAX_CONVERSATIONS
    # Newest first: the most recently touched is kept, the oldest five are not.
    assert [item["id"] for item in listed] == list(reversed(ids))[:MAX_CONVERSATIONS]


def test_the_conversation_list_carries_no_turn_bodies() -> None:
    memory = _memory()
    conversation = memory.create_conversation()
    memory.append_turn(conversation.id, "user", "First question.", "m-1", None)
    memory.append_turn(conversation.id, "assistant", "An answer nobody should see.", "m-2", "m-1")
    client = TestClient(create_app(repo=InMemoryRepository(), memory=memory))

    body = client.get("/api/conversations").json()
    item = body["conversations"][0]

    # The summary is metadata and a count; the prose stays behind the tree route.
    assert set(item) == {
        "id",
        "title",
        "created_at",
        "updated_at",
        "head_id",
        "turn_count",
    }
    # No turn bodies ride along: only the title, derived from the first question.
    assert "content" not in item
    assert "turns" not in item
    assert "nobody should see" not in client.get("/api/conversations").text


def test_the_tree_endpoint_returns_messages_and_the_head() -> None:
    memory = _memory()
    conversation = memory.create_conversation()
    memory.append_turn(conversation.id, "user", "list jobs", "m-1", None)
    memory.append_turn(conversation.id, "assistant", "here they are", "m-2", "m-1")
    app = create_app(repo=InMemoryRepository(), memory=memory)
    client = TestClient(app)

    body = client.get(f"/api/conversations/{conversation.id}/tree").json()

    assert body["conversation"]["id"] == conversation.id
    assert body["head_id"] == "m-2"
    assert [message["id"] for message in body["messages"]] == ["m-1", "m-2"]
    assert body["messages"][1]["parent_id"] == "m-1"
    assert body["messages"][1]["content"] == "here they are"


def test_the_tree_endpoint_reports_an_unknown_conversation() -> None:
    app = create_app(repo=InMemoryRepository(), memory=_memory())
    client = TestClient(app)

    response = client.get("/api/conversations/missing/tree")

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"


def test_patching_the_head_moves_the_visible_branch() -> None:
    memory = _memory()
    conversation = memory.create_conversation()
    memory.append_turn(conversation.id, "user", "list jobs", "m-1", None)
    memory.append_turn(conversation.id, "assistant", "first", "m-2", "m-1")
    memory.append_turn(conversation.id, "assistant", "second", "m-3", "m-1")
    app = create_app(repo=InMemoryRepository(), memory=memory)
    client = TestClient(app)

    response = client.patch(f"/api/conversations/{conversation.id}", json={"head_id": "m-2"})

    assert response.status_code == 200
    assert response.json()["conversation"]["head_id"] == "m-2"
    assert memory.get_conversation(conversation.id).head_id == "m-2"  # type: ignore[union-attr]


def test_patching_an_unknown_conversation_is_a_404() -> None:
    app = create_app(repo=InMemoryRepository(), memory=_memory())
    client = TestClient(app)

    response = client.patch("/api/conversations/missing", json={"head_id": "m-1"})

    assert response.status_code == 404


def test_append_turn_rejects_a_parent_from_another_conversation() -> None:
    memory = _memory()
    first = memory.create_conversation()
    second = memory.create_conversation()
    memory.append_turn(first.id, "user", "in first", "m-1", None)
    memory.append_turn(second.id, "user", "in second", "m-2", None)

    with pytest.raises(MemoryError, match="unknown parent turn"):
        memory.append_turn(first.id, "assistant", "reply", "m-3", "m-2")

    assert [turn.message_id for turn in memory.list_turns(first.id)] == ["m-1"]


def test_append_turn_rejects_a_dangling_parent() -> None:
    memory = _memory()
    conversation = memory.create_conversation()
    memory.append_turn(conversation.id, "user", "list jobs", "m-1", None)

    with pytest.raises(MemoryError, match="unknown parent turn"):
        memory.append_turn(conversation.id, "assistant", "reply", "m-2", "nope")

    assert [turn.message_id for turn in memory.list_turns(conversation.id)] == ["m-1"]


def test_set_head_rejects_dangling_and_cross_conversation_heads() -> None:
    memory = _memory()
    first = memory.create_conversation()
    second = memory.create_conversation()
    memory.append_turn(first.id, "user", "in first", "m-1", None)
    memory.append_turn(second.id, "user", "in second", "m-2", None)
    memory.set_head(first.id, "m-1")

    with pytest.raises(MemoryError, match="unknown head turn"):
        memory.set_head(first.id, "does-not-exist")
    with pytest.raises(MemoryError, match="unknown head turn"):
        memory.set_head(first.id, "m-2")

    assert memory.get_conversation(first.id).head_id == "m-1"  # type: ignore[union-attr]


def test_set_head_none_clears_the_head() -> None:
    memory = _memory()
    conversation = memory.create_conversation()
    memory.append_turn(conversation.id, "user", "list jobs", "m-1", None)

    memory.set_head(conversation.id, None)

    assert memory.get_conversation(conversation.id).head_id is None  # type: ignore[union-attr]


def test_patching_a_dangling_head_is_a_422_and_persists_nothing() -> None:
    memory = _memory()
    conversation = memory.create_conversation()
    memory.append_turn(conversation.id, "user", "list jobs", "m-1", None)
    app = create_app(repo=InMemoryRepository(), memory=memory)
    client = TestClient(app)

    response = client.patch(
        f"/api/conversations/{conversation.id}", json={"head_id": "does-not-exist"}
    )

    assert response.status_code == 422
    assert memory.get_conversation(conversation.id).head_id == "m-1"  # type: ignore[union-attr]


def test_legacy_synthesized_turn_ids_are_accepted_within_conversation(tmp_path) -> None:
    path = tmp_path / "studio.db"
    memory = StudioMemory(path)
    first = memory.create_conversation("Legacy")
    second = memory.create_conversation("Other legacy")
    t1 = memory.append_turn(first.id, "user", "hello", None, None)
    t2 = memory.append_turn(first.id, "assistant", "hi", None, None)
    other = memory.append_turn(second.id, "user", "foreign", None, None)
    modern = memory.append_turn(first.id, "user", "modern", "m-modern", f"turn-{t2}")

    # Continuing from a synthesized legacy parent succeeds and chains properly.
    t_next = memory.append_turn(first.id, "assistant", "continued", "m-next", f"turn-{t2}")
    assert t_next > modern

    # Selecting a synthesized legacy head via set_head and PATCH succeeds.
    updated = memory.set_head(first.id, f"turn-{t1}")
    assert updated.head_id == f"turn-{t1}"

    app = create_app(repo=InMemoryRepository(), memory=memory)
    client = TestClient(app)
    response = client.patch(f"/api/conversations/{first.id}", json={"head_id": f"turn-{t2}"})
    assert response.status_code == 200
    assert response.json()["conversation"]["head_id"] == f"turn-{t2}"

    # Cross-conversation, non-legacy, and non-canonical turn-N pointers stay rejected.
    with pytest.raises(MemoryError, match="unknown parent turn"):
        memory.append_turn(first.id, "user", "bad", "m-bad-1", f"turn-{other}")
    with pytest.raises(MemoryError, match="unknown head turn"):
        memory.set_head(first.id, f"turn-{other}")
    with pytest.raises(MemoryError, match="unknown parent turn"):
        memory.append_turn(first.id, "user", "bad", "m-bad-2", f"turn-{modern}")
    with pytest.raises(MemoryError, match="unknown head turn"):
        memory.set_head(first.id, f"turn-0{t1}")


def test_deleting_a_conversation_takes_its_turns_with_it() -> None:
    memory = _memory()
    kept = memory.create_conversation("Keep me")
    doomed = memory.create_conversation("Delete me")
    memory.append_turn(doomed.id, "user", "list jobs", "m-1", None)
    memory.append_turn(doomed.id, "assistant", "here they are", "m-2", "m-1")

    memory.delete_conversation(doomed.id)

    assert [row.id for row in memory.list_conversations()] == [kept.id]
    assert memory.get_conversation(doomed.id) is None
    with pytest.raises(ConversationNotFoundError):
        memory.list_turns(doomed.id)
    assert memory._connection.execute("SELECT COUNT(*) FROM turns").fetchone()[0] == 0


def test_deleting_an_unknown_conversation_is_a_not_found() -> None:
    memory = _memory()

    with pytest.raises(ConversationNotFoundError):
        memory.delete_conversation("missing")


def test_the_delete_route_removes_the_thread_and_reports_an_unknown_one() -> None:
    memory = _memory()
    conversation = memory.create_conversation()
    memory.append_turn(conversation.id, "user", "list jobs", "m-1", None)
    app = create_app(repo=InMemoryRepository(), memory=memory)
    client = TestClient(app)

    response = client.delete(f"/api/conversations/{conversation.id}")

    assert response.status_code == 200
    assert response.json() == {"ok": True}
    assert memory.get_conversation(conversation.id) is None
    assert client.get(f"/api/conversations/{conversation.id}/tree").status_code == 404

    missing = client.delete("/api/conversations/missing")
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "not_found"


def test_renaming_a_conversation_keeps_the_selected_branch() -> None:
    memory = _memory()
    conversation = memory.create_conversation()
    memory.append_turn(conversation.id, "user", "list jobs", "m-1", None)
    memory.append_turn(conversation.id, "assistant", "first", "m-2", "m-1")
    memory.append_turn(conversation.id, "assistant", "second", "m-3", "m-1")
    memory.set_head(conversation.id, "m-2")
    app = create_app(repo=InMemoryRepository(), memory=memory)
    client = TestClient(app)

    response = client.patch(f"/api/conversations/{conversation.id}", json={"title": "Renamed"})

    assert response.status_code == 200
    assert response.json()["conversation"]["head_id"] == "m-2"
    assert memory.get_conversation(conversation.id).head_id == "m-2"  # type: ignore[union-attr]


def test_an_approval_can_be_answered_through_the_api() -> None:
    app = create_app(repo=InMemoryRepository(), memory=_memory())
    client = TestClient(app)

    response = client.post("/api/approvals/apv_missing", json={"approved": True})

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"


def _evidence_index() -> EvidenceIndex:
    index = EvidenceIndex()
    index.remember(EvidenceSnapshot("E-1", "Call with Acme", "Gong"))
    return index


def _stored_evidence(identifier: str, name: str, source_name: str) -> Evidence:
    return Evidence(
        id=identifier,
        source_name=source_name,
        source_kind="manual",
        name=name,
        content=name,
    )


CONTENT = "Three accounts stalled. [[ev:E-1]] Nobody said why. [[hypothesis]]"


def test_claims_are_stored_beside_the_turn_and_restored_by_index() -> None:
    memory = _memory()
    conversation = memory.create_conversation()

    turn_id = memory.append_turn(conversation.id, "assistant", CONTENT, "m-1", None)
    memory.add_citations(turn_id, split_claims(CONTENT, _evidence_index()))

    restored = memory.conversation_tree(conversation.id)[0].claims

    assert [claim.status for claim in restored] == ["cited", "hypothesis"]
    assert restored[0].text == "Three accounts stalled."
    assert [snapshot.to_dict() for snapshot in restored[0].evidence] == [
        {"id": "E-1", "name": "Call with Acme", "source_name": "Gong"}
    ]


def test_a_duplicate_retry_does_not_duplicate_rows() -> None:
    memory = _memory()
    conversation = memory.create_conversation()
    claims = split_claims(CONTENT, _evidence_index())

    turn_id = memory.append_turn(conversation.id, "assistant", CONTENT, "m-1", None)
    memory.add_citations(turn_id, claims)
    memory.add_citations(turn_id, claims)

    assert len(memory.citations_for_turn(turn_id)) == len(claims)


def test_a_count_mismatch_drops_the_citations_instead_of_mis_attaching_them() -> None:
    memory = _memory()
    conversation = memory.create_conversation()

    turn_id = memory.append_turn(conversation.id, "assistant", "Only one sentence.", "m-1", None)
    memory.add_citations(turn_id, split_claims("First. Second.", _evidence_index()))

    assert memory.conversation_tree(conversation.id)[0].claims == []


def test_the_tree_endpoint_restores_claims_with_their_labels() -> None:
    memory = _memory()
    conversation = memory.create_conversation()
    turn_id = memory.append_turn(conversation.id, "assistant", CONTENT, "m-1", None)
    memory.add_citations(turn_id, split_claims(CONTENT, _evidence_index()))
    repo = InMemoryRepository()
    repo.add_evidence(_stored_evidence("E-1", "Call with Acme", "Gong"))
    client = TestClient(create_app(repo=repo, memory=memory))

    body = client.get(f"/api/conversations/{conversation.id}/tree").json()

    claims = body["messages"][0]["claims"]
    assert [claim["status"] for claim in claims] == ["cited", "hypothesis"]
    assert claims[0]["evidence"] == [{"id": "E-1", "name": "Call with Acme", "source_name": "Gong"}]


# -- score plans (issue #341) ---------------------------------------------

SCORE_QUESTIONS = [
    "Who feels this problem most sharply today?",
    "What workaround do they use right now?",
    "What does that workaround cost them in time?",
]
SCORE_STATEMENT = "Minimize the time it takes to file a claim"


def test_resolving_a_score_plan_with_answers_returns_the_basis() -> None:
    memory = _memory()
    conversation = memory.create_conversation()
    plan = memory.open_score_plan(conversation.id, SCORE_STATEMENT, SCORE_QUESTIONS)
    client = TestClient(create_app(repo=InMemoryRepository(), memory=memory))

    response = client.post(
        f"/api/score-plans/{plan.id}",
        json={"answers": ["Claims reps", "Email threads", "40 minutes"]},
    )

    assert response.status_code == 200
    body = response.json()["plan"]
    assert body["status"] == "answered"
    assert body["answers"] == ["Claims reps", "Email threads", "40 minutes"]


def test_resolving_a_score_plan_with_a_skip_keeps_the_reason() -> None:
    memory = _memory()
    conversation = memory.create_conversation()
    plan = memory.open_score_plan(conversation.id, SCORE_STATEMENT, SCORE_QUESTIONS)
    client = TestClient(create_app(repo=InMemoryRepository(), memory=memory))

    response = client.post(
        f"/api/score-plans/{plan.id}", json={"skip_reason": "No customer access this week"}
    )

    assert response.status_code == 200
    body = response.json()["plan"]
    assert body["status"] == "skipped"
    assert body["skip_reason"] == "No customer access this week"
    assert all(skip["reason"] == "No customer access this week" for skip in body["skips"])


def test_a_skip_without_a_reason_is_a_validation_error() -> None:
    memory = _memory()
    conversation = memory.create_conversation()
    plan = memory.open_score_plan(conversation.id, SCORE_STATEMENT, SCORE_QUESTIONS)
    client = TestClient(create_app(repo=InMemoryRepository(), memory=memory))

    response = client.post(f"/api/score-plans/{plan.id}", json={"skip_reason": "   "})

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation"


def test_resolving_an_unknown_score_plan_is_a_404() -> None:
    client = TestClient(create_app(repo=InMemoryRepository(), memory=_memory()))

    response = client.post("/api/score-plans/missing", json={"answers": ["a", "b", "c"]})

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"


def test_getting_a_score_plan_reports_an_unknown_id() -> None:
    client = TestClient(create_app(repo=InMemoryRepository(), memory=_memory()))

    response = client.get("/api/score-plans/missing")

    assert response.status_code == 404


def test_the_tree_endpoint_reads_a_dangling_citation_as_unavailable() -> None:
    memory = _memory()
    conversation = memory.create_conversation()
    turn_id = memory.append_turn(conversation.id, "assistant", CONTENT, "m-1", None)
    memory.add_citations(turn_id, split_claims(CONTENT, _evidence_index()))
    client = TestClient(create_app(repo=InMemoryRepository(), memory=memory))

    body = client.get(f"/api/conversations/{conversation.id}/tree").json()

    claims = body["messages"][0]["claims"]
    assert claims[0]["status"] == "unavailable"
    assert claims[0]["reason"] == "evidence_no_longer_stored"
    # The snapshot label is kept for forensics.
    assert claims[0]["evidence"][0]["name"] == "Call with Acme"


def test_add_citations_rejects_a_boolean_turn_id() -> None:
    memory = _memory()
    conversation = memory.create_conversation()
    claims = split_claims(CONTENT, _evidence_index())
    turn_id = memory.append_turn(conversation.id, "assistant", CONTENT, "m-1", None)
    memory.add_citations(turn_id, claims)

    with pytest.raises(MemoryError):
        memory.add_citations(True, claims)  # type: ignore[arg-type]

    assert len(memory.citations_for_turn(turn_id)) == len(claims)


def test_add_citations_rejects_an_unknown_turn() -> None:
    memory = _memory()
    claims = split_claims(CONTENT, _evidence_index())

    with pytest.raises(MemoryError, match="unknown turn"):
        memory.add_citations(9999, claims)


def test_add_citations_rejects_a_string_turn_id() -> None:
    memory = _memory()
    conversation = memory.create_conversation()
    claims = split_claims(CONTENT, _evidence_index())
    turn_id = memory.append_turn(conversation.id, "assistant", CONTENT, "m-1", None)

    with pytest.raises(MemoryError):
        memory.add_citations(str(turn_id), claims)  # type: ignore[arg-type]


def test_add_citations_accepts_a_turn_object_and_rejects_bad_turn_ids() -> None:
    memory = _memory()
    conversation = memory.create_conversation()
    claims = split_claims(CONTENT, _evidence_index())
    memory.append_turn(conversation.id, "assistant", CONTENT, "m-1", None)
    turn = memory.list_turns(conversation.id)[0]

    memory.add_citations(turn, claims)
    assert len(memory.citations_for_turn(turn.id)) == len(claims)

    bad_bool_turn = Turn(True, conversation.id, "assistant", CONTENT, turn.created_at)
    with pytest.raises(MemoryError, match="turn id must be an integer"):
        memory.add_citations(bad_bool_turn, claims)

    bad_str_turn = Turn("1", conversation.id, "assistant", CONTENT, turn.created_at)  # type: ignore[arg-type]
    with pytest.raises(MemoryError, match="turn id must be an integer"):
        memory.add_citations(bad_str_turn, claims)
