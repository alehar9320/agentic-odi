"""The committed corpus generator produces the documented study, deterministically."""

from __future__ import annotations

import json
import sqlite3

import gen_corpus
import pytest
from agentic_odi_core.corpus import REFERENCE_JOBS, REFERENCE_OUTCOMES, build_corpus
from agentic_odi_core.errors import ValidationError
from agentic_odi_core.models import Job
from agentic_odi_core.sqlite_repository import SQLiteRepository


def _count_events(db_path: str, event_type: str) -> int:
    with sqlite3.connect(db_path) as conn:
        return conn.execute(
            "SELECT COUNT(*) FROM events WHERE event_type = ?", (event_type,)
        ).fetchone()[0]


def test_generator_writes_the_documented_counts(tmp_path) -> None:
    db_path = str(tmp_path / "corpus.db")

    assert gen_corpus.main(["--out", db_path]) == 0

    assert _count_events(db_path, "JOB_CREATED") == REFERENCE_JOBS
    assert _count_events(db_path, "STEP_CREATED") == REFERENCE_JOBS * 8
    assert _count_events(db_path, "OUTCOME_CREATED") == REFERENCE_OUTCOMES
    assert _count_events(db_path, "EVIDENCE_CREATED") == REFERENCE_OUTCOMES


def test_running_the_generator_twice_produces_the_same_records(tmp_path) -> None:
    first = str(tmp_path / "first.db")
    second = str(tmp_path / "second.db")

    gen_corpus.main(["--out", first])
    gen_corpus.main(["--out", second])

    # The event id and timestamp are store metadata and differ per run; the
    # records the generator chooses are what must be identical.
    def dump(db_path: str) -> list[tuple]:
        with sqlite3.connect(db_path) as conn:
            return conn.execute("SELECT event_type, payload FROM events ORDER BY id").fetchall()

    assert dump(first) == dump(second)


def test_generator_replays_into_the_reference_study(tmp_path) -> None:
    db_path = str(tmp_path / "corpus.db")
    gen_corpus.main(["--out", db_path])

    repo = SQLiteRepository(db_path)
    try:
        assert len(repo.list_jobs()) == REFERENCE_JOBS
        assert len(repo.list_evidence()) == REFERENCE_OUTCOMES
        outcomes = [outcome for job in repo.list_jobs() for outcome in repo.get_outcomes(job.id)]
        assert len(outcomes) == REFERENCE_OUTCOMES
    finally:
        repo.close()

    assert build_corpus().digest() == build_corpus().digest()


def test_gen_corpus_refuses_a_blank_out() -> None:
    with pytest.raises(ValidationError, match="blank"):
        gen_corpus.main(["--out", ""])


def _seeded_store(db_path: str) -> None:
    repo = SQLiteRepository(db_path)
    try:
        repo.add_job(Job(id="real-job", name="My real job"))
    finally:
        repo.close()


def _job_ids(db_path: str) -> list[str]:
    repo = SQLiteRepository(db_path)
    try:
        return [job.id for job in repo.list_jobs()]
    finally:
        repo.close()


def test_gen_corpus_refuses_to_write_into_an_existing_store(tmp_path) -> None:
    db_path = str(tmp_path / "store.db")
    _seeded_store(db_path)

    with pytest.raises(SystemExit, match="refusing"):
        gen_corpus.main(["--out", db_path, "--jobs", "2", "--outcomes", "4"])

    assert _job_ids(db_path) == ["real-job"]


def test_gen_corpus_force_writes_into_an_existing_store(tmp_path) -> None:
    db_path = str(tmp_path / "store.db")
    _seeded_store(db_path)

    assert gen_corpus.main(["--out", db_path, "--jobs", "1", "--outcomes", "1", "--force"]) == 0

    assert "JOB-0000" in _job_ids(db_path)


def test_gen_corpus_refusal_does_not_modify_a_legacy_store(tmp_path) -> None:
    """The freshness probe is read-only: refusing must not backfill the store.

    A legacy outcome (no ``score_method`` in its payload) is exactly the row
    ``SQLiteRepository`` backfills on open, so seeding one proves the probe
    never opens the repository — it must leave every event row untouched.
    """
    db_path = tmp_path / "legacy.db"
    conn = sqlite3.connect(db_path)
    conn.execute(
        """
        CREATE TABLE events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            event_id TEXT,
            workspace_id TEXT NOT NULL DEFAULT 'local',
            device_id TEXT NOT NULL DEFAULT 'local',
            timestamp TEXT NOT NULL,
            event_type TEXT NOT NULL,
            payload TEXT NOT NULL,
            server_seq INTEGER
        )
        """
    )
    conn.executemany(
        "INSERT INTO events (event_id, timestamp, event_type, payload) VALUES (?, ?, ?, ?)",
        [
            (
                "evt-job",
                "2026-01-01T00:00:00+00:00",
                "JOB_CREATED",
                json.dumps({"id": "real-job", "name": "My real job"}),
            ),
            (
                "evt-outcome",
                "2026-01-01T00:00:01+00:00",
                "OUTCOME_CREATED",
                json.dumps(
                    {
                        "id": "legacy-outcome",
                        "job_id": "real-job",
                        "statement": (
                            "Minimize the time it takes to determine "
                            "if the corn seeds are germinating"
                        ),
                    }
                ),
            ),
        ],
    )
    conn.commit()
    conn.close()

    def dump() -> list[tuple]:
        with sqlite3.connect(db_path) as c:
            return c.execute("SELECT event_type, payload FROM events ORDER BY id").fetchall()

    before = dump()
    with pytest.raises(SystemExit, match="refusing"):
        gen_corpus.main(["--out", str(db_path), "--jobs", "2", "--outcomes", "4"])

    assert dump() == before


def test_gen_corpus_accepts_a_zero_byte_placeholder(tmp_path) -> None:
    db_path = tmp_path / "placeholder.db"
    db_path.touch()

    assert gen_corpus.main(["--out", str(db_path), "--jobs", "1", "--outcomes", "1"]) == 0
    assert _job_ids(str(db_path)) == ["JOB-0000"]


def test_gen_corpus_refuses_an_unreadable_store_without_modifying_it(tmp_path) -> None:
    bad_path = tmp_path / "not-a-store.db"
    raw = b"not a sqlite database"
    bad_path.write_bytes(raw)

    with pytest.raises(SystemExit, match="could not be read as a store"):
        gen_corpus.main(["--out", str(bad_path), "--jobs", "1", "--outcomes", "1"])

    assert bad_path.read_bytes() == raw
