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
import math
import re
import sqlite3
import threading
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from agentic_odi_core import Brief, ClaimCheck, ClaimSkip
from agentic_odi_core.errors import SchemaVersionError, StoreCorrupt
from agentic_odi_core.integrity import ensure_intact
from agentic_odi_core.migrations import Migration, current_version, migrate
from agentic_odi_core.paths import default_studio_db_path

from agentic_odi_studio_api.studio.claims import (
    EVIDENCE_NO_LONGER_STORED,
    Claim,
    EvidenceSnapshot,
    split_claims,
)

OBSERVATION_KINDS: frozenset[str] = frozenset(
    {
        "career",
        "opportunity",
        "business",
        "customer",
        "constraint",
        "decision",
        "stakeholder",
        "evidence",
        "preference",
        "other",
    }
)
#: The same set under the name the memory screen uses, kept so a caller written
#: against the older spelling keeps working.
OBSERVATION_CATEGORIES: frozenset[str] = OBSERVATION_KINDS
OBSERVATION_STATUSES: frozenset[str] = frozenset({"suggested", "confirmed", "dismissed"})
#: What an observation may be about. An observation with no subject is legal:
#: it is a note about the person or the work as a whole.
OBSERVATION_SUBJECT_TYPES: frozenset[str] = frozenset({"job", "step", "outcome", "evidence"})
TURN_ROLES: frozenset[str] = frozenset({"user", "assistant", "system", "tool"})
#: The two verdicts a person can give a reply.
FEEDBACK_TYPES: frozenset[str] = frozenset({"positive", "negative"})

MAX_TEXT = 2_000
MAX_CONTEXT_TEXT = 500
MAX_CONTEXT_CHARS = 4_000
MAX_SUGGESTED_IN_CONTEXT = 10

#: How many threads the history list carries. The switcher's full UI (#408)
#: owns paging; this slice shows the recent ones and stops.
MAX_CONVERSATIONS = 20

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
#: or the basis is opinion rather than evidence. Whole words only, so "current"
#: in "current team size" and "now" in "know" cannot stand in for evidence.
_WORKAROUND_HINTS = re.compile(r"\b(?:workarounds?|work[\s-]+around)\b")
_COST_HINTS = re.compile(
    r"\b(?:cost|costs|costing|costly|pay|pays|paying|paid|spend|spends|spending|"
    r"price|prices|priced|pricing|budget|budgets|charge|charges|charged|fee|fees|"
    r"expense|expenses)\b"
)
_TIME_HINTS = re.compile(r"\b(?:today|currently|right now|now|day to day|these days)\b")

_SYNTHESIZED_TURN_ID_RE = re.compile(r"^turn-(0|[1-9][0-9]*)$")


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


def _json_parts(raw: Any) -> list[dict[str, Any]]:
    """Parts as stored, one JSON array per row; a bad row reads as none."""
    if not raw:
        return []
    try:
        loaded = json.loads(raw)
    except (TypeError, ValueError):
        return []
    if not isinstance(loaded, list):
        return []
    return [part for part in loaded if isinstance(part, dict)]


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
    #: Archived threads stay readable but leave the rail.
    archived: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "title": self.title,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "head_id": self.head_id,
            "archived": self.archived,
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
    #: The ordered surfaces the client renders, so a reload is not a plainer
    #: version of the thread it replaced.
    parts: list[dict[str, Any]] = field(default_factory=list)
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
            "parts": [dict(part) for part in self.parts],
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
    #: The conversation and message a remembered fact came from, so a person can
    #: see where the agent picked it up.
    conversation_id: str | None = None
    source_message_id: str | None = None
    subject_type: str | None = None
    subject_id: str | None = None
    created_at: str = ""
    updated_at: str = ""

    @property
    def category(self) -> str:
        """The kind under the name the memory screen has always shown."""
        return self.kind

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "kind": self.kind,
            #: The same value under the name the memory screen shows.
            "category": self.kind,
            "conversation_id": self.conversation_id,
            "source_message_id": self.source_message_id,
            "text": self.text,
            "data": self.data,
            # Stored as ``suggested``; the screen calls an unconfirmed fact
            # ``proposed``, and that is what a client acts on.
            "status": "proposed" if self.status == "suggested" else self.status,
            "confidence": self.confidence,
            "source_turn": self.source_turn,
            "subject_type": self.subject_type,
            "subject_id": self.subject_id,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
        }


