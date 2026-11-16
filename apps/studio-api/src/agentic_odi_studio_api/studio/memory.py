"""Local, inspectable memory for the Living Studio.

The Studio remembers the product manager across sessions: what was said, and
what the agent believes about the person and their opportunity. Observations
are proposed by the agent and confirmed, edited, or dismissed by the PM. Only
confirmed observations are treated as durable truth in the prompt.

The store is deliberately small and boring: stdlib ``sqlite3``, one file under
``~/.agentic-odi`` (overridable with ``AGENTIC_ODI_STUDIO_DB``), no network.
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
import threading
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from agentic_odi_core import ClaimCheck, ClaimSkip
from agentic_odi_core.errors import StoreCorrupt
from agentic_odi_core.integrity import ensure_intact
from agentic_odi_core.migrations import Migration, migrate
from agentic_odi_core.paths import default_studio_db_path

from agentic_odi_studio_api.studio.claims import (
    Claim,
    EvidenceSnapshot,
    split_claims,
)

OBSERVATION_KINDS: frozenset[str] = frozenset(
    {
        "career",
        "opportunity",
        "business",
        "stakeholder",
        "constraint",
        "evidence",
        "preference",
    }
)
OBSERVATION_STATUSES: frozenset[str] = frozenset({"suggested", "confirmed", "dismissed"})
#: What an observation may be about. An observation with no subject is legal:
#: it is a note about the person or the work as a whole.
OBSERVATION_SUBJECT_TYPES: frozenset[str] = frozenset({"job", "step", "outcome", "evidence"})
TURN_ROLES: frozenset[str] = frozenset({"user", "assistant", "system", "tool"})

MAX_TEXT = 2_000
MAX_CONTEXT_TEXT = 500
MAX_CONTEXT_CHARS = 4_000
MAX_SUGGESTED_IN_CONTEXT = 10

#: How many threads the history list carries. The switcher's full UI (#408)
#: owns paging; this slice shows the recent ones and stops.
MAX_CONVERSATIONS = 20

SCORE_PLAN_STATUSES: frozenset[str] = frozenset({"open", "answered", "skipped"})
#: A score is interrogated by three to five questions, never one and never a
#: questionnaire.
MIN_SCORE_PLAN_QUESTIONS = 3
MAX_SCORE_PLAN_QUESTIONS = 5
MIN_SCORE_PLAN_QUESTION = 8
MAX_SCORE_PLAN_QUESTION = 160
MAX_SCORE_PLAN_STATEMENT = 400
#: A plan that is not resolved within a day is stale: it is re-asked rather than
#: silently reused, and the card says so.
SCORE_PLAN_TTL_SECONDS = 24 * 60 * 60
#: At least one question must ask about the current workaround or what it costs,
#: or the basis is opinion rather than evidence.
_WORKAROUND_HINTS = (
    "workaround",
    "work around",
    "today",
    "currently",
    "current",
    "cost",
    "spend",
    "pay",
    "price",
)


class MemoryError(ValueError):
    """Base class for recoverable memory errors."""


class ObservationNotFoundError(MemoryError):
    pass


class ConversationNotFoundError(MemoryError):
    pass


class ScorePlanNotFoundError(MemoryError):
    pass


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _json_values(raw: Any) -> list[str]:
    """Read a snapshot column: a JSON array, or a single plain value."""
    if not isinstance(raw, str):
        return []
    try:
        parsed = json.loads(raw)
    except (TypeError, ValueError):
        return [raw] if raw else []
    if isinstance(parsed, list):
        return [value for value in parsed if isinstance(value, str)]
    return [parsed] if isinstance(parsed, str) else []


def default_db_path() -> Path:
    """Resolve the default path for the Studio memory database.

    Honors ``AGENTIC_ODI_STUDIO_DB`` and falls back to the canonical
    ``~/.agentic-odi/studio.db`` from :mod:`agentic_odi_core.paths`.
    """
    return default_studio_db_path()


@dataclass
class Conversation:
    id: str
    title: str
    created_at: str
    updated_at: str
    #: The visible leaf of the branch tree. ``None`` until a turn is persisted.
    head_id: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "title": self.title,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "head_id": self.head_id,
        }


@dataclass
class ConversationSummary:
    """A conversation as the history switcher sees it: metadata plus a count."""

    id: str
    title: str
    created_at: str
    updated_at: str
    head_id: str | None
    turn_count: int

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "title": self.title,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "head_id": self.head_id,
            "turn_count": self.turn_count,
        }


@dataclass
class Turn:
    id: int
    conversation_id: str
    role: str
    content: str
    created_at: str
    #: Stable client-facing id, so a branch can be rebuilt without guessing.
    message_id: str | None = None
    parent_id: str | None = None
    #: What each sentence of this turn stands behind, when it was recorded.
    claims: list[Claim] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "conversation_id": self.conversation_id,
            "role": self.role,
            "content": self.content,
            "created_at": self.created_at,
            "message_id": self.message_id,
            "parent_id": self.parent_id,
            "claims": [claim.to_dict() for claim in self.claims],
        }


@dataclass
class TurnCitation:
    """One stored claim: its status, and the record labels it carried.

    A claim may cite up to three records, and the primary key is the claim, so
    the three snapshot columns hold JSON arrays. Reading tolerates a plain
    string, which keeps an older row readable.
    """

    turn_id: int
    claim_index: int
    status: str
    evidence: list[EvidenceSnapshot] = field(default_factory=list)
    reason: str | None = None


@dataclass
class Observation:
    id: str
    kind: str
    text: str
    data: dict[str, Any] = field(default_factory=dict)
    status: str = "suggested"
    confidence: float = 0.5
    source_turn: int | None = None
    subject_type: str | None = None
    subject_id: str | None = None
    created_at: str = ""
    updated_at: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "kind": self.kind,
            "text": self.text,
            "data": self.data,
            "status": self.status,
            "confidence": self.confidence,
            "source_turn": self.source_turn,
            "subject_type": self.subject_type,
            "subject_id": self.subject_id,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
        }


@dataclass
class Share:
    """One scoped, expiring, read-only capability.

    The raw token is never here: only its SHA-256 hash is stored, so a reader of
    the database cannot reconstruct the link.
    """

    id: str
    token_hash: str
    artifact_kind: str
    artifact_id: str
    created_at: str
    expires_at: str
    revoked_at: str | None = None
    last_read_at: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "artifact_kind": self.artifact_kind,
            "artifact_id": self.artifact_id,
            "created_at": self.created_at,
            "expires_at": self.expires_at,
            "revoked_at": self.revoked_at,
            "last_read_at": self.last_read_at,
        }


@dataclass
class ScorePlan:
    """The questions that must be answered before a score may be written.

    A plan is the two-turn half of scoring: the agent proposes a statement and
    two numbers, the person answers or skips with a reason, and only then does
    the plan resolve and the score become writable. Until it resolves the
    proposed numbers are *not recorded* — they never reach the canvas.

    ``basis`` is the ``ClaimCheck`` the resolved plan hands to the outcome, so
    a score carries the questions that produced it rather than a bare number.
    """

    id: str
    conversation_id: str
    statement_hash: str
    statement: str
    job_id: str | None
    importance: float | None
    satisfaction: float | None
    questions: list[str]
    status: str = "open"
    answers: list[str] = field(default_factory=list)
    skips: list[ClaimSkip] = field(default_factory=list)
    skip_reason: str | None = None
    created_at: str = ""
    updated_at: str = ""
    expires_at: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "conversation_id": self.conversation_id,
            "statement": self.statement,
            "job_id": self.job_id,
            "importance": self.importance,
            "satisfaction": self.satisfaction,
            "questions": list(self.questions),
            "status": self.status,
            "answers": list(self.answers),
            "skips": [skip.model_dump(mode="json") for skip in self.skips],
            "skip_reason": self.skip_reason,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "expires_at": self.expires_at,
        }

    def is_expired(self, *, now: datetime | None = None) -> bool:
        return _plan_expired(self.expires_at, now=now)

    def basis(self) -> ClaimCheck:
        """The claim check this resolved plan hands to the outcome it produced."""
        return ClaimCheck(
            asked=list(self.questions), answers=list(self.answers), skips=list(self.skips)
        )


_SCHEMA = """
CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    head_id TEXT
);