@dataclass
class Thesis:
    id: str
    outcome_id: str
    job_id: str
    statement: str
    rationale: str = ""
    importance: float = 5.0
    satisfaction: float = 5.0
    opportunity_score: float = 5.0
    created_at: str = ""
    updated_at: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "outcome_id": self.outcome_id,
            "job_id": self.job_id,
            "statement": self.statement,
            "rationale": self.rationale,
            "importance": self.importance,
            "satisfaction": self.satisfaction,
            "opportunity_score": self.opportunity_score,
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
class Feedback:
    """One person's verdict on one reply. Local only, never sent anywhere."""

    id: str
    conversation_id: str
    message_id: str
    type: str
    comment: str | None
    created_at: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "conversation_id": self.conversation_id,
            "message_id": self.message_id,
            "type": self.type,
            "comment": self.comment,
            "created_at": self.created_at,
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
    head_id TEXT,
    archived INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS studio_preferences (
    key TEXT PRIMARY KEY,
    value TEXT
);

CREATE TABLE IF NOT EXISTS turns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL,
    message_id TEXT,
    parent_id TEXT,
    parts TEXT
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
    conversation_id TEXT,
    source_message_id TEXT,
    subject_type TEXT,
    subject_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS theses (
    id TEXT PRIMARY KEY,
    outcome_id TEXT,
    job_id TEXT,
    statement TEXT NOT NULL,
    rationale TEXT NOT NULL DEFAULT '',
    importance REAL NOT NULL DEFAULT 5.0,
    satisfaction REAL NOT NULL DEFAULT 5.0,
    opportunity_score REAL NOT NULL DEFAULT 5.0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS theses_by_outcome ON theses(outcome_id);
CREATE INDEX IF NOT EXISTS theses_by_job ON theses(job_id);
-- A thesis is identified by the outcome it bets on and the moment it was saved,
-- so re-posting a migrated thesis updates nothing and adds no duplicate.
CREATE UNIQUE INDEX IF NOT EXISTS theses_by_outcome_created ON theses(outcome_id, created_at);
CREATE INDEX IF NOT EXISTS observations_by_status ON observations(status);

CREATE TABLE IF NOT EXISTS brief (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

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

CREATE TABLE IF NOT EXISTS message_feedback (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL UNIQUE,
    type TEXT NOT NULL,
    comment TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS feedback_by_created ON message_feedback(created_at);

CREATE TABLE IF NOT EXISTS idempotency_receipts (
    method TEXT NOT NULL,
    path TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    status_code INTEGER NOT NULL,
    body BLOB NOT NULL,
    headers TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (method, path, idempotency_key)
);

CREATE TABLE IF NOT EXISTS outcome_idempotency (
    key TEXT PRIMARY KEY,
    outcome TEXT NOT NULL,
    created_at TEXT NOT NULL
);
"""


#: Columns added after the first release, as migration 1. A database created by
#: an older build is upgraded in place: nothing is dropped and no data is
#: rewritten. The index on the message id is migration 2, kept separate so a
#: step that only adds an index is its own entry rather than a re-run on open.
_ADDED_COLUMNS: tuple[tuple[str, str, str], ...] = (
    ("conversations", "head_id", "TEXT"),
    ("conversations", "archived", "INTEGER NOT NULL DEFAULT 0"),
    ("turns", "message_id", "TEXT"),
    ("turns", "parent_id", "TEXT"),
    ("turns", "parts", "TEXT"),
    ("observations", "conversation_id", "TEXT"),
    ("observations", "source_message_id", "TEXT"),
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


def _studio_migration_3(connection: sqlite3.Connection) -> None:
    """Store the questions that must be answered before a Studio score is written."""
    connection.execute(
        """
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
        )
        """
    )
    connection.execute(
        "CREATE INDEX IF NOT EXISTS score_plans_by_statement "
        "ON score_plans(conversation_id, statement_hash)"
    )


def _studio_migration_4(connection: sqlite3.Connection) -> None:
    """Remember the outcome a capture key already stored, so a replay is a read."""
    connection.execute(
        "CREATE TABLE IF NOT EXISTS outcome_idempotency (\n"
        "    key TEXT PRIMARY KEY,\n"
        "    outcome TEXT NOT NULL,\n"
        "    created_at TEXT NOT NULL\n"
        ")"
    )


#: Every step for ``studio.db``, keyed by the version it produces. The runner in
#: ``agentic_odi_core.migrations`` applies the steps newer than the file records.
STUDIO_MIGRATIONS: tuple[Migration, ...] = (
    Migration(
        1, "Add head_id, message_id, parent_id, and observation subjects.", _studio_migration_1
    ),
    Migration(2, "Index turns by conversation and message id.", _studio_migration_2),
    Migration(3, "Add score_plans for the two-turn Studio score gate.", _studio_migration_3),
    Migration(
        4,
        "Remember a capture's idempotency key with the outcome it stored.",
        _studio_migration_4,
    ),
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
    # The screen's word for an unconfirmed fact is ``proposed``; one status is
    # stored for it however it was asked for.
    if status == "proposed":
        status = "suggested"
    if status not in OBSERVATION_STATUSES:
        raise MemoryError(f"unknown observation status: {status}")
    return status


def _validate_feedback_type(kind: str) -> str:
    if kind not in FEEDBACK_TYPES:
        raise MemoryError(f"unknown feedback type: {kind}")
    return kind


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
    if not any(_asks_about_workaround(question) for question in cleaned):
        raise MemoryError(
            "a score plan needs at least one question about the current workaround or what it costs"
        )
    return cleaned


def _asks_about_workaround(question: str) -> bool:
    """Whether this question asks about today's workaround or what it costs.

    Naming the workaround is enough. Otherwise the question has to name a price
    **and** a time: "what does that cost you today" passes, "who feels this most
    sharply today" does not.
    """
    text = _normalize_statement(question)
    if _WORKAROUND_HINTS.search(text):
        return True
    return bool(_COST_HINTS.search(text)) and bool(_TIME_HINTS.search(text))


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

    def __init__(self, path: str | Path | None = None, *, import_legacy: bool = False) -> None:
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
                self._refuse_future_version(current_version(self._connection))
            self._connection.execute("PRAGMA foreign_keys = ON")
            if not self._memory:
                self._connection.execute("PRAGMA journal_mode = WAL")
                # Another process may be mid-write; wait for it briefly rather
                # than failing the turn with "database is locked".
                self._connection.execute("PRAGMA busy_timeout = 5000")
            with self._connection:
                self._connection.executescript(_SCHEMA)
                migrate(self._connection, STUDIO_MIGRATIONS, label="Your Studio memory")
            if not self._memory and (import_legacy or path is not None):
                # A pre-core ``studio.db`` is moved in once, then renamed. The
                # store opened on that very file never imports it: that would
                # empty a live conversation log.
                _import_legacy(self._connection, str(self.db_path), default_db_path())
        except sqlite3.DatabaseError as exc:
            self._connection.close()
            raise StoreCorrupt(str(self.db_path), [str(exc)], label="Your Studio memory") from exc
        except BaseException:
            self._connection.close()
            raise

    def _refuse_future_version(self, version: int) -> None:
        """Stop on a store from a newer build, before anything writes to it."""
        target = max((step.version for step in STUDIO_MIGRATIONS), default=0)
        if version > target:
            raise SchemaVersionError(
                f"the store at {self.db_path} was written by a newer build "
                f"(schema v{version}); this build supports schema "
                f"v{target}. Run `odi update` to upgrade, "
                "or use the newer build."
            )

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

    def get_preference(self, key: str) -> str | None:
        with self._lock:
            row = self._connection.execute(
                "SELECT value FROM studio_preferences WHERE key = ?", (key,)
            ).fetchone()
            return None if row is None else row["value"]

    def set_preference(self, key: str, value: str | None) -> None:
        with self._lock, self._connection:
            if value is None:
                self._connection.execute("DELETE FROM studio_preferences WHERE key = ?", (key,))
            else:
                self._connection.execute(
                    "INSERT INTO studio_preferences (key, value) VALUES (?, ?) "
                    "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    (key, value),
                )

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
                 WHERE conversations.archived = 0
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
        parts: list[dict[str, Any]] | None = None,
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

            # A client retry resends the same message_id: that is one turn
            # arriving twice, not two turns. Return the row already stored
            # (first write wins) instead of forking the transcript.
            if message_id:
                existing_turn = self._connection.execute(
                    "SELECT id FROM turns WHERE conversation_id = ? AND message_id = ? "
                    "ORDER BY id ASC LIMIT 1",
                    (conversation_id, message_id),
                ).fetchone()
                if existing_turn is not None:
                    return int(existing_turn[0])

            if parent_id is not None and not self._turn_exists(conversation_id, parent_id):
                raise MemoryError(f"unknown parent turn: {parent_id}")

            cursor = self._connection.execute(
                "INSERT INTO turns "
                "(conversation_id, role, content, created_at, message_id, parent_id, parts) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    conversation_id,
                    role,
                    content,
                    now,
                    message_id,
                    parent_id,
                    json.dumps(list(parts or [])),
                ),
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

    def add_citations(self, turn: int | Turn, claims: list[Claim]) -> None:
        """Store one row per claim, idempotently.

        A duplicate retry rewrites the same rows instead of stacking new ones.
        The turn itself is accepted as well as its row id, because a caller
        that just stored one holds the object and not the number.
        """
        if isinstance(turn, bool):
            raise MemoryError("turn must be a row id or Turn, not a boolean")
        if isinstance(turn, int):
            turn_id = turn
        elif isinstance(turn, Turn):
            turn_id = turn.id
        else:
            raise MemoryError("turn must be a row id or Turn")
        if isinstance(turn_id, bool) or not isinstance(turn_id, int):
            raise MemoryError("turn id must be an integer")
        with self._lock, self._connection:
            exists = self._connection.execute(
                "SELECT 1 FROM turns WHERE id = ?", (turn_id,)
            ).fetchone()
            if exists is None:
                raise MemoryError(f"unknown turn: {turn_id}")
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

    def citations_for_turn(
        self,
        turn_id: int,
        resolve: Callable[[str], object | None] | None = None,
    ) -> list[TurnCitation]:
        """Stored citations, re-checked against the live store when asked.

        Classification is read-only: a citation whose evidence is gone reads as
        ``unavailable`` for this response only. The row is never rewritten,
        because the evidence may come back (a restored backup, a re-import).
        """
        with self._lock:
            rows = self._connection.execute(
                "SELECT * FROM turn_citations WHERE turn_id = ? ORDER BY claim_index ASC",
                (turn_id,),
            ).fetchall()
        citations = [self._citation_from_row(row) for row in rows]
        if resolve is None:
            return citations
        return [self._reclassify(citation, resolve) for citation in citations]

    @staticmethod
    def _reclassify(
        citation: TurnCitation, resolve: Callable[[str], object | None]
    ) -> TurnCitation:
        if citation.status != "cited":
            return citation
        if all(resolve(snapshot.id) is not None for snapshot in citation.evidence):
            return citation
        return TurnCitation(
            turn_id=citation.turn_id,
            claim_index=citation.claim_index,
            status="unavailable",
            evidence=citation.evidence,
            reason=EVIDENCE_NO_LONGER_STORED,
        )

    def claims_for_turn(
        self, turn: Turn, resolve: Callable[[str], object | None] | None = None
    ) -> list[Claim]:
        """Attach stored citations to a turn by splitting its content again.

        A mismatch in counts means the content and its citations disagree; the
        citations are dropped rather than attached to the wrong sentence.
        """
        rows = self.citations_for_turn(turn.id, resolve=resolve)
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
            if head_id is not None and not self._turn_exists(conversation_id, head_id):
                raise MemoryError(f"unknown head turn: {head_id}")
            self._connection.execute(
                "UPDATE conversations SET head_id = ?, updated_at = ? WHERE id = ?",
                (head_id, now, conversation_id),
            )
        return self._updated_conversation(conversation_id)

    def _turn_exists(self, conversation_id: str, turn_ref: str) -> bool:
        """Return whether ``turn_ref`` resolves to a turn in ``conversation_id``.

        Matches a stored ``message_id`` or the synthesized ``turn-<row id>``
        that :meth:`conversation_tree` exposes for legacy rows without one.
        """
        row = self._connection.execute(
            "SELECT 1 FROM turns WHERE conversation_id = ? AND message_id = ? LIMIT 1",
            (conversation_id, turn_ref),
        ).fetchone()
        if row is not None:
            return True
        match = _SYNTHESIZED_TURN_ID_RE.fullmatch(turn_ref)
        if match is None:
            return False
        legacy = self._connection.execute(
            "SELECT 1 FROM turns WHERE conversation_id = ? AND id = ? AND message_id IS NULL "
            "LIMIT 1",
            (conversation_id, int(match.group(1))),
        ).fetchone()
        return legacy is not None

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

    def set_archived(self, conversation_id: str, archived: bool) -> Conversation:
        """Take a thread out of the rail without destroying it."""
        now = _now()
        with self._lock, self._connection:
            exists = self._connection.execute(
                "SELECT 1 FROM conversations WHERE id = ?", (conversation_id,)
            ).fetchone()
            if exists is None:
                raise ConversationNotFoundError(conversation_id)
            self._connection.execute(
                "UPDATE conversations SET archived = ?, updated_at = ? WHERE id = ?",
                (1 if archived else 0, now, conversation_id),
            )
        return self._updated_conversation(conversation_id)

    def delete_conversation(self, conversation_id: str) -> None:
        """Remove a conversation and everything hanging off it, in one transaction.

        ``turns`` and ``turn_citations`` reference their parents with
        ``ON DELETE CASCADE`` and ``PRAGMA foreign_keys`` is on, so the single
        delete takes the turns and their citations with it. An unknown id is a
        not-found, not a silent success: the caller asked to destroy something
        that was not there. A fact remembered in the thread has no foreign key
        to the conversation, so its rows are removed by the thread column.
        """
        with self._lock, self._connection:
            self._connection.execute(
                "DELETE FROM observations WHERE conversation_id = ?", (conversation_id,)
            )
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

    def conversation_tree(
        self,
        conversation_id: str,
        resolve: Callable[[str], object | None] | None = None,
    ) -> list[Turn]:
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
            turn.claims = self.claims_for_turn(turn, resolve=resolve)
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

        Re-opening the same statement for the same job in the same conversation
        replaces any still-open plan for it rather than stacking a second one:
        one statement has one live interrogation per job at a time.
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
            existing = self._connection.execute(
                "SELECT id, job_id FROM score_plans WHERE conversation_id = ? "
                "AND statement_hash = ? AND status = 'open'",
                (conversation_id, statement_hash),
            ).fetchall()
            for row in existing:
                if row["job_id"] == job_id:
                    self._connection.execute("DELETE FROM score_plans WHERE id = ?", (row["id"],))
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

    def open_score_plan_for(
        self, conversation_id: str, statement: str, job_id: str | None = None
    ) -> ScorePlan | None:
        """The live open plan for this statement and job, if one is waiting."""
        statement_hash = _statement_hash(statement)
        with self._lock:
            rows = self._connection.execute(
                "SELECT * FROM score_plans WHERE conversation_id = ? AND statement_hash = ? "
                "AND status = 'open' ORDER BY updated_at DESC",
                (conversation_id, statement_hash),
            ).fetchall()
        for row in rows:
            plan = self._score_plan_from_row(row)
            if plan.job_id == job_id and not plan.is_expired():
                return plan
        return None

    def get_score_plan(self, plan_id: str) -> ScorePlan | None:
        with self._lock:
            row = self._connection.execute(
                "SELECT * FROM score_plans WHERE id = ?", (plan_id,)
            ).fetchone()
        return self._score_plan_from_row(row) if row is not None else None

    def resolved_score_plan(
        self, conversation_id: str, statement: str, job_id: str | None = None
    ) -> ScorePlan | None:
        """The resolved, unexpired plan for this statement, or ``None``.

        An expired plan is not resolved: the person is asked again rather than
        having a day-old answer silently reused for a fresh score. A live open
        plan blocks an older answer for the same statement, so fresh questions
        cannot be routed around, and a plan for one job never answers a score on
        another: two jobs can carry the same outcome statement.
        """
        statement_hash = _statement_hash(statement)
        with self._lock:
            rows = self._connection.execute(
                "SELECT * FROM score_plans WHERE conversation_id = ? AND statement_hash = ? "
                "ORDER BY updated_at DESC",
                (conversation_id, statement_hash),
            ).fetchall()
        plans = [self._score_plan_from_row(row) for row in rows]
        # A plan answers only the job it was opened for (or a score with no job
        # when the plan itself names no job); answers never cross between jobs.
        covers = [plan for plan in plans if plan.job_id == job_id]
        if any(plan.status == "open" and not plan.is_expired() for plan in covers):
            return None
        for plan in covers:
            if plan.status != "open" and not plan.is_expired():
                return plan
        return None

    def recent_resolved_score_plans(self, conversation_id: str, limit: int = 5) -> list[ScorePlan]:
        """The latest unexpired resolved plans, newest first, so the model can read them.

        The answers a person gave are the reason a score exists; without them in
        context the next turn can only see the number. A stale plan is left out:
        the person is asked again rather than the old answers read as given.
        """
        with self._lock:
            rows = self._connection.execute(
                "SELECT * FROM score_plans WHERE conversation_id = ? AND status != 'open' "
                "ORDER BY updated_at DESC",
                (conversation_id,),
            ).fetchall()
        plans = [self._score_plan_from_row(row) for row in rows]
        return [plan for plan in plans if not plan.is_expired()][:limit]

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
            # The open check and the write are one statement: two overlapping
            # answers cannot both see "open" and let the later one overwrite the
            # earlier, accepted set.
            cursor = self._connection.execute(
                "UPDATE score_plans SET status = ?, answers = ?, skips = ?, skip_reason = ?, "
                "updated_at = ? WHERE id = ? AND status = 'open'",
                (
                    status,
                    json.dumps(answers),
                    json.dumps([skip.model_dump(mode="json") for skip in skips]),
                    skip_reason,
                    now,
                    plan.id,
                ),
            )
            if cursor.rowcount == 0:
                raise MemoryError("this score plan is already resolved")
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

    # -- brief -------------------------------------------------------------

    def get_brief(self) -> Brief | None:
        """The standing context, or None before anything was saved."""
        with self._lock:
            row = self._connection.execute(
                "SELECT data FROM brief WHERE id = ?", ("brief",)
            ).fetchone()
        if row is None:
            return None
        try:
            return Brief.model_validate_json(row["data"])
        except ValueError:
            return None

    def save_brief(self, values: dict[str, Any]) -> Brief:
        """Replace the standing context; the client sends the whole block."""
        brief = Brief(**values)
        with self._lock, self._connection:
            self._connection.execute(
                "INSERT OR REPLACE INTO brief (id, data, updated_at) VALUES (?, ?, ?)",
                ("brief", brief.model_dump_json(), _now()),
            )
        return brief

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
        conversation_id: str | None = None,
        source_message_id: str | None = None,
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
            conversation_id=conversation_id,
            source_message_id=source_message_id,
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
                "conversation_id, source_message_id, subject_type, subject_id, "
                "created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    observation.id,
                    observation.kind,
                    observation.text,
                    json.dumps(observation.data),
                    observation.status,
                    observation.confidence,
                    observation.source_turn,
                    observation.conversation_id,
                    observation.source_message_id,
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
        """The live row already carrying this exact claim about this exact subject.

        Dismissed rows are history, not dedupe targets: when the only prior
        assertion was dismissed, ``add_observation`` inserts a fresh row
        instead of resurrecting (and returning) the dead one.
        """
        if subject_type is None and subject_id is None:
            query = "SELECT * FROM observations WHERE subject_type IS NULL AND subject_id IS NULL"
            params: tuple[Any, ...] = ()
        else:
            query = "SELECT * FROM observations WHERE subject_type = ? AND subject_id = ?"
            params = (subject_type, subject_id)
        query += (
            " AND text = ? AND status != 'dismissed' ORDER BY created_at ASC, rowid ASC LIMIT 1"
        )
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

            # A text edit rewrites this row's dedupe identity: refuse to
            # create a second live row for a claim another live row already
            # carries (the invariant add_observation enforces on insert).
            # Dismissed rows are not dedupe targets.
            new_text = updates.get("text")
            if new_text is not None and new_text != row["text"]:
                subject_type = row["subject_type"] if "subject_type" in row.keys() else None
                subject_id = row["subject_id"] if "subject_id" in row.keys() else None
                if subject_type is None and subject_id is None:
                    conflict = self._connection.execute(
                        "SELECT id FROM observations WHERE id != ?"
                        " AND subject_type IS NULL AND subject_id IS NULL"
                        " AND text = ? AND status != 'dismissed' LIMIT 1",
                        (observation_id, new_text),
                    ).fetchone()
                else:
                    conflict = self._connection.execute(
                        "SELECT id FROM observations WHERE id != ?"
                        " AND subject_type = ? AND subject_id = ?"
                        " AND text = ? AND status != 'dismissed' LIMIT 1",
                        (observation_id, subject_type, subject_id, new_text),
                    ).fetchone()
                if conflict is not None:
                    raise MemoryError(
                        f"another observation already states {new_text!r} for this subject"
                    )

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

    def list_theses(self) -> list[Thesis]:
        with self._lock:
            rows = self._connection.execute(
                "SELECT * FROM theses ORDER BY created_at DESC"
            ).fetchall()
        return [self._thesis_from_row(row) for row in rows]

    def add_thesis(
        self,
        outcome_id: str,
        job_id: str,
        statement: str,
        rationale: str = "",
        importance: float = 5.0,
        satisfaction: float = 5.0,
        *,
        opportunity_score: float,
        created_at: str | None = None,
    ) -> Thesis:
        """Record one bet on an outcome, once.

        The scores are the caller's recomputation from the live outcome, never a
        number the browser sent. ``(outcome_id, created_at)`` is the idempotency
        key: posting the same bet again returns the row already stored instead of
        a second copy, which is what makes re-running the browser migration safe.
        """
        now = _now()
        stamped = created_at or now
        # Clamps alone fabricate values from NaN (min/max return the other
        # operand) and pass NaN opportunity into sqlite as NULL: require
        # finite numbers first, then keep the finite-range clamp.
        importance_value = float(importance)
        satisfaction_value = float(satisfaction)
        opportunity_value = float(opportunity_score)
        if not (
            math.isfinite(importance_value)
            and math.isfinite(satisfaction_value)
            and math.isfinite(opportunity_value)
        ):
            raise MemoryError("thesis scores must be finite numbers")
        thesis = Thesis(
            id=uuid.uuid4().hex,
            outcome_id=outcome_id,
            job_id=job_id,
            statement=statement[:2000],
            rationale=rationale[:1000],
            importance=max(1.0, min(10.0, importance_value)),
            satisfaction=max(1.0, min(10.0, satisfaction_value)),
            opportunity_score=opportunity_value,
            created_at=stamped,
            updated_at=now,
        )
        with self._lock, self._connection:
            self._connection.execute(
                "INSERT INTO theses "
                "(id, outcome_id, job_id, statement, rationale, importance, satisfaction, opportunity_score, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(outcome_id, created_at) DO NOTHING",
                (
                    thesis.id,
                    thesis.outcome_id,
                    thesis.job_id,
                    thesis.statement,
                    thesis.rationale,
                    thesis.importance,
                    thesis.satisfaction,
                    thesis.opportunity_score,
                    thesis.created_at,
                    thesis.updated_at,
                ),
            )
            row = self._connection.execute(
                "SELECT * FROM theses WHERE outcome_id = ? AND created_at = ?",
                (outcome_id, stamped),
            ).fetchone()
        return self._thesis_from_row(row)

    def delete_thesis(self, thesis_id: str) -> None:
        with self._lock, self._connection:
            cursor = self._connection.execute("DELETE FROM theses WHERE id = ?", (thesis_id,))
            if cursor.rowcount == 0:
                raise MemoryError(f"Thesis {thesis_id} not found")

    def clear_memory(self) -> None:
        with self._lock, self._connection:
            self._connection.execute("DELETE FROM turn_citations")
            self._connection.execute("DELETE FROM turns")
            self._connection.execute("DELETE FROM observations")
            self._connection.execute("DELETE FROM theses")
            self._connection.execute("DELETE FROM message_feedback")
            self._connection.execute(
                "DELETE FROM idempotency_receipts WHERE method = ? AND path = ?",
                ("POST", "/api/feedback"),
            )
            self._connection.execute("DELETE FROM conversations")
            self._connection.execute("DELETE FROM outcome_idempotency")
            # Forget everything means everything: the standing brief (else
            # re-injected into chat context) and every share link (else a
            # forgotten workspace stays reachable by token) go too.
            self._connection.execute("DELETE FROM brief")
            self._connection.execute("DELETE FROM shares")
            self._connection.execute(
                "DELETE FROM studio_preferences WHERE key = ?",
                ("active_conversation_id",),
            )

    # -- capture idempotency -----------------------------------------------

    def get_idempotent_outcome(self, key: str) -> dict[str, Any] | None:
        """The outcome a capture key already stored, or ``None`` if it is new.

        A replayed capture carries the key minted at capture time, so a request
        whose response was lost is a read of what the first request stored —
        never a second outcome.
        """
        with self._lock:
            row = self._connection.execute(
                "SELECT outcome FROM outcome_idempotency WHERE key = ?", (key,)
            ).fetchone()
        if row is None:
            return None
        try:
            stored = json.loads(row["outcome"])
        except (TypeError, ValueError):
            # A damaged row must not turn a capture into a 500: fall through and
            # let the request store its outcome again.
            return None
        return stored if isinstance(stored, dict) else None

    def remember_idempotent_outcome(self, key: str, outcome: dict[str, Any]) -> None:
        """Keep the first outcome stored for ``key``; a later store is ignored."""
        with self._lock, self._connection:
            self._connection.execute(
                "INSERT OR IGNORE INTO outcome_idempotency (key, outcome, created_at) "
                "VALUES (?, ?, ?)",
                (key, json.dumps(outcome, sort_keys=True), _now()),
            )

    # -- message feedback --------------------------------------------------

    def record_feedback(
        self,
        *,
        conversation_id: str,
        message_id: str,
        type: str,
        comment: str | None = None,
    ) -> Feedback:
        """Store one verdict on one reply, replacing any earlier verdict.

        ``message_id`` is unique, so rating a reply a second time overwrites the
        first verdict rather than stacking a second row.
        """
        clean_type = _validate_feedback_type(type)
        clean_comment = None
        if comment is not None:
            stripped = comment.strip()
            clean_comment = stripped[:MAX_CONTEXT_TEXT] if stripped else None
        feedback = Feedback(
            id=uuid.uuid4().hex,
            conversation_id=conversation_id,
            message_id=message_id,
            type=clean_type,
            comment=clean_comment,
            created_at=_now(),
        )
        with self._lock, self._connection:
            self._connection.execute(
                "INSERT OR REPLACE INTO message_feedback "
                "(id, conversation_id, message_id, type, comment, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (
                    feedback.id,
                    feedback.conversation_id,
                    feedback.message_id,
                    feedback.type,
                    feedback.comment,
                    feedback.created_at,
                ),
            )
        return feedback

    def list_feedback(self, conversation_id: str | None = None) -> list[Feedback]:
        """The stored verdicts, newest first, optionally for one conversation."""
        query = "SELECT * FROM message_feedback"
        params: tuple[Any, ...] = ()
        if conversation_id is not None:
            query += " WHERE conversation_id = ?"
            params = (conversation_id,)
        query += " ORDER BY created_at DESC, rowid DESC"
        with self._lock:
            rows = self._connection.execute(query, params).fetchall()
        return [self._feedback_from_row(row) for row in rows]

    @staticmethod
    def _feedback_from_row(row: sqlite3.Row) -> Feedback:
        return Feedback(
            id=row["id"],
            conversation_id=row["conversation_id"],
            message_id=row["message_id"],
            type=row["type"],
            comment=row["comment"],
            created_at=row["created_at"],
        )

    def feedback_summary(self, since: str | None = None) -> dict[str, int]:
        """Counts by verdict, from rows only — never estimated.

        The summary is computed over stored rows; an empty store yields zeroes
        for both verdicts rather than a guess.
        """
        query = "SELECT type, COUNT(*) AS count FROM message_feedback"
        params: tuple[Any, ...] = ()
        if since is not None:
            query += " WHERE created_at >= ?"
            params = (since,)
        query += " GROUP BY type"
        counts = {kind: 0 for kind in FEEDBACK_TYPES}
        with self._lock:
            rows = self._connection.execute(query, params).fetchall()
        for row in rows:
            counts[row["type"]] = int(row["count"])
        return counts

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

    # -- idempotency receipts -----------------------------------------------

    def get_idempotency_receipt(
        self, method: str, path: str, key: str
    ) -> tuple[int, bytes, dict[str, str]] | None:
        """Return a stored successful response for ``(method, path, key)``, if any."""
        with self._lock:
            row = self._connection.execute(
                "SELECT status_code, body, headers FROM idempotency_receipts "
                "WHERE method = ? AND path = ? AND idempotency_key = ?",
                (method, path, key),
            ).fetchone()
            if row is None:
                return None
            raw_headers = json.loads(row["headers"])
            headers = (
                {str(k): str(v) for k, v in raw_headers.items()}
                if isinstance(raw_headers, dict)
                else {}
            )
            return int(row["status_code"]), bytes(row["body"]), headers

    def put_idempotency_receipt(
        self,
        method: str,
        path: str,
        key: str,
        status_code: int,
        body: bytes,
        headers: dict[str, str],
    ) -> None:
        """Persist a successful response so retries replay it across restarts."""
        with self._lock, self._connection:
            self._connection.execute(
                "INSERT OR IGNORE INTO idempotency_receipts "
                "(method, path, idempotency_key, status_code, body, headers, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (method, path, key, status_code, body, json.dumps(headers), _now()),
            )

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
            archived=bool(row["archived"]) if "archived" in keys else False,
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
            parts=_json_parts(row["parts"]) if "parts" in keys else [],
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
            conversation_id=row["conversation_id"] if "conversation_id" in keys else None,
            source_message_id=(row["source_message_id"] if "source_message_id" in keys else None),
            subject_type=row["subject_type"] if "subject_type" in keys else None,
            subject_id=row["subject_id"] if "subject_id" in keys else None,
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )

    @staticmethod
    def _thesis_from_row(row: sqlite3.Row) -> Thesis:
        return Thesis(
            id=row["id"],
            outcome_id=row["outcome_id"],
            job_id=row["job_id"],
            statement=row["statement"],
            rationale=row["rationale"],
            importance=row["importance"],
            satisfaction=row["satisfaction"],
            opportunity_score=row["opportunity_score"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )


#: The pre-core Studio tables, named literally so no SQL is built from a value.
_LEGACY_QUERIES = (
    ("conversations", "SELECT * FROM conversations ORDER BY rowid"),
    ("turns", "SELECT * FROM turns ORDER BY rowid"),
    ("observations", "SELECT * FROM observations ORDER BY rowid"),
)


def _read_legacy(path: Path) -> dict[str, list[dict[str, Any]]]:
    connection = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    connection.row_factory = sqlite3.Row
    try:
        tables = {
            str(row["name"])
            for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")
        }
        return {
            name: [dict(row) for row in connection.execute(sql)]
            for name, sql in _LEGACY_QUERIES
            if name in tables
        }
    finally:
        connection.close()


def _import_legacy(connection: sqlite3.Connection, live: str, path: Path) -> None:
    """Move a pre-core ``studio.db`` into this store, once.

    The file is renamed, not deleted, so a person who wants to undo the import
    still has what the sidecar used to keep.
    """
    if live != ":memory:":
        try:
            if Path(live).resolve() == path.resolve():
                return
        except OSError:
            return
    if not path.is_file():
        return
    imported = path.with_suffix(path.suffix + ".imported")
    if imported.exists():
        return
    try:
        rows = _read_legacy(path)
    except (sqlite3.Error, KeyError, TypeError, ValueError):
        return
    with connection:
        for table, _sql in _LEGACY_QUERIES:
            legacy_rows = rows.get(table) or []
            if not legacy_rows:
                continue
            columns = [
                str(row["name"])
                for row in connection.execute(f"PRAGMA table_info({table})").fetchall()
            ]
            usable = [column for column in columns if column in legacy_rows[0]]
            if not usable:
                continue
            placeholders = ", ".join("?" for _ in usable)
            statement = (
                f"INSERT OR IGNORE INTO {table} ({', '.join(usable)}) VALUES ({placeholders})"
            )
            for row in legacy_rows:
                row = dict(row)
                if table == "observations":
                    if row.get("kind") not in OBSERVATION_KINDS:
                        row["kind"] = "other"
                    status = row.get("status")
                    row["status"] = "suggested" if status == "proposed" else status
                connection.execute(statement, tuple(row[column] for column in usable))
    try:
        path.rename(imported)
    except OSError:
        return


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
    "Thesis",
    "Turn",
    "TurnCitation",
    "default_db_path",
]