CREATE TABLE IF NOT EXISTS turns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL,
    message_id TEXT,
    parent_id TEXT
);

CREATE INDEX IF NOT EXISTS turns_by_conversation ON turns(conversation_id);

CREATE TABLE IF NOT EXISTS turn_citations (
    turn_id INTEGER NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
    claim_index INTEGER NOT NULL,
    evidence_id TEXT NOT NULL DEFAULT '[]',
    evidence_name TEXT NOT NULL DEFAULT '[]',
    source_name TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL,
    reason TEXT,
    PRIMARY KEY (turn_id, claim_index)
);

CREATE TABLE IF NOT EXISTS observations (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    data TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'suggested',
    confidence REAL NOT NULL DEFAULT 0.5,
    source_turn INTEGER,
    subject_type TEXT,
    subject_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS observations_by_status ON observations(status);

CREATE TABLE IF NOT EXISTS shares (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    artifact_kind TEXT NOT NULL,
    artifact_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    last_read_at TEXT
);

CREATE INDEX IF NOT EXISTS shares_by_hash ON shares(token_hash);

CREATE TABLE IF NOT EXISTS score_plans (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    statement_hash TEXT NOT NULL,
    statement TEXT NOT NULL,
    job_id TEXT,
    importance REAL,
    satisfaction REAL,
    questions TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'open',
    answers TEXT NOT NULL DEFAULT '[]',
    skips TEXT NOT NULL DEFAULT '[]',
    skip_reason TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS score_plans_by_statement
    ON score_plans(conversation_id, statement_hash);
"""


#: Columns added after the first release, as migration 1. A database created by
#: an older build is upgraded in place: nothing is dropped and no data is
#: rewritten. The index on the message id is migration 2, kept separate so a
#: step that only adds an index is its own entry rather than a re-run on open.
_ADDED_COLUMNS: tuple[tuple[str, str, str], ...] = (
    ("conversations", "head_id", "TEXT"),
    ("turns", "message_id", "TEXT"),
    ("turns", "parent_id", "TEXT"),
    ("observations", "subject_type", "TEXT"),
    ("observations", "subject_id", "TEXT"),
)


def _studio_migration_1(connection: sqlite3.Connection) -> None:
    """Add the columns the first release shipped without."""
    for table, column, kind in _ADDED_COLUMNS:
        columns = {row[1] for row in connection.execute(f"PRAGMA table_info({table})").fetchall()}
        if column not in columns:
            connection.execute(f"ALTER TABLE {table} ADD COLUMN {column} {kind}")


def _studio_migration_2(connection: sqlite3.Connection) -> None:
    """Index a turn by the message id a branch is rebuilt from."""
    connection.execute(
        "CREATE INDEX IF NOT EXISTS turns_by_message ON turns(conversation_id, message_id)"
    )


#: Every step for ``studio.db``, keyed by the version it produces. The runner in
#: ``agentic_odi_core.migrations`` applies the steps newer than the file records.
STUDIO_MIGRATIONS: tuple[Migration, ...] = (
    Migration(
        1, "Add head_id, message_id, parent_id, and observation subjects.", _studio_migration_1
    ),
    Migration(2, "Index turns by conversation and message id.", _studio_migration_2),
)


def _validate_text(text: str) -> str:
    cleaned = text.strip()
    if not cleaned:
        raise MemoryError("observation text cannot be empty")
    if len(cleaned) > MAX_TEXT:
        raise MemoryError(f"observation text cannot exceed {MAX_TEXT} characters")
    return cleaned


def _validate_kind(kind: str) -> str:
    if kind not in OBSERVATION_KINDS:
        raise MemoryError(f"unknown observation kind: {kind}")
    return kind


def _validate_status(status: str) -> str:
    if status not in OBSERVATION_STATUSES:
        raise MemoryError(f"unknown observation status: {status}")
    return status


def _validate_confidence(confidence: float) -> float:
    value = float(confidence)
    if not 0.0 <= value <= 1.0:
        raise MemoryError("confidence must be between 0 and 1")
    return value


def _validate_data(data: dict[str, Any] | None) -> dict[str, Any]:
    if data is None:
        return {}
    if not isinstance(data, dict):
        raise MemoryError("observation data must be an object")
    return data


def _validate_subject(
    subject_type: str | None, subject_id: str | None
) -> tuple[str | None, str | None]:
    """An observation is either unattached or attached to a real record."""
    if subject_type is None and subject_id is None:
        return None, None
    if subject_type is None:
        raise MemoryError("a subject_id requires a subject_type")
    if subject_type not in OBSERVATION_SUBJECT_TYPES:
        raise MemoryError(f"unknown observation subject type: {subject_type}")
    if subject_id is None or not str(subject_id).strip():
        raise MemoryError("a subject_type requires a non-empty subject_id")
    return subject_type, str(subject_id).strip()


def _normalize_statement(statement: str) -> str:
    return " ".join(statement.split()).casefold()


def _statement_hash(statement: str) -> str:
    return hashlib.sha256(_normalize_statement(statement).encode("utf-8")).hexdigest()


def _plan_expired(expires_at: str, *, now: datetime | None = None) -> bool:
    if not expires_at:
        return False
    try:
        deadline = datetime.fromisoformat(expires_at)
    except ValueError:
        return False
    moment = now or datetime.now(timezone.utc)
    return moment >= deadline


def _validate_score_plan_statement(statement: str) -> str:
    cleaned = statement.strip()
    if not cleaned:
        raise MemoryError("a score plan needs the outcome statement it scores")
    if len(cleaned) > MAX_SCORE_PLAN_STATEMENT:
        raise MemoryError(
            f"a score plan statement cannot exceed {MAX_SCORE_PLAN_STATEMENT} characters"
        )
    return cleaned


def _validate_score_plan_questions(questions: list[str] | None) -> list[str]:
    """Three to five distinct questions, one of which asks about today's workaround.

    The count is the spec's, not a preference: fewer than three does not
    interrogate a claim, and more than five turns the check into a
    questionnaire the person will not finish.
    """
    cleaned: list[str] = []
    for raw in questions or []:
        question = str(raw).strip()
        if not question:
            continue
        if not MIN_SCORE_PLAN_QUESTION <= len(question) <= MAX_SCORE_PLAN_QUESTION:
            raise MemoryError(
                "each score question must be "
                f"{MIN_SCORE_PLAN_QUESTION}–{MAX_SCORE_PLAN_QUESTION} characters"
            )
        cleaned.append(question)
    if len(cleaned) < MIN_SCORE_PLAN_QUESTIONS:
        raise MemoryError(
            f"a score plan needs at least {MIN_SCORE_PLAN_QUESTIONS} questions; "
            "one or two does not interrogate the claim"
        )
    if len(cleaned) > MAX_SCORE_PLAN_QUESTIONS:
        raise MemoryError(
            f"a score plan cannot carry more than {MAX_SCORE_PLAN_QUESTIONS} questions"
        )
    if len({_normalize_statement(question) for question in cleaned}) != len(cleaned):
        raise MemoryError("score plan questions must be distinct")
    if not any(
        hint in _normalize_statement(question) for question in cleaned for hint in _WORKAROUND_HINTS
    ):
        raise MemoryError(
            "a score plan needs at least one question about the current workaround or what it costs"
        )
    return cleaned


def _validate_score(value: Any, name: str) -> float | None:
    if value is None:
        return None
    try:
        number = float(value)
    except (TypeError, ValueError) as exc:
        raise MemoryError(f"{name} must be a number between 1 and 10") from exc
    if not 1.0 <= number <= 10.0:
        raise MemoryError(f"{name} must be between 1 and 10")
    return number


class StudioMemory:
    """A small SQLite store for conversations, turns, and observations."""

    def __init__(self, path: str | Path | None = None) -> None:
        resolved = default_db_path() if path is None else path
        self._memory = str(resolved) == ":memory:"
        self.db_path = Path(":memory:") if self._memory else Path(resolved)
        if not self._memory:
            self.db_path.parent.mkdir(parents=True, exist_ok=True)

        self._lock = threading.RLock()
        self._closed = False
        self._connection = sqlite3.connect(
            ":memory:" if self._memory else str(self.db_path),
            check_same_thread=False,
        )
        self._connection.row_factory = sqlite3.Row
        try:
            if not self._memory:
                # Same gate as the ODI store, but a distinct label: losing the
                # conversation history is recoverable in a way the canvas is
                # not, and the message should say so.
                ensure_intact(self._connection, str(self.db_path), label="Your Studio memory")
            self._connection.execute("PRAGMA foreign_keys = ON")
            if not self._memory:
                self._connection.execute("PRAGMA journal_mode = WAL")
                # Another process may be mid-write; wait for it briefly rather
                # than failing the turn with "database is locked".
                self._connection.execute("PRAGMA busy_timeout = 5000")
            with self._connection:
                self._connection.executescript(_SCHEMA)
                migrate(self._connection, STUDIO_MIGRATIONS, label="Your Studio memory")
        except sqlite3.DatabaseError as exc:
            self._connection.close()
            raise StoreCorrupt(str(self.db_path), [str(exc)], label="Your Studio memory") from exc
        except BaseException:
            self._connection.close()
            raise

    def close(self) -> None:
        with self._lock:
            if self._closed:
                return
            self._closed = True
            if not self._memory:
                # Fold the write-ahead log back so a clean stop leaves no
                # sidecar for the next process to recover.
                self._connection.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            self._connection.close()

    def checkpoint(self, mode: str = "TRUNCATE") -> None:
        """Fold the write-ahead log back into the database file."""
        with self._lock:
            if self._memory or self._closed:
                return
            self._connection.execute(f"PRAGMA wal_checkpoint({mode})")

    # -- conversations -----------------------------------------------------

    def create_conversation(self, title: str = "") -> Conversation:
        conversation = Conversation(
            id=uuid.uuid4().hex,
            title=title.strip(),
            created_at=_now(),
            updated_at=_now(),
        )
        with self._lock, self._connection:
            self._connection.execute(
                "INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)",
                (
                    conversation.id,
                    conversation.title,
                    conversation.created_at,
                    conversation.updated_at,
                ),
            )
        return conversation

    def get_conversation(self, conversation_id: str) -> Conversation | None:
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM conversations WHERE id = ?", (conversation_id,)
            ).fetchone()
        return None if row is None else self._conversation_from_row(row)

    def latest_conversation(self) -> Conversation | None:
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM conversations ORDER BY updated_at DESC, created_at DESC LIMIT 1"
            ).fetchone()
        return None if row is None else self._conversation_from_row(row)

    def list_conversations(self, limit: int = MAX_CONVERSATIONS) -> list[ConversationSummary]:
        """The recent conversations, most recently touched first, with turn counts.

        The title is whatever the first question set; a thread nobody has spoken
        in yet carries an empty one. No turn bodies are read: the list is metadata
        and a count, so a history strip never pays for the prose behind it.
        """
        with self._lock:
            rows = self._connection.execute(
                """
                SELECT conversations.id, conversations.title,
                       conversations.created_at, conversations.updated_at,
                       conversations.head_id,
                       (SELECT COUNT(*) FROM turns
                         WHERE turns.conversation_id = conversations.id) AS turn_count
                  FROM conversations
                 ORDER BY conversations.updated_at DESC, conversations.created_at DESC
                 LIMIT ?
                """,
                (limit,),
            ).fetchall()
        return [
            ConversationSummary(
                id=row["id"],
                title=row["title"],
                created_at=row["created_at"],
                updated_at=row["updated_at"],
                head_id=row["head_id"],
                turn_count=row["turn_count"],
            )
            for row in rows
        ]

    def append_turn(
        self,
        conversation_id: str,
        role: str,
        content: str,
        message_id: str | None = None,
        parent_id: str | None = None,
    ) -> int:
        """Record a turn and return its row id, so citations can be attached."""
        if role not in TURN_ROLES:
            raise MemoryError(f"unknown turn role: {role}")

        now = _now()
        with self._lock, self._connection:
            exists = self._connection.execute(
                "SELECT 1 FROM conversations WHERE id = ?", (conversation_id,)
            ).fetchone()
            if exists is None:
                raise ConversationNotFoundError(conversation_id)

            cursor = self._connection.execute(
                "INSERT INTO turns "
                "(conversation_id, role, content, created_at, message_id, parent_id) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (conversation_id, role, content, now, message_id, parent_id),
            )
            if message_id:
                self._connection.execute(
                    "UPDATE conversations SET head_id = ? WHERE id = ?",
                    (message_id, conversation_id),
                )

            title = ""
            if role == "user" and content.strip():
                title = content.strip()[:80]
            if title:
                self._connection.execute(
                    "UPDATE conversations SET title = ?, updated_at = ? "
                    "WHERE id = ? AND title = ''",
                    (title, now, conversation_id),
                )
            self._connection.execute(
                "UPDATE conversations SET updated_at = ? WHERE id = ?",
                (now, conversation_id),
            )
        return int(cursor.lastrowid or 0)

    # -- citations ---------------------------------------------------------

    def add_citations(self, turn_id: int, claims: list[Claim]) -> None:
        """Store one row per claim, idempotently.

        A duplicate retry rewrites the same rows instead of stacking new ones.
        """
        with self._lock, self._connection:
            self._connection.execute("DELETE FROM turn_citations WHERE turn_id = ?", (turn_id,))
            for claim in claims:
                ids = [snapshot.id for snapshot in claim.evidence]
                names = [snapshot.name for snapshot in claim.evidence]
                sources = [snapshot.source_name for snapshot in claim.evidence]
                self._connection.execute(
                    "INSERT OR REPLACE INTO turn_citations "
                    "(turn_id, claim_index, evidence_id, evidence_name, source_name, status, reason) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (
                        turn_id,
                        claim.index,
                        json.dumps(ids),
                        json.dumps(names),
                        json.dumps(sources),
                        claim.status,
                        claim.reason,
                    ),
                )

    def citations_for_turn(self, turn_id: int) -> list[TurnCitation]:
        with self._lock:
            rows = self._connection.execute(
                "SELECT * FROM turn_citations WHERE turn_id = ? ORDER BY claim_index ASC",
                (turn_id,),
            ).fetchall()
        return [self._citation_from_row(row) for row in rows]

    def claims_for_turn(self, turn: Turn) -> list[Claim]:
        """Attach stored citations to a turn by splitting its content again.

        A mismatch in counts means the content and its citations disagree; the
        citations are dropped rather than attached to the wrong sentence.
        """
        rows = self.citations_for_turn(turn.id)
        if not rows:
            return []
        claims = split_claims(turn.content)
        if len(rows) != len(claims):
            return []
        by_index = {row.claim_index: row for row in rows}
        attached: list[Claim] = []
        for claim in claims:
            row = by_index.get(claim.index)
            if row is None:
                return []
            attached.append(
                Claim(
                    index=claim.index,
                    text=claim.text,
                    status=row.status,  # type: ignore[arg-type]
                    evidence=tuple(row.evidence),
                    reason=row.reason,
                )
            )
        return attached

    def list_turns(self, conversation_id: str) -> list[Turn]:
        with self._lock:
            exists = self._connection.execute(
                "SELECT 1 FROM conversations WHERE id = ?", (conversation_id,)
            ).fetchone()
            if exists is None:
                raise ConversationNotFoundError(conversation_id)
            rows = self._connection.execute(
                "SELECT * FROM turns WHERE conversation_id = ? ORDER BY id ASC",
                (conversation_id,),
            ).fetchall()
        return [self._turn_from_row(row) for row in rows]

    def set_head(self, conversation_id: str, head_id: str | None) -> Conversation:
        """Record which branch is visible, so a reload opens the same one."""
        now = _now()
        with self._lock, self._connection:
            exists = self._connection.execute(
                "SELECT 1 FROM conversations WHERE id = ?", (conversation_id,)
            ).fetchone()
            if exists is None:
                raise ConversationNotFoundError(conversation_id)
            self._connection.execute(
                "UPDATE conversations SET head_id = ?, updated_at = ? WHERE id = ?",
                (head_id, now, conversation_id),
            )
        return self._updated_conversation(conversation_id)

    def update_title(self, conversation_id: str, title: str) -> Conversation:
        now = _now()
        with self._lock, self._connection:
            exists = self._connection.execute(
                "SELECT 1 FROM conversations WHERE id = ?", (conversation_id,)
            ).fetchone()
            if exists is None:
                raise ConversationNotFoundError(conversation_id)
            self._connection.execute(
                "UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?",
                (title.strip()[:200], now, conversation_id),
            )
        return self._updated_conversation(conversation_id)

    def delete_conversation(self, conversation_id: str) -> None:
        """Remove a conversation and everything hanging off it, in one transaction.

        ``turns`` and ``turn_citations`` reference their parents with
        ``ON DELETE CASCADE`` and ``PRAGMA foreign_keys`` is on, so the single
        delete takes the turns and their citations with it. An unknown id is a
        not-found, not a silent success: the caller asked to destroy something
        that was not there.
        """
        with self._lock, self._connection:
            cursor = self._connection.execute(
                "DELETE FROM conversations WHERE id = ?", (conversation_id,)
            )
            if cursor.rowcount == 0:
                raise ConversationNotFoundError(conversation_id)

    def _updated_conversation(self, conversation_id: str) -> Conversation:
        """Read back a row this instance just wrote.

        A missing row here means the store was mutated underneath us after the
        existence check, which is a not-found, not an assertion.
        """
        conversation = self.get_conversation(conversation_id)
        if conversation is None:
            raise ConversationNotFoundError(conversation_id)
        return conversation

    def conversation_tree(self, conversation_id: str) -> list[Turn]:
        """Turns in insertion order, with a linear chain synthesized for old rows.

        Rows written before message ids existed have no ``message_id``; they are
        given a stable one derived from their row id and chained to the previous
        row, so an old conversation opens exactly as it did.
        """
        turns = self.list_turns(conversation_id)
        previous: str | None = None
        for turn in turns:
            if turn.message_id is None:
                turn.message_id = f"turn-{turn.id}"
                turn.parent_id = previous
            previous = turn.message_id
            turn.claims = self.claims_for_turn(turn)
        return turns

    # -- score plans -------------------------------------------------------

    def open_score_plan(
        self,
        conversation_id: str,
        statement: str,
        questions: list[str],
        importance: float | None = None,
        satisfaction: float | None = None,
        job_id: str | None = None,
    ) -> ScorePlan:
        """Open the questions that must be answered before this score is written.

        Re-opening the same statement in the same conversation replaces any
        still-open plan for it rather than stacking a second one: one statement
        has one live interrogation at a time.
        """
        clean_statement = _validate_score_plan_statement(statement)
        clean_questions = _validate_score_plan_questions(questions)
        clean_importance = _validate_score(importance, "importance")
        clean_satisfaction = _validate_score(satisfaction, "satisfaction")
        if self.get_conversation(conversation_id) is None:
            raise ConversationNotFoundError(conversation_id)
        now = datetime.now(timezone.utc)
        statement_hash = _statement_hash(clean_statement)
        plan = ScorePlan(
            id=uuid.uuid4().hex,
            conversation_id=conversation_id,
            statement_hash=statement_hash,
            statement=clean_statement,
            job_id=job_id,
            importance=clean_importance,
            satisfaction=clean_satisfaction,
            questions=clean_questions,
            created_at=now.isoformat(),
            updated_at=now.isoformat(),
            expires_at=(now + timedelta(seconds=SCORE_PLAN_TTL_SECONDS)).isoformat(),
        )
        with self._lock, self._connection:
            self._connection.execute(
                "DELETE FROM score_plans WHERE conversation_id = ? AND statement_hash = ? "
                "AND status = 'open'",
                (conversation_id, statement_hash),
            )
            self._connection.execute(
                "INSERT INTO score_plans "
                "(id, conversation_id, statement_hash, statement, job_id, importance, "
                "satisfaction, questions, status, answers, skips, skip_reason, "
                "created_at, updated_at, expires_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    plan.id,
                    plan.conversation_id,
                    plan.statement_hash,
                    plan.statement,
                    plan.job_id,
                    plan.importance,
                    plan.satisfaction,
                    json.dumps(plan.questions),
                    plan.status,
                    json.dumps(plan.answers),
                    json.dumps([]),
                    plan.skip_reason,
                    plan.created_at,
                    plan.updated_at,
                    plan.expires_at,
                ),
            )
        return plan

    def get_score_plan(self, plan_id: str) -> ScorePlan | None:
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM score_plans WHERE id = ?", (plan_id,)
            ).fetchone()
        return self._score_plan_from_row(row) if row is not None else None

    def resolved_score_plan(self, conversation_id: str, statement: str) -> ScorePlan | None:
        """The resolved, unexpired plan for this statement, or ``None``.

        An expired plan is not resolved: the person is asked again rather than
        having a day-old answer silently reused for a fresh score.
        """
        statement_hash = _statement_hash(statement)
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM score_plans WHERE conversation_id = ? AND statement_hash = ? "
                "AND status != 'open' ORDER BY updated_at DESC LIMIT 1",
                (conversation_id, statement_hash),
            ).fetchone()
        if row is None:
            return None
        plan = self._score_plan_from_row(row)
        return None if plan.is_expired() else plan

    def answer_score_plan(self, plan_id: str, answers: list[str]) -> ScorePlan:
        """Resolve a plan with the person's answers, one per question asked."""
        plan = self._require_score_plan(plan_id)
        cleaned = [str(answer).strip() for answer in answers or []]
        if not cleaned or any(not answer for answer in cleaned):
            raise MemoryError("every question needs an answer, or skip the plan with a reason")
        if len(cleaned) != len(plan.questions):
            raise MemoryError(
                f"this plan asked {len(plan.questions)} questions; provide one answer for each"
            )
        return self._resolve_score_plan(plan, answers=cleaned, skips=[], skip_reason=None)

    def skip_score_plan(self, plan_id: str, reason: str) -> ScorePlan:
        """Resolve a plan as skipped, with a reason that says what would change it."""
        plan = self._require_score_plan(plan_id)
        cleaned = str(reason or "").strip()
        if not cleaned:
            raise MemoryError("a skip needs a reason: what would you need to believe this instead?")
        skips = [ClaimSkip(question=question, reason=cleaned) for question in plan.questions]
        return self._resolve_score_plan(plan, answers=[], skips=skips, skip_reason=cleaned)

    def _resolve_score_plan(
        self,
        plan: ScorePlan,
        *,
        answers: list[str],
        skips: list[ClaimSkip],
        skip_reason: str | None,
    ) -> ScorePlan:
        now = _now()
        status = "answered" if answers else "skipped"
        with self._lock, self._connection:
            self._connection.execute(
                "UPDATE score_plans SET status = ?, answers = ?, skips = ?, skip_reason = ?, "
                "updated_at = ? WHERE id = ?",
                (
                    status,
                    json.dumps(answers),
                    json.dumps([skip.model_dump(mode="json") for skip in skips]),
                    skip_reason,
                    now,
                    plan.id,
                ),
            )
        plan.status = status
        plan.answers = answers
        plan.skips = skips
        plan.skip_reason = skip_reason
        plan.updated_at = now
        return plan

    def _require_score_plan(self, plan_id: str) -> ScorePlan:
        plan = self.get_score_plan(plan_id)
        if plan is None:
            raise ScorePlanNotFoundError(plan_id)
        if plan.status != "open":
            raise MemoryError("this score plan is already resolved")
        if plan.is_expired():
            raise MemoryError("this score plan expired; ask again before scoring")
        return plan

    @staticmethod
    def _score_plan_from_row(row: sqlite3.Row) -> ScorePlan:
        skips: list[ClaimSkip] = []
        try:
            decoded = json.loads(row["skips"])
        except (TypeError, ValueError):
            decoded = []
        if isinstance(decoded, list):
            for entry in decoded:
                if isinstance(entry, dict) and entry.get("question"):
                    skips.append(
                        ClaimSkip(
                            question=str(entry.get("question", "")),
                            reason=str(entry.get("reason", "")),
                        )
                    )
        return ScorePlan(
            id=row["id"],
            conversation_id=row["conversation_id"],
            statement_hash=row["statement_hash"],
            statement=row["statement"],
            job_id=row["job_id"],
            importance=row["importance"],
            satisfaction=row["satisfaction"],
            questions=_json_values(row["questions"]),
            status=row["status"],
            answers=_json_values(row["answers"]),
            skips=skips,
            skip_reason=row["skip_reason"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
            expires_at=row["expires_at"],
        )

    # -- observations ------------------------------------------------------

    def list_observations(
        self,
        include_dismissed: bool = False,
        subject_type: str | None = None,
        subject_id: str | None = None,
    ) -> list[Observation]:
        clauses: list[str] = []
        params: list[Any] = []
        if not include_dismissed:
            clauses.append("status != ?")
            params.append("dismissed")
        if subject_type is not None:
            clauses.append("subject_type = ?")
            params.append(subject_type)
        if subject_id is not None:
            clauses.append("subject_id = ?")
            params.append(subject_id)
        query = "SELECT * FROM observations"
        if clauses:
            query += " WHERE " + " AND ".join(clauses)
        query += " ORDER BY created_at ASC, rowid ASC"
        with self._lock:
            rows = self._connection.execute(query, tuple(params)).fetchall()
        return [self._observation_from_row(row) for row in rows]

    def add_observation(
        self,
        kind: str,
        text: str,
        data: dict[str, Any] | None = None,
        status: str = "suggested",
        confidence: float = 0.5,
        source_turn: int | None = None,
        subject_type: str | None = None,
        subject_id: str | None = None,
    ) -> Observation:
        now = _now()
        clean_subject_type, clean_subject_id = _validate_subject(subject_type, subject_id)
        observation = Observation(
            id=uuid.uuid4().hex,
            kind=_validate_kind(kind),
            text=_validate_text(text),
            data=_validate_data(data),
            status=_validate_status(status),
            confidence=_validate_confidence(confidence),
            source_turn=source_turn,
            subject_type=clean_subject_type,
            subject_id=clean_subject_id,
            created_at=now,
            updated_at=now,
        )
        with self._lock, self._connection:
            existing = self._find_observation(
                observation.subject_type, observation.subject_id, observation.text
            )
            if existing is not None:
                # The same claim about the same subject is one row: refresh the
                # confidence and the timestamp instead of duplicating it.
                self._connection.execute(
                    "UPDATE observations SET confidence = ?, updated_at = ? WHERE id = ?",
                    (observation.confidence, observation.updated_at, existing.id),
                )
                row = self._connection.execute(
                    "SELECT * FROM observations WHERE id = ?", (existing.id,)
                ).fetchone()
                return self._observation_from_row(row)
            self._connection.execute(
                "INSERT INTO observations "
                "(id, kind, text, data, status, confidence, source_turn, "
                "subject_type, subject_id, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    observation.id,
                    observation.kind,
                    observation.text,
                    json.dumps(observation.data),
                    observation.status,
                    observation.confidence,
                    observation.source_turn,
                    observation.subject_type,
                    observation.subject_id,
                    observation.created_at,
                    observation.updated_at,
                ),
            )
        return observation

    def _find_observation(
        self, subject_type: str | None, subject_id: str | None, text: str
    ) -> Observation | None:
        """The row already carrying this exact claim about this exact subject."""
        if subject_type is None and subject_id is None:
            query = "SELECT * FROM observations WHERE subject_type IS NULL AND subject_id IS NULL"
            params: tuple[Any, ...] = ()
        else:
            query = "SELECT * FROM observations WHERE subject_type = ? AND subject_id = ?"
            params = (subject_type, subject_id)
        query += " AND text = ? ORDER BY created_at ASC, rowid ASC LIMIT 1"
        row = self._connection.execute(query, (*params, text)).fetchone()
        return self._observation_from_row(row) if row is not None else None

    def update_observation(
        self,
        observation_id: str,
        *,
        text: str | None = None,
        status: str | None = None,
        data: dict[str, Any] | None = None,
        confidence: float | None = None,
    ) -> Observation:
        updates: dict[str, Any] = {}
        if text is not None:
            updates["text"] = _validate_text(text)
        if status is not None:
            updates["status"] = _validate_status(status)
        if data is not None:
            updates["data"] = json.dumps(_validate_data(data))
        if confidence is not None:
            updates["confidence"] = _validate_confidence(confidence)

        with self._lock, self._connection:
            row = self._connection.execute(
                "SELECT * FROM observations WHERE id = ?", (observation_id,)
            ).fetchone()
            if row is None:
                raise ObservationNotFoundError(observation_id)

            if updates:
                updates["updated_at"] = _now()
                assignments = ", ".join(f"{column} = ?" for column in updates)
                self._connection.execute(
                    # Column names come from the fixed keys above, not user input.
                    f"UPDATE observations SET {assignments} WHERE id = ?",  # nosec B608
                    (*updates.values(), observation_id),
                )
            row = self._connection.execute(
                "SELECT * FROM observations WHERE id = ?", (observation_id,)
            ).fetchone()
        return self._observation_from_row(row)

    def delete_observation(self, observation_id: str) -> None:
        with self._lock, self._connection:
            cursor = self._connection.execute(
                "DELETE FROM observations WHERE id = ?", (observation_id,)
            )
            if cursor.rowcount == 0:
                raise ObservationNotFoundError(observation_id)

    def clear_memory(self) -> None:
        with self._lock, self._connection:
            self._connection.execute("DELETE FROM turn_citations")
            self._connection.execute("DELETE FROM turns")
            self._connection.execute("DELETE FROM observations")
            self._connection.execute("DELETE FROM conversations")

    # -- shares ------------------------------------------------------------

    def create_share(
        self,
        *,
        token_hash: str,
        artifact_kind: str,
        artifact_id: str,
        expires_at: str,
    ) -> Share:
        share = Share(
            id=f"shr_{uuid.uuid4().hex[:12]}",
            token_hash=token_hash,
            artifact_kind=artifact_kind,
            artifact_id=artifact_id,
            created_at=_now(),
            expires_at=expires_at,
        )
        with self._lock, self._connection:
            self._connection.execute(
                "INSERT INTO shares "
                "(id, token_hash, artifact_kind, artifact_id, created_at, expires_at, "
                " revoked_at, last_read_at) "
                "VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)",
                (
                    share.id,
                    share.token_hash,
                    share.artifact_kind,
                    share.artifact_id,
                    share.created_at,
                    share.expires_at,
                ),
            )
        return share

    def get_share(self, share_id: str) -> Share | None:
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM shares WHERE id = ?", (share_id,)
            ).fetchone()
        return None if row is None else self._share_from_row(row)

    def get_share_by_token_hash(self, token_hash: str) -> Share | None:
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM shares WHERE token_hash = ?", (token_hash,)
            ).fetchone()
        return None if row is None else self._share_from_row(row)

    def list_shares(self) -> list[Share]:
        with self._lock:
            rows = self._connection.execute(
                "SELECT * FROM shares ORDER BY created_at DESC, rowid DESC"
            ).fetchall()
        return [self._share_from_row(row) for row in rows]

    def revoke_share(self, share_id: str) -> bool:
        """Set ``revoked_at`` once. Idempotent: a second call changes nothing."""
        with self._lock, self._connection:
            cursor = self._connection.execute(
                "UPDATE shares SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL",
                (_now(), share_id),
            )
            if cursor.rowcount:
                return True
            exists = self._connection.execute(
                "SELECT 1 FROM shares WHERE id = ?", (share_id,)
            ).fetchone()
        return exists is not None

    def record_share_read(self, share_id: str) -> None:
        """Record that the owner's link was read. No reader identity is stored."""
        with self._lock, self._connection:
            self._connection.execute(
                "UPDATE shares SET last_read_at = ? WHERE id = ?",
                (_now(), share_id),
            )

    # -- prompt context ----------------------------------------------------

    def memory_context(self) -> str:
        """A bounded block of remembered context for the system prompt."""
        observations = self.list_observations(include_dismissed=False)
        confirmed = [item for item in observations if item.status == "confirmed"]
        suggested = [item for item in observations if item.status == "suggested"][
            :MAX_SUGGESTED_IN_CONTEXT
        ]

        lines: list[str] = []
        for item in [*confirmed, *suggested]:
            text = item.text[:MAX_CONTEXT_TEXT]
            subject = (
                f" [{item.subject_type} {item.subject_id}]"
                if item.subject_type and item.subject_id
                else ""
            )
            lines.append(f"- ({item.status}) [{item.kind}]{subject} {text}")

        if not lines:
            return ""

        block = (
            "What you already know about this product manager, from earlier "
            "conversations. Use it naturally; do not recite it back or mention "
            "that you have a memory store. Confirmed items are durable context. "
            "Suggested items are your working guesses and may be wrong.\n" + "\n".join(lines)
        )
        return block[:MAX_CONTEXT_CHARS]

    # -- row mapping -------------------------------------------------------

    @staticmethod
    def _conversation_from_row(row: sqlite3.Row) -> Conversation:
        keys = row.keys()
        return Conversation(
            id=row["id"],
            title=row["title"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
            head_id=row["head_id"] if "head_id" in keys else None,
        )

    @staticmethod
    def _turn_from_row(row: sqlite3.Row) -> Turn:
        keys = row.keys()
        return Turn(
            id=row["id"],
            conversation_id=row["conversation_id"],
            role=row["role"],
            content=row["content"],
            created_at=row["created_at"],
            message_id=row["message_id"] if "message_id" in keys else None,
            parent_id=row["parent_id"] if "parent_id" in keys else None,
        )

    @staticmethod
    def _citation_from_row(row: sqlite3.Row) -> TurnCitation:
        ids = _json_values(row["evidence_id"])
        names = _json_values(row["evidence_name"])
        sources = _json_values(row["source_name"])
        evidence: list[EvidenceSnapshot] = []
        for position, evidence_id in enumerate(ids):
            evidence.append(
                EvidenceSnapshot(
                    id=evidence_id,
                    name=names[position] if position < len(names) else evidence_id,
                    source_name=sources[position] if position < len(sources) else "",
                )
            )
        return TurnCitation(
            turn_id=row["turn_id"],
            claim_index=row["claim_index"],
            status=row["status"],
            evidence=evidence,
            reason=row["reason"],
        )

    @staticmethod
    def _share_from_row(row: sqlite3.Row) -> Share:
        keys = row.keys()
        return Share(
            id=row["id"],
            token_hash=row["token_hash"],
            artifact_kind=row["artifact_kind"],
            artifact_id=row["artifact_id"],
            created_at=row["created_at"],
            expires_at=row["expires_at"],
            revoked_at=row["revoked_at"] if "revoked_at" in keys else None,
            last_read_at=row["last_read_at"] if "last_read_at" in keys else None,
        )

    @staticmethod
    def _observation_from_row(row: sqlite3.Row) -> Observation:
        try:
            data = json.loads(row["data"])
        except (TypeError, json.JSONDecodeError):
            data = {}
        keys = row.keys()
        return Observation(
            id=row["id"],
            kind=row["kind"],
            text=row["text"],
            data=data if isinstance(data, dict) else {},
            status=row["status"],
            confidence=row["confidence"],
            source_turn=row["source_turn"],
            subject_type=row["subject_type"] if "subject_type" in keys else None,
            subject_id=row["subject_id"] if "subject_id" in keys else None,
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )


__all__ = [
    "MAX_CONTEXT_CHARS",
    "MAX_CONVERSATIONS",
    "MAX_SCORE_PLAN_QUESTIONS",
    "MAX_SUGGESTED_IN_CONTEXT",
    "MIN_SCORE_PLAN_QUESTIONS",
    "OBSERVATION_KINDS",
    "OBSERVATION_STATUSES",
    "OBSERVATION_SUBJECT_TYPES",
    "SCORE_PLAN_TTL_SECONDS",
    "Conversation",
    "ConversationNotFoundError",
    "MemoryError",
    "Observation",
    "ObservationNotFoundError",
    "ScorePlan",
    "ScorePlanNotFoundError",
    "Share",
    "StudioMemory",
    "Turn",
    "TurnCitation",
    "default_db_path",
]
