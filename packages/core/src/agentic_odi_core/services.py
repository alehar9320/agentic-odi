"""Service layer implementing business logic."""

from __future__ import annotations

import hashlib
import logging
import os
import uuid
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Literal, TypeVar

from pydantic import ValidationError as PydanticValidationError

from agentic_odi_core.briefing import Briefing, RunChange, RunResult, build_briefing
from agentic_odi_core.errors import AlreadyPromotedError, NotFoundError, ValidationError
from agentic_odi_core.evaluation import (
    OutcomeStatementError,
    classify_opportunity,
    evaluate_outcome_statement,
    n_advisory,
    require_outcome_statement,
)
from agentic_odi_core.freshness import is_stale
from agentic_odi_core.funnel import FIRST_OUTCOME, FIRST_SCORE, count_milestone
from agentic_odi_core.mapping import (
    HeuristicProposalStrategy,
    OutcomeProposal,
    ProposalStatus,
    ProposalStrategy,
)
from agentic_odi_core.models import (
    ALTERNATIVE_SOURCE_KINDS,
    JOB_STAGE_INDEX,
    JOB_STAGE_ORDER,
    SCORE_SNAPSHOT_NOTE_MAX,
    V2MOM,
    Alternative,
    AlternativeLink,
    Brief,
    BusinessValue,
    CandidateSolution,
    CandidateStatus,
    ClaimCheck,
    ClaimSkip,
    Conversation,
    CustomerOutcome,
    CustomerValue,
    Evidence,
    EvidenceItemType,
    Interview,
    InterviewQuote,
    Job,
    JobStage,
    Link,
    Message,
    MessageRole,
    Observation,
    ObservationCategory,
    ObservationStatus,
    Outcome,
    OutcomeAlignment,
    OutcomeCandidate,
    ScheduledWork,
    ScheduledWorkStatus,
    ScheduledWorkTriggerType,
    ScoreMethod,
    ScoreSnapshot,
    Segment,
    SegmentVerdict,
    Signal,
    SignalKind,
    Step,
    Strategy,
    StrategyKind,
    Study,
    StudyStatus,
    compute_opportunity_score,
    confidence_weighted_inputs,
    utc_now_iso,
)
from agentic_odi_core.repository import (
    Repository,
    compute_promotion_fingerprint,
    page,
)
from agentic_odi_core.segmentation import (
    MIN_OUTCOMES_PER_SEGMENT,
    OutcomeClusterStrategy,
    SegmentationStrategy,
    unclustered_outcomes,
)
from agentic_odi_core.similarity import DUPLICATE_THRESHOLD, find_duplicate_groups, normalize
from agentic_odi_core.stats import DEFAULT_SEED, opportunity_interval
from agentic_odi_core.strategy import propose_strategy as build_strategy
from agentic_odi_core.survey import SurveyPlan, aggregate_survey, parse_survey, plan_survey
from agentic_odi_core.traceability import (
    Objective,
    TraceabilityReport,
    compute_traceability_report,
    objective_key,
    objectives_from_v2mom,
)
from agentic_odi_core.trust import (
    IntervalProvenance,
    OutcomeDelta,
    build_survey_input_set,
    classify_confidence,
    outcome_delta,
    persisted_interval,
    rank_outcomes_honestly,
    retained_survey_inputs,
)

#: The two artifacts that carry a derivation stamp and a read-time ``stale`` flag.
_Artifact = TypeVar("_Artifact", Segment, Strategy)


log = logging.getLogger(__name__)


class JobNotFoundError(NotFoundError):
    def __init__(self, job_id: str) -> None:
        self.job_id = job_id
        super().__init__(job_id, "job")


class StepNotFoundError(NotFoundError):
    def __init__(self, step_id: str) -> None:
        self.step_id = step_id
        super().__init__(step_id, "step")


class OutcomeNotFoundError(NotFoundError):
    def __init__(self, outcome_id: str) -> None:
        self.outcome_id = outcome_id
        super().__init__(outcome_id, "outcome")


class CustomerOutcomeNotFoundError(NotFoundError):
    def __init__(self, outcome_id: str) -> None:
        self.outcome_id = outcome_id
        super().__init__(outcome_id, "customer_outcome")


class AlternativeNotFoundError(NotFoundError):
    def __init__(self, alternative_id: str) -> None:
        self.alternative_id = alternative_id
        super().__init__(alternative_id, "alternative")


class StudyNotFoundError(NotFoundError):
    """Raised when a study id does not resolve."""

    def __init__(self, study_id: str, hint: str | None = None) -> None:
        self.study_id = study_id
        super().__init__(study_id, "study", hint)


class ScheduledWorkNotFoundError(NotFoundError, ValueError):
    """Raised when scheduled work cannot be located.

    Also a :class:`ValueError`, because the caller supplied an id that does not
    resolve — an invalid argument value.
    """

    def __init__(self, work_id: str, hint: str | None = None) -> None:
        self.work_id = work_id
        super().__init__(work_id, "scheduled work", hint)


class EvidenceNotFoundError(NotFoundError, ValueError):
    """Raised when an evidence record cannot be located.

    Also a :class:`ValueError`, because the caller supplied an id that does not
    resolve — an invalid argument value.
    """

    def __init__(self, evidence_id: str, hint: str | None = None) -> None:
        self.evidence_id = evidence_id
        super().__init__(evidence_id, "evidence", hint)


class ConversationNotFoundError(NotFoundError):
    def __init__(self, conversation_id: str) -> None:
        self.conversation_id = conversation_id
        super().__init__(conversation_id, "conversation")


class ObservationNotFoundError(NotFoundError):
    def __init__(self, observation_id: str) -> None:
        self.observation_id = observation_id
        super().__init__(observation_id, "observation")


class ValueOutOfRangeError(ValidationError):
    pass


class SignalNotFoundError(NotFoundError):
    def __init__(self, signal_id: str) -> None:
        self.signal_id = signal_id
        super().__init__(signal_id, "signal")


class SegmentNotFoundError(NotFoundError, ValueError):
    """Raised when a segment id does not resolve.

    Also a :class:`ValueError`, because the caller supplied an id that does not
    resolve — an invalid argument value.
    """

    def __init__(self, segment_id: str, hint: str | None = None) -> None:
        self.segment_id = segment_id
        super().__init__(segment_id, "segment", hint)


class StrategyNotFoundError(NotFoundError, ValueError):
    """Raised when a strategy id does not resolve."""

    def __init__(self, strategy_id: str, hint: str | None = None) -> None:
        self.strategy_id = strategy_id
        super().__init__(strategy_id, "strategy", hint)


class NoStrategyEvidenceError(ValidationError):
    """No strategic path has evidence behind it.

    Raised instead of returning a strategy built on nothing: a bet the data does
    not support is the fabrication Stage 6 exists to avoid.
    """


DEFAULT_SIGNAL_DAILY_CAP = 20

_SEVERITY_RANK: dict[str, int] = {"info": 0, "notice": 1, "urgent": 2}


@dataclass
class SignalBudget:
    """The attention budget: a daily cap on surfaced signals and a floor.

    Signals past the cap are still recorded but marked ``suppressed``, so the
    badge never counts them. ``urgent`` signals bypass the cap entirely — a cap
    that can be silenced by an emergency is not a budget.
    """

    daily_cap: int = DEFAULT_SIGNAL_DAILY_CAP
    min_severity: str = "info"

    @classmethod
    def from_env(cls) -> SignalBudget:
        raw = os.environ.get("AGENTIC_ODI_SIGNAL_BUDGET", "")
        try:
            cap = int(raw) if raw else DEFAULT_SIGNAL_DAILY_CAP
        except ValueError:
            cap = DEFAULT_SIGNAL_DAILY_CAP
        return cls(daily_cap=max(cap, 0))

    def surfaces(self, severity: str, surfaced_today: int) -> bool:
        if severity == "urgent":
            return True
        if _SEVERITY_RANK[severity] < _SEVERITY_RANK[self.min_severity]:
            return False
        return surfaced_today < self.daily_cap


class SnapshotNoteError(ValueOutOfRangeError):
    """A score snapshot note is longer than the allowed limit.

    A subclass of :class:`ValueOutOfRangeError` so callers that already handle
    an out-of-range value keep working, while the note path can report the
    limit by name.
    """


def _solution_state(
    pairs: list[tuple[Alternative, AlternativeLink]],
) -> Literal["yes", "no_linked_nothing", "no_link_at_all"]:
    """The one solution-state rule every surface reads (M2-07 / M2-07.2).

    Only ``yes`` records a solution: any linked alternative whose kind is not
    ``nothing``. ``no_linked_nothing`` means we asked and the customer uses
    nothing today; ``no_link_at_all`` means we have not asked. The rule lives in
    one place so the brief, the CLI and the Studio facet cannot disagree, and so
    an empty inventory is never read as evidence of no solution.
    """
    if not pairs:
        return "no_link_at_all"
    if any(alternative.kind != "nothing" for alternative, _ in pairs):
        return "yes"
    return "no_linked_nothing"


def _validate_snapshot_note(note: str | None) -> str | None:
    """Reject an over-long note before any score mutation is attempted."""
    if note is not None and len(note) > SCORE_SNAPSHOT_NOTE_MAX:
        raise SnapshotNoteError(f"note must be {SCORE_SNAPSHOT_NOTE_MAX} characters or fewer")
    return note


def _snapshot_from_outcome(outcome: Outcome, note: str | None = None) -> ScoreSnapshot:
    """Capture an accepted outcome's score, sample and method as one snapshot.

    The single place a snapshot is built, so every score-mutating path records
    the same shape. A snapshot stores the companions of the score, because a
    history of bare numbers cannot answer "did the evidence change or the
    estimate?".
    """
    return ScoreSnapshot(
        outcome_id=outcome.id,
        importance=outcome.importance,
        satisfaction=outcome.satisfaction,
        opportunity_score=outcome.opportunity_score,
        importance_n=outcome.importance_n,
        satisfaction_n=outcome.satisfaction_n,
        method=outcome.score_method,
        note=note,
    )


class InterviewNotFoundError(NotFoundError):
    def __init__(self, interview_id: str) -> None:
        self.interview_id = interview_id
        super().__init__(interview_id, "interview")


class QuoteNotFoundError(NotFoundError):
    def __init__(self, quote_id: str) -> None:
        self.quote_id = quote_id
        super().__init__(quote_id, "quote")


class CandidateNotFoundError(NotFoundError):
    def __init__(self, candidate_id: str) -> None:
        self.candidate_id = candidate_id
        super().__init__(candidate_id, "outcome candidate")


class InvalidOutcomeStatementError(OutcomeStatementError):
    """A statement does not match the ODI desired-outcome format.

    Carries the individual issues so the caller can show the fix next to the
    field that needs it instead of a single opaque message.
    """

    def __init__(self, verdict: dict[str, Any]) -> None:
        super().__init__(verdict)


class ClaimCheckError(ValidationError):
    """A claim check does not record the questions behind a score.

    Raised when a check is empty, an answer has no question behind it, or a
    skip carries no reason. Each message names the fix so the agent can ask
    again instead of writing the score anyway.
    """


def require_claim_check(check: ClaimCheck | dict[str, Any] | None) -> ClaimCheck | None:
    """Validate a claim check, or pass ``None`` through unchanged.

    ``None`` is legal: an outcome may be captured unscored or without a
    recorded interrogation. A check that *is* supplied must be honest — it
    names at least one question, every answer rests on a question that was
    asked, and every skip carries a reason. A malformed check is reported as a
    :class:`ClaimCheckError` naming the fix, not as a raw model error.
    """
    if check is None:
        return None
    if not isinstance(check, ClaimCheck):
        try:
            check = ClaimCheck.model_validate(check)
        except PydanticValidationError as exc:
            raise ClaimCheckError(
                "claim_check is malformed; pass asked/answers/skips with each skip "
                f"carrying a reason. {exc}"
            ) from exc
    if not check.asked and not check.answers and not check.skips:
        raise ClaimCheckError(
            "A claim check must record at least one question; ask the customer before scoring."
        )
    if len(check.answers) > len(check.asked):
        raise ClaimCheckError(
            "Every answer must answer a question that was asked; "
            "do not invent answers to satisfy the check."
        )
    for answer in check.answers:
        if not answer.strip():
            raise ClaimCheckError("An answer cannot be blank.")
    for skip in check.skips:
        if not skip.reason.strip():
            raise ClaimCheckError(
                f"A skip needs a reason: the question {skip.question!r} was skipped with none."
            )
    return check


def manual_claim_check(
    reason: str = "Score entered by hand; no customer questions were asked.",
) -> ClaimCheck:
    """The provenance of a by-hand score: a skip with its reason.

    A person typing two numbers into a form is not an interview. Recording
    that honestly keeps a manual score from borrowing the confidence of an
    interrogated one: nothing was ``asked``, the verification is skipped, and
    the reason says why.
    """
    return ClaimCheck(
        skips=[ClaimSkip(question="Was this score produced by asking the customer?", reason=reason)]
    )


def _first_line(text: str) -> str:
    for line in text.splitlines():
        stripped = line.strip()
        if stripped:
            return stripped
    return ""


_TITLE_LENGTH = 80


def _now_iso() -> str:
    """A JSON-safe timestamp, since updates travel to the event log as payloads."""
    return datetime.now(timezone.utc).isoformat()


def _describe_run_error(exc: BaseException, limit: int = 500) -> str:
    """The exception's type and message, truncated — never a traceback or payload.

    A scheduled run's failure is shown to the person, so it carries only what
    names the problem: ``RuntimeError: model unreachable``. Tracebacks and the
    request payload are deliberately dropped.
    """
    message = str(exc).strip()
    text = f"{type(exc).__name__}: {message}" if message else type(exc).__name__
    if len(text) > limit:
        text = text[: limit - 1] + "…"
    return text


def _opportunity_crossing(before: float | None, after: float | None) -> tuple[str, str] | None:
    """Did the opportunity score enter or leave the underserved bucket?

    The line is ``classify_opportunity``'s, not a second threshold: underserved
    is strictly above 10, so a score that climbs onto exactly 10 has crossed
    nothing and one that moves from 10 to 11 has. Entering is urgent — a real
    unserved opportunity just surfaced; leaving is a notice.
    """
    was = classify_opportunity(before)
    now = classify_opportunity(after)
    if was != "underserved" and now == "underserved":
        return ("up", "urgent")
    if was == "underserved" and now != "underserved":
        return ("down", "notice")
    return None


def _reject_estimate_with_a_sample(
    method: str, importance_n: int | None, satisfaction_n: int | None
) -> None:
    """Refuse a sample count on an estimate.

    A count above one means people were asked; an estimate cannot have asked
    them. Mirrors the model validator so the service fails with the same message
    the model would, on both the create and partial-update paths.
    """
    if method == "estimate" and ((importance_n or 0) > 1 or (satisfaction_n or 0) > 1):
        raise ValueOutOfRangeError(
            "score_method 'estimate' cannot carry a sample count above 1; "
            "use 'survey' or 'import' when people were asked"
        )


def _candidate_status(value: Any) -> CandidateStatus:
    """Coerce a solution status, naming the accepted values when it is unknown."""
    try:
        return CandidateStatus(value)
    except ValueError:
        accepted = ", ".join(status.value for status in CandidateStatus)
        raise ValidationError(
            f"Unknown solution status {value!r}; use one of: {accepted}."
        ) from None


class ODIService:
    def __init__(
        self,
        repo: Repository,
        budget: SignalBudget | None = None,
        segmentation: SegmentationStrategy | None = None,
    ) -> None:
        self.repo = repo
        #: ``None`` re-reads ``AGENTIC_ODI_SIGNAL_BUDGET`` per signal so a
        #: long-running sidecar picks up a changed cap without a restart.
        self.budget = budget
        #: ``None`` uses the deterministic outcome-cluster strategy, rebuilt per
        #: call so it sees the job map as it stands at that moment.
        self.segmentation = segmentation

    def record_signal(
        self,
        kind: SignalKind,
        title: str,
        subject_kind: str | None = None,
        subject_id: str | None = None,
        severity: str = "info",
        detail: str | None = None,
        discriminator: str = "",
        source_event_id: int | None = None,
    ) -> Signal:
        """Record one fact. A signal with the same fingerprint already exists.

        ``discriminator`` is the thing that changed (a new score, a record id) and
        ``source_event_id`` the store event that carried the change. The fingerprint
        is sha256 over ``kind|subject_kind|subject_id|discriminator``, with the source
        id appended when one is given. Naming the change and not only the value it
        landed on is what lets a second move to the same score be its own signal,
        while a retry of one change stays one signal. Without a source id the
        fingerprint is exactly what it was before, so stored signals still dedupe.
        """
        fact = [kind.value, subject_kind or "", subject_id or "", discriminator]
        if source_event_id is not None:
            fact.append(str(source_event_id))
        fingerprint = hashlib.sha256("|".join(fact).encode("utf-8")).hexdigest()
        for existing in self.repo.signals.values():
            if existing.fingerprint == fingerprint:
                return existing
        budget = self.budget or SignalBudget.from_env()
        today = datetime.now(timezone.utc).date()
        surfaced_today = sum(
            1
            for signal in self.repo.signals.values()
            if signal.created_at.date() == today
            and not signal.suppressed
            and signal.severity != "urgent"
        )
        signal = Signal(
            kind=kind,
            title=title[:120],
            detail=detail,
            subject_kind=subject_kind,  # type: ignore[arg-type]
            subject_id=subject_id,
            severity=severity,  # type: ignore[arg-type]
            suppressed=not budget.surfaces(severity, surfaced_today),
            fingerprint=fingerprint,
        )
        return self.repo.add_signal(signal)

    def list_signals(self, unread_only: bool = False, limit: int = 50) -> list[Signal]:
        return self.repo.list_signals(unread_only=unread_only, limit=limit)

    def mark_signal_read(self, signal_id: str) -> Signal:
        signal = self.repo.mark_signal_read(signal_id)
        if signal is None:
            raise SignalNotFoundError(signal_id)
        return signal

    def dismiss_signal(self, signal_id: str) -> Signal:
        signal = self.repo.dismiss_signal(signal_id)
        if signal is None:
            raise SignalNotFoundError(signal_id)
        return signal

    def count_unread_signals(self) -> int:
        return self.repo.count_unread_signals()

    def add_job(self, name: str, description: str | None = None) -> Job:
        job = Job(name=name, description=description)
        job = self.repo.add_job(job)
        self.record_signal(
            SignalKind.JOB_ADDED,
            f'Job added: "{job.name}"',
            subject_kind="job",
            subject_id=job.id,
            discriminator=job.id,
        )
        return job

    def get_jobs(self, limit: int | None = None, offset: int = 0) -> list[Job]:
        return self.repo.list_jobs(limit=limit, offset=offset)

    def get_job(self, job_id: str) -> Job | None:
        return self.repo.get_job(job_id)

    def get_step(self, step_id: str) -> Step | None:
        return self.repo.get_step(step_id)

    def get_outcome(self, outcome_id: str) -> Outcome | None:
        return self.repo.get_outcome(outcome_id)

    def update_job(self, job_id: str, updates: dict[str, Any]) -> Job:
        res = self.repo.update_job(job_id, updates)
        if not res:
            raise JobNotFoundError(job_id)
        return res

    def delete_job(self, job_id: str) -> None:
        ok = self.repo.delete_job(job_id)
        if not ok:
            raise JobNotFoundError(job_id)

    def update_step(self, step_id: str, updates: dict[str, Any]) -> Step:
        res = self.repo.update_step(step_id, updates)
        if not res:
            raise StepNotFoundError(step_id)
        if "stage" in updates:
            self._emit_job_map_completed(res.job_id)
        return res

    def delete_step(self, step_id: str) -> None:
        ok = self.repo.delete_step(step_id)
        if not ok:
            raise StepNotFoundError(step_id)

    def update_outcome(
        self,
        outcome_id: str,
        updates: dict[str, Any],
        note: str | None = None,
    ) -> Outcome:
        existing = self.repo.get_outcome(outcome_id)
        if existing is None:
            raise OutcomeNotFoundError(outcome_id)
        study_id = updates.get("study_id")
        if study_id is not None:
            self._validate_study_scope(existing, study_id)
        statement = updates.get("statement", existing.statement)
        importance = updates.get("importance", existing.importance)
        satisfaction = updates.get("satisfaction", existing.satisfaction)
        if importance is not None and not (1.0 <= importance <= 10.0):
            raise ValueOutOfRangeError("importance must be between 1.0 and 10.0")
        if satisfaction is not None and not (1.0 <= satisfaction <= 10.0):
            raise ValueOutOfRangeError("satisfaction must be between 1.0 and 10.0")
        # Validate the whole resulting record, not just the patched fields: a
        # partial update that switches a survey to an estimate must still be
        # rejected when the untouched count would then be invalid.
        method = updates.get("score_method", existing.score_method)
        importance_n = updates.get("importance_n", existing.importance_n)
        satisfaction_n = updates.get("satisfaction_n", existing.satisfaction_n)
        _reject_estimate_with_a_sample(method, importance_n, satisfaction_n)
        _validate_snapshot_note(note)
        require_outcome_statement(statement)
        updates = dict(updates)
        trace = self._resolve_objective_links(updates.pop("objectives", None))
        if trace is not None:
            updates["trace"] = trace
        if importance is not None and satisfaction is not None:
            updates["opportunity_score"] = compute_opportunity_score(importance, satisfaction)
        else:
            updates["opportunity_score"] = None
        # A band describes one exact score, method and sample. When any of
        # those change, the old band is stale unless the caller supplied both
        # endpoints fresh and the new score lies inside them: clear it in the
        # same write rather than letting a new number carry an old range.
        # Echoing a stale endpoint back (or only one side) does not describe
        # the new score, so it clears exactly like an omission.
        score_changed = (importance, satisfaction) != (
            existing.importance,
            existing.satisfaction,
        )
        method_changed = method != existing.score_method
        sample_changed = (importance_n, satisfaction_n) != (
            existing.importance_n,
            existing.satisfaction_n,
        )
        if score_changed or method_changed or sample_changed:
            new_score = updates["opportunity_score"]
            supplied_low = updates.get("opportunity_low")
            supplied_high = updates.get("opportunity_high")
            fresh_band = (
                "opportunity_low" in updates
                and "opportunity_high" in updates
                and supplied_low is not None
                and supplied_high is not None
                and new_score is not None
                and supplied_low <= new_score <= supplied_high
            )
            has_band = (
                existing.opportunity_low is not None
                or "opportunity_low" in updates
                or "opportunity_high" in updates
            )
            if not fresh_band and has_band:
                updates["opportunity_low"] = None
                updates["opportunity_high"] = None
                updates["interval_n"] = None
                # The retained paired inputs described the band that was just
                # invalidated. Keeping them would let a later reader reproduce a
                # band for a score that no longer exists, so they go with it.
                if existing.opportunity_low is not None:
                    self.repo.delete_survey_input_set(outcome_id)
        res = self.repo.update_outcome(outcome_id, updates)
        if not res:
            raise OutcomeNotFoundError(outcome_id)
        self._emit_outcome_updates(existing, res)
        self._record_score_snapshot(res, note)
        self._count_outcome_milestones(res)
        return res

    def get_outcome_delta(self, outcome_id: str, since: str | None = None) -> OutcomeDelta:
        """The signed change across an outcome's recorded snapshots (B6.1).

        Reads the recorded snapshots rather than regenerating a series, so the
        delta is a subtraction over the same history a reviewer can see.
        """
        history = self.get_score_history(outcome_id)
        return outcome_delta(history, since)

    def get_outcome_interval(self, outcome_id: str) -> IntervalProvenance | None:
        """The stored band and its provenance, or ``None`` for a no-band score (B3.2).

        Reads the persisted ``opportunity_low``/``opportunity_high`` off the
        outcome together with the recorded sample, seed, confidence level and
        computed-at, and marks the band stale when a later accepted snapshot
        moved the score it was computed from. ``None`` means the outcome carries
        no band at all — an estimate or an unscored outcome — which is a
        distinct state from a band, and never a zero-width one.
        """
        outcome = self.get_outcome(outcome_id)
        if outcome is None:
            raise OutcomeNotFoundError(outcome_id)
        if outcome.opportunity_low is None or outcome.opportunity_high is None:
            return None
        history = self.repo.list_score_snapshots(outcome_id)
        return persisted_interval(outcome, history)

    def rank_outcomes_for_job(self, job_id: str) -> dict[str, Any]:
        """Partition and rank a job's outcomes by evidence strength (B4/B4.1).

        One shared read for the landscape, ``odi top`` and ``odi coverage``, so
        the CLI, the API and the SPA cannot disagree. Returns measured, thin and
        none sections whose union is the input set; within a section, outcomes
        are ordered by the low end of the band (falling back to the point score)
        descending. Unscored outcomes stay in the ``none`` section, never sorted
        as a zero.
        """
        if self.repo.get_job(job_id) is None:
            raise JobNotFoundError(job_id)
        outcomes = self.repo.get_outcomes(job_id)
        sections: dict[str, list[dict[str, Any]]] = {"measured": [], "thin": [], "none": []}
        for outcome in rank_outcomes_honestly(outcomes):
            sections[classify_confidence(outcome)].append(self._ranking_entry(outcome))
        return {
            "job_id": job_id,
            "sections": sections,
            "counts": {
                "measured": len(sections["measured"]),
                "thin": len(sections["thin"]),
                "none": len(sections["none"]),
                "total": len(outcomes),
            },
        }

    def _ranking_entry(self, outcome: Outcome) -> dict[str, Any]:
        """The shared ranking entry: score, band, sample, method and advisory (B4)."""
        advisory = n_advisory(outcome)
        return {
            "id": outcome.id,
            "statement": outcome.statement,
            "opportunity_score": outcome.opportunity_score,
            "opportunity_low": outcome.opportunity_low,
            "opportunity_high": outcome.opportunity_high,
            "importance_n": outcome.importance_n,
            "satisfaction_n": outcome.satisfaction_n,
            "score_method": outcome.score_method,
            "confidence": classify_confidence(outcome),
            "advisory": (
                None
                if advisory is None
                else {
                    "n": advisory.n,
                    "threshold": advisory.threshold,
                    "method": advisory.method,
                    "dimension": advisory.dimension,
                    "message": advisory.message,
                }
            ),
        }

    def _survey_reference_index(self) -> tuple[set[str], dict[str, str | None]]:
        """The exact-match resolution tables for a survey import (B2).

        ``known_ids`` is every outcome id in the store; ``id_by_statement`` maps
        a statement to its single outcome id, or to ``None`` when the statement
        is ambiguous. Both are job-agnostic because an import may reference any
        outcome the store holds.
        """
        outcomes = [
            outcome for job in self.repo.list_jobs() for outcome in self.repo.get_outcomes(job.id)
        ]
        known_ids = {outcome.id for outcome in outcomes}
        id_by_statement: dict[str, str | None] = {}
        for outcome in outcomes:
            if outcome.statement in id_by_statement:
                id_by_statement[outcome.statement] = None  # ambiguous
            else:
                id_by_statement[outcome.statement] = outcome.id
        return known_ids, id_by_statement

    def get_survey_import_plan(
        self,
        rows: list[dict[str, Any]],
        *,
        confirmed_matches: dict[str, str] | None = None,
    ) -> SurveyPlan:
        """Build a side-effect-free import plan that accounts for every row (B2.2).

        Resolves references against the whole store exactly as :meth:`import_survey`
        does, but writes nothing: the plan names each row's fate and line number,
        so a dry run prints the report the real run would produce.
        """
        known_ids, id_by_statement = self._survey_reference_index()
        return plan_survey(
            rows,
            id_by_statement=id_by_statement,
            known_ids=known_ids,
            confirmed_matches=confirmed_matches,
        )

    def commit_survey_import(
        self,
        rows: list[dict[str, Any]],
        *,
        confirmed_matches: dict[str, str] | None = None,
    ) -> dict[str, Outcome]:
        """Plan and write a survey import, refusing any unresolved row (B2.2).

        Re-plans from the same rows and writes only when every row is accepted,
        so a dry run and the real run agree and a partial write is impossible.
        """
        plan = self.get_survey_import_plan(rows, confirmed_matches=confirmed_matches)
        return self.commit_survey_plan(plan)

    def commit_survey_plan(self, plan: SurveyPlan) -> dict[str, Outcome]:
        """Write an already-reviewed, fully-accepted plan (B2.2).

        Refuses a plan with any rejected row, so a partial write is impossible:
        the caller must resolve or explicitly confirm every row first. Accepted
        rows land through the same band/sample path as :meth:`import_survey`.
        """
        if not plan.writable:
            rejected = ", ".join(f"line {row.line} ({row.status})" for row in plan.rejected)
            raise ValidationError(
                f"import plan has {len(plan.rejected)} unresolved row(s): {rejected}; "
                "resolve or confirm every row before writing"
            )
        observations: dict[str, list[tuple[float, float]]] = {}
        respondent_refs: dict[str, list[str]] = {}
        for response in plan.accepted:
            observations.setdefault(response.outcome_ref, []).append(
                (response.importance, response.satisfaction)
            )
            respondent_refs.setdefault(response.outcome_ref, []).append(response.respondent)
        updated: dict[str, Outcome] = {}
        for outcome_id, aggregate in plan.aggregates.items():
            if self.get_outcome(outcome_id) is None:
                raise OutcomeNotFoundError(outcome_id)
            updates: dict[str, Any] = {
                "importance": round(aggregate.importance_mean, 6),
                "satisfaction": round(aggregate.satisfaction_mean, 6),
                "importance_n": aggregate.n,
                "satisfaction_n": aggregate.n,
                "score_method": "survey",
            }
            updates.update(self._band_for(observations.get(outcome_id, [])))
            updated[outcome_id] = self.update_outcome(outcome_id, updates)
            self._retain_inputs(
                updated[outcome_id],
                observations.get(outcome_id, []),
                respondent_refs.get(outcome_id, []),
            )
        return updated

    def import_survey(
        self,
        rows: list[dict[str, Any]],
    ) -> dict[str, Outcome]:
        """Land a survey's per-outcome means on the matching outcomes (B2).

        Parses and aggregates first, so a malformed file or an unresolved
        reference fails before any outcome is written; then updates each outcome
        through :meth:`update_outcome` so all score validation still applies and
        the write records ``method='survey'`` with its per-dimension ``n`` and a
        band bootstrapped from the real paired responses. Nothing is written for
        a reference that does not resolve.
        """
        responses = parse_survey(rows)
        known_ids, id_by_statement = self._survey_reference_index()
        result = aggregate_survey(responses, id_by_statement=id_by_statement, known_ids=known_ids)

        # The band is bootstrapped from the paired responses, not from the mean,
        # so the correlation between the two dimensions survives.
        observations: dict[str, list[tuple[float, float]]] = {}
        respondent_refs: dict[str, list[str]] = {}
        for response in responses:
            outcome_id = (
                response.outcome_ref
                if response.outcome_ref_kind == "outcome_id"
                else id_by_statement[response.outcome_ref]
            )
            if outcome_id is None:
                continue
            observations.setdefault(outcome_id, []).append(
                (response.importance, response.satisfaction)
            )
            respondent_refs.setdefault(outcome_id, []).append(response.respondent)

        updated: dict[str, Outcome] = {}
        for outcome_id, aggregate in result.aggregates.items():
            existing = self.get_outcome(outcome_id)
            if existing is None:
                raise OutcomeNotFoundError(outcome_id)
            updates: dict[str, Any] = {
                "importance": round(aggregate.importance_mean, 6),
                "satisfaction": round(aggregate.satisfaction_mean, 6),
                "importance_n": aggregate.n,
                "satisfaction_n": aggregate.n,
                "score_method": "survey",
            }
            updates.update(self._band_for(observations.get(outcome_id, [])))
            updated[outcome_id] = self.update_outcome(outcome_id, updates)
            self._retain_inputs(
                updated[outcome_id],
                observations.get(outcome_id, []),
                respondent_refs.get(outcome_id, []),
            )
        return updated

    def _retain_inputs(
        self,
        outcome: Outcome,
        pairs: list[tuple[float, float]],
        respondent_refs: list[str],
    ) -> None:
        """Persist the accepted paired inputs a band is reproduced from (B3.1).

        Called only after the outcome write succeeded, so a refused or dry-run
        import retains nothing. The set is de-identified (opaque per-pair tokens,
        no names) and carries a versioned ref so the band can name its inputs.
        """
        if not pairs:
            return
        input_set = build_survey_input_set(outcome, pairs, respondent_refs=respondent_refs)
        self.repo.add_survey_input_set(input_set)

    def get_outcome_inputs(self, outcome_id: str) -> list[Any] | None:
        """The paired inputs a stored band was reproduced from (B3.1), or ``None``.

        Reads the persisted input set for the outcome. ``None`` means no input
        set is retained — a legacy or aggregate-only outcome — which is a
        distinct state from a retained set, and never an empty list that would
        read as "zero responses".
        """
        outcome = self.get_outcome(outcome_id)
        if outcome is None:
            raise OutcomeNotFoundError(outcome_id)
        input_set = self.repo.get_survey_input_set(outcome_id)
        if input_set is None:
            return None
        return retained_survey_inputs(input_set)

    def _band_for(self, observations: list[tuple[float, float]]) -> dict[str, Any]:
        """Compute the stored band and provenance from paired responses (B3/B3.2).

        Uses the real per-respondent pairs, not the aggregated mean: a bootstrap
        over the means would report a zero-width band for a spread-out sample.
        """
        if not observations:
            return {}
        importance = [pair[0] for pair in observations]
        satisfaction = [pair[1] for pair in observations]
        interval = opportunity_interval(importance, satisfaction)
        return {
            "opportunity_low": interval.low,
            "opportunity_high": interval.high,
            "interval_n": interval.n,
            "interval_seed": DEFAULT_SEED,
            "interval_confidence_level": interval.confidence_level,
            "interval_computed_at": utc_now_iso(),
        }

    def _count_outcome_milestones(self, outcome: Outcome) -> None:
        """Tell the onboarding funnel how far this workspace has got.

        Both milestones are first-ever-per-workspace, so offering them on every
        outcome is cheaper and truer than trying to remember which one was first.
        A score milestone needs both scores: an outcome with one is not yet a
        ranked opportunity, and the funnel must not claim it is.
        """
        count_milestone(self.repo, FIRST_OUTCOME)
        if outcome.importance is not None and outcome.satisfaction is not None:
            count_milestone(self.repo, FIRST_SCORE)

    def _emit_outcome_updates(self, before: Outcome, after: Outcome) -> None:
        #: The write that produced these facts: two changes landing on the same
        #: score are two changes, one change reported twice is one signal.
        source_event_id = self.repo.last_event_id()
        if before.importance != after.importance or before.satisfaction != after.satisfaction:
            self.record_signal(
                SignalKind.OUTCOME_SCORED,
                f'Outcome re-scored: "{after.statement[:60]}"',
                subject_kind="outcome",
                subject_id=after.id,
                detail=(
                    f"importance {before.importance} -> {after.importance}, "
                    f"satisfaction {before.satisfaction} -> {after.satisfaction}"
                ),
                discriminator=f"importance={after.importance},satisfaction={after.satisfaction}",
                source_event_id=source_event_id,
            )
        crossing = _opportunity_crossing(before.opportunity_score, after.opportunity_score)
        if crossing is not None:
            direction, severity = crossing
            self.record_signal(
                SignalKind.OPPORTUNITY_CROSSED,
                f"Opportunity score {before.opportunity_score} -> {after.opportunity_score} "
                f'({direction}): "{after.statement[:60]}"',
                subject_kind="outcome",
                subject_id=after.id,
                severity=severity,
                detail=f"{before.opportunity_score} -> {after.opportunity_score}",
                discriminator=f"{direction}:{after.opportunity_score}",
                source_event_id=source_event_id,
            )

    def _emit_job_map_completed(self, job_id: str) -> None:
        stages = {
            step.stage for step in self.repo.get_steps_for_job(job_id) if step.stage is not None
        }
        if len(stages) < len(JOB_STAGE_ORDER):
            return
        job = self.repo.get_job(job_id)
        label = job.name if job is not None else job_id
        self.record_signal(
            SignalKind.JOB_MAP_COMPLETED,
            f'Job map complete: "{label}" covers all {len(JOB_STAGE_ORDER)} stages',
            subject_kind="job",
            subject_id=job_id,
            severity="notice",
            discriminator="all-stages",
        )

    def _record_score_snapshot(self, outcome: Outcome, note: str | None = None) -> ScoreSnapshot:
        """Write one snapshot for an accepted score state.

        Called from every score-mutating path, so a future path cannot skip the
        history. The snapshot records the *accepted* state, so it is written
        after the mutation succeeds and never for a rejected one.
        """
        return self.repo.add_score_snapshot(_snapshot_from_outcome(outcome, note))

    def get_score_history(self, outcome_id: str) -> list[ScoreSnapshot]:
        """Return an outcome's snapshots in the order they were accepted."""
        if self.repo.get_outcome(outcome_id) is None:
            raise OutcomeNotFoundError(outcome_id)
        return self.repo.list_score_snapshots(outcome_id)

    def delete_outcome(self, outcome_id: str) -> None:
        ok = self.repo.delete_outcome(outcome_id)
        if not ok:
            raise OutcomeNotFoundError(outcome_id)

    def add_step(
        self,
        job_id: str,
        name: str,
        order: int,
        stage: JobStage | None = None,
        allow_empty_job_map: bool = False,
    ) -> Step:
        if self.repo.get_job(job_id) is None:
            raise JobNotFoundError(job_id)
        if not 1 <= order <= 8:
            raise ValueOutOfRangeError("Step order must be between 1 and 8 (Ulwick's job map).")
        existing_outcomes = self.repo.get_outcomes(job_id)
        existing_customer_outcomes = self.repo.list_customer_outcomes(job_id)
        if not existing_outcomes and not existing_customer_outcomes and not allow_empty_job_map:
            raise ValidationError(
                "Add at least one desired outcome before building the job map; "
                "outcomes are what give the steps their meaning. "
                "Use allow_empty_job_map=True to stage a map deliberately (audited)."
            )
        stage_index = JOB_STAGE_INDEX.get(stage) if stage is not None else None
        step = Step(
            id=str(uuid.uuid4()),
            job_id=job_id,
            name=name,
            order=order,
            stage=stage,
            stage_index=stage_index,
        )
        step = self.repo.add_step(step)
        self._emit_job_map_completed(job_id)
        return step

    def get_job_map(self, job_id: str, limit: int | None = None, offset: int = 0) -> list[Step]:
        # Sort by canonical stage_index when present, falling back to order:
        # a page of the map must be the first steps by stage, not whichever
        # steps happened to be stored first.
        steps = list(self.repo.get_steps_for_job(job_id))
        steps.sort(key=lambda s: (s.stage_index if s.stage_index is not None else 99, s.order))
        return page(steps, limit, offset)

    def _require_step_of_job(self, job_id: str, step_id: str | None) -> None:
        """A step given with a job must exist and belong to that job.

        Mirrors `add_evidence`'s coherence rule: existence alone is not
        enough, or Job A's outcome can attach to Job B's job-map step.
        """
        if step_id is None:
            return
        step = self.repo.get_step(step_id)
        if step is None:
            raise StepNotFoundError(step_id)
        if step.job_id != job_id:
            raise ValidationError("step_id does not belong to job_id")

    def add_outcome(
        self,
        job_id: str,
        statement: str,
        importance: float | None = None,
        satisfaction: float | None = None,
        step_id: str | None = None,
        validate_statement: bool = True,
        importance_n: int | None = None,
        satisfaction_n: int | None = None,
        score_method: ScoreMethod = "estimate",
        note: str | None = None,
        claim_check: ClaimCheck | dict[str, Any] | None = None,
        objectives: Sequence[Mapping[str, str]] | None = None,
    ) -> Outcome:
        if self.repo.get_job(job_id) is None:
            raise JobNotFoundError(job_id)
        self._require_step_of_job(job_id, step_id)
        if importance is not None and not (1.0 <= importance <= 10.0):
            raise ValueOutOfRangeError("importance must be between 1.0 and 10.0")
        if satisfaction is not None and not (1.0 <= satisfaction <= 10.0):
            raise ValueOutOfRangeError("satisfaction must be between 1.0 and 10.0")
        _reject_estimate_with_a_sample(score_method, importance_n, satisfaction_n)
        _validate_snapshot_note(note)
        if validate_statement:
            verdict = evaluate_outcome_statement(statement)
            if not verdict["valid"]:
                raise InvalidOutcomeStatementError(verdict)
        check = require_claim_check(claim_check)
        trace = self._resolve_objective_links(objectives) or []
        #: Unscored outcomes stay legal: a score is optional, and an outcome
        #: without one carries no opportunity_score to stand behind.
        if importance is not None and satisfaction is not None:
            opportunity_score: float | None = compute_opportunity_score(importance, satisfaction)
        else:
            opportunity_score = None
        outcome = Outcome(
            id=str(uuid.uuid4()),
            job_id=job_id,
            step_id=step_id,
            statement=statement,
            importance=importance,
            satisfaction=satisfaction,
            opportunity_score=opportunity_score,
            importance_n=importance_n,
            satisfaction_n=satisfaction_n,
            score_method=score_method,
            trace=trace,
            claim_check=check,
        )
        created = self.repo.add_outcome(outcome)
        self._record_score_snapshot(created, note)
        self._count_outcome_milestones(created)
        return created

    def get_outcomes(
        self,
        job_id: str,
        step_id: str | None = None,
        limit: int | None = None,
        offset: int = 0,
        sort: str = "opportunity_score",
    ) -> list[Outcome]:
        return self.repo.get_outcomes(job_id, step_id, limit=limit, offset=offset, sort=sort)

    # -- Studies: one named pass over a Job, and the wave inside it ----------

    def open_study(
        self, job_id: str, name: str, wave: int, method_notes: str | None = None
    ) -> Study:
        """Open a study — one named pass over a Job, at a given wave number.

        A study opens ``planned``; ``fielding`` and ``closed`` are later
        transitions and nothing here moves to them automatically. The same
        ``(job_id, name)`` may not repeat a wave, so an accidental re-run of a
        pass is refused while a deliberate later wave is expressible.
        """
        if self.repo.get_job(job_id) is None:
            raise JobNotFoundError(job_id)
        clash = next(
            (
                study
                for study in self.repo.list_studies(job_id)
                if study.name == name and study.wave == wave
            ),
            None,
        )
        if clash is not None:
            raise ValidationError(
                f"Study '{name}' already has wave {wave} for this job; open wave {wave + 1} instead."
            )
        study = Study(job_id=job_id, name=name, wave=wave, method_notes=method_notes)
        return self.repo.add_study(study)

    def close_study(self, study_id: str) -> Study:
        """Close a study once. A second close keeps the first ``closed_at``."""
        study = self.repo.get_study(study_id)
        if study is None:
            raise StudyNotFoundError(study_id)
        if study.status is StudyStatus.CLOSED:
            return study
        closed = self.repo.update_study(
            study_id,
            {
                "status": StudyStatus.CLOSED.value,
                "closed_at": datetime.now(timezone.utc).isoformat(),
            },
        )
        if closed is None:
            raise StudyNotFoundError(study_id)
        return closed

    def list_studies(self, job_id: str | None = None) -> list[Study]:
        return self.repo.list_studies(job_id=job_id)

    def get_study(self, study_id: str) -> Study:
        study = self.repo.get_study(study_id)
        if study is None:
            raise StudyNotFoundError(study_id, "open a study first")
        return study

    def _validate_study_scope(self, outcome: Outcome, study_id: str) -> None:
        study = self.repo.get_study(study_id)
        if study is None:
            raise StudyNotFoundError(study_id)
        if study.job_id != outcome.job_id:
            raise ValidationError(
                f"Study {study_id} belongs to job {study.job_id}, not the outcome's job "
                f"{outcome.job_id}; an outcome may only join a study of its own job."
            )

    def add_customer_outcome(
        self,
        job_id: str,
        customer_value: CustomerValue | dict[str, Any],
        business_value: BusinessValue | dict[str, Any],
        step_id: str | None = None,
        quote_id: str | None = None,
    ) -> CustomerOutcome:
        if self.repo.get_job(job_id) is None:
            raise JobNotFoundError(job_id)
        self._require_step_of_job(job_id, step_id)
        if isinstance(customer_value, dict):
            cv = CustomerValue.model_validate(customer_value)
        else:
            cv = customer_value
        if isinstance(business_value, dict):
            bv = BusinessValue.model_validate(business_value)
        else:
            bv = business_value
        co = CustomerOutcome(
            id=str(uuid.uuid4()),
            job_id=job_id,
            step_id=step_id,
            quote_id=quote_id,
            customer_value=cv,
            business_value=bv,
        )
        return self.repo.add_customer_outcome(co)

    def get_customer_outcome(self, outcome_id: str) -> CustomerOutcome:
        co = self.repo.get_customer_outcome(outcome_id)
        if not co:
            raise CustomerOutcomeNotFoundError(outcome_id)
        return co

    def list_customer_outcomes(
        self,
        job_id: str | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[CustomerOutcome]:
        return self.repo.list_customer_outcomes(job_id, limit=limit, offset=offset)

    def update_customer_outcome(self, outcome_id: str, updates: dict[str, Any]) -> CustomerOutcome:
        res = self.repo.update_customer_outcome(outcome_id, updates)
        if not res:
            raise CustomerOutcomeNotFoundError(outcome_id)
        return res

    def delete_customer_outcome(self, outcome_id: str) -> None:
        ok = self.repo.delete_customer_outcome(outcome_id)
        if not ok:
            raise CustomerOutcomeNotFoundError(outcome_id)

    def add_alternative(
        self,
        job_id: str,
        name: str,
        kind: str,
        notes: str | None = None,
        source_kind: str = "manual",
    ) -> Alternative:
        """Record what a customer uses today for one Job (M2-07).

        Never inferred from a score or an import: the caller supplies the
        customer's own inventory. An unknown job or an unapproved source_kind is
        refused rather than silently accepted.
        """
        if self.repo.get_job(job_id) is None:
            raise JobNotFoundError(job_id)
        if source_kind not in ALTERNATIVE_SOURCE_KINDS:
            raise ValidationError(
                f"source_kind {source_kind!r} is not one of {', '.join(ALTERNATIVE_SOURCE_KINDS)}"
            )
        alternative = Alternative(
            job_id=job_id, name=name, kind=kind, notes=notes, source_kind=source_kind
        )
        return self.repo.add_alternative(alternative)

    def get_alternative(self, alternative_id: str) -> Alternative:
        alternative = self.repo.get_alternative(alternative_id)
        if alternative is None:
            raise AlternativeNotFoundError(alternative_id)
        return alternative

    def list_alternatives(
        self, job_id: str | None = None, limit: int | None = None, offset: int = 0
    ) -> list[Alternative]:
        return self.repo.list_alternatives(job_id, limit=limit, offset=offset)

    def delete_alternative(self, alternative_id: str) -> None:
        if not self.repo.delete_alternative(alternative_id):
            raise AlternativeNotFoundError(alternative_id)

    def link_alternative(
        self,
        outcome_id: str,
        alternative_id: str,
        adequacy: float,
        usage_n: int | None = None,
        note: str | None = None,
    ) -> AlternativeLink:
        """Rate one alternative against one outcome, from the customer (M2-07).

        Refuses a cross-job link: the outcome and the alternative must belong to
        the same Job, or the link would compare unrelated work.
        """
        outcome = self.repo.get_outcome(outcome_id)
        if outcome is None:
            raise OutcomeNotFoundError(outcome_id)
        alternative = self.repo.get_alternative(alternative_id)
        if alternative is None:
            raise AlternativeNotFoundError(alternative_id)
        if outcome.job_id != alternative.job_id:
            raise ValidationError(
                "an alternative link must join an outcome and an alternative in the "
                f"same job; outcome job {outcome.job_id!r} != alternative job "
                f"{alternative.job_id!r}"
            )
        link = AlternativeLink(
            outcome_id=outcome_id,
            alternative_id=alternative_id,
            adequacy=adequacy,
            usage_n=usage_n,
            note=note,
        )
        return self.repo.link_alternative(link)

    def unlink_alternative(self, outcome_id: str, alternative_id: str) -> None:
        if not self.repo.unlink_alternative(outcome_id, alternative_id):
            raise ValidationError(
                f"no link between outcome {outcome_id!r} and alternative {alternative_id!r}"
            )

    def outcome_alternatives(self, outcome_id: str) -> list[tuple[Alternative, AlternativeLink]]:
        """The alternatives recorded for one outcome, each with its adequacy link."""
        if self.repo.get_outcome(outcome_id) is None:
            raise OutcomeNotFoundError(outcome_id)
        result: list[tuple[Alternative, AlternativeLink]] = []
        for link in self.repo.list_alternative_links(outcome_id=outcome_id):
            alternative = self.repo.get_alternative(link.alternative_id)
            if alternative is not None:
                result.append((alternative, link))
        return result

    def has_existing_solution(
        self, outcome_id: str
    ) -> Literal["yes", "no_linked_nothing", "no_link_at_all"]:
        """Whether an existing solution is recorded for an outcome (M2-07).

        A two-valued question with three honest answers, so a caller can tell
        "we asked and there is nothing" (``no_linked_nothing``) from "we have not
        asked" (``no_link_at_all``). Only ``yes`` means a solution is recorded;
        an empty inventory is never evidence that no solution exists.
        """
        return _solution_state(self.outcome_alternatives(outcome_id))

    def add_solution(
        self,
        title: str,
        hypothesis: str,
        outcome_ids: list[str],
        evidence_ids: list[str] | None = None,
        strategy_path: str | None = None,
    ) -> CandidateSolution:
        """Propose a solution for one or more underserved outcomes (Stage 6).

        The underserved gate lives here: at least one linked outcome must carry
        an opportunity score above 10, otherwise the proposal is refused.
        """
        if not outcome_ids:
            raise ValidationError("a solution must serve at least one outcome")
        underserved = False
        for outcome_id in outcome_ids:
            outcome = self.repo.get_outcome(outcome_id)
            if outcome is None:
                raise NotFoundError(outcome_id, "Outcome")
            importance = outcome.importance
            satisfaction = outcome.satisfaction
            if importance is None or satisfaction is None:
                # An outcome with no recorded scores cannot be underserved.
                continue
            if compute_opportunity_score(importance, satisfaction) > 10:
                underserved = True
        if not underserved:
            raise ValidationError(
                "no linked outcome is underserved (opportunity score above 10); "
                "refusing to record a solution for served outcomes"
            )
        path: StrategyKind | None = None
        if strategy_path is not None:
            try:
                path = StrategyKind(strategy_path)
            except ValueError:
                valid = ", ".join(kind.value for kind in StrategyKind)
                raise ValidationError(
                    f"invalid strategy_path {strategy_path!r}; use one of: {valid}"
                ) from None
        solution = CandidateSolution(
            title=title,
            hypothesis=hypothesis,
            outcome_ids=list(outcome_ids),
            evidence_ids=list(evidence_ids or []),
            status=CandidateStatus.PROPOSED,
            strategy_path=path,
        )
        return self.repo.add_candidate(solution)

    def job_outcome_alternatives(
        self, job_id: str
    ) -> list[tuple[str, Alternative, AlternativeLink]]:
        """Every recorded alternative for one Job, each with its outcome and link.

        A bulk read of the inventory so the landscape facet can compute a
        solution state and a kind filter per outcome without a request per row.
        It reuses :func:`_solution_state`, so the facet, the detail row and the
        brief cannot disagree. An unknown job is refused rather than reported as
        an empty inventory.
        """
        if self.repo.get_job(job_id) is None:
            raise JobNotFoundError(job_id)
        result: list[tuple[str, Alternative, AlternativeLink]] = []
        for link in self.repo.list_alternative_links(job_id=job_id):
            alternative = self.repo.get_alternative(link.alternative_id)
            if alternative is not None:
                result.append((link.outcome_id, alternative, link))
        return result

    def add_evidence(
        self,
        source_name: str,
        source_kind: str,
        name: str,
        content: str,
        item_type: EvidenceItemType = "manual",
        url: str | None = None,
        raw: dict[str, Any] | None = None,
        job_id: str | None = None,
        step_id: str | None = None,
        outcome_id: str | None = None,
        impact: str = "medium",
        confidence: str = "claimed",
    ) -> Evidence:
        resolved_job_id = job_id
        if step_id is not None:
            step = self.repo.get_step(step_id)
            if step is None:
                raise StepNotFoundError(step_id)
            if resolved_job_id is None:
                resolved_job_id = step.job_id
            elif step.job_id != resolved_job_id:
                raise ValidationError("step_id does not belong to job_id")
        if outcome_id is not None:
            outcome = self.repo.get_outcome(outcome_id)
            if outcome is None:
                raise OutcomeNotFoundError(outcome_id)
            if resolved_job_id is None:
                resolved_job_id = outcome.job_id
            elif outcome.job_id != resolved_job_id:
                raise ValidationError("outcome_id does not belong to job_id")
            if step_id is not None and outcome.step_id not in (None, step_id):
                raise ValidationError("outcome_id does not belong to step_id")
        if resolved_job_id is not None and self.repo.get_job(resolved_job_id) is None:
            raise JobNotFoundError(resolved_job_id)
        evidence = Evidence(
            id=str(uuid.uuid4()),
            source_name=source_name,
            source_kind=source_kind,
            item_type=item_type,
            name=name,
            content=content,
            url=url,
            raw=raw or {},
            job_id=resolved_job_id,
            step_id=step_id,
            outcome_id=outcome_id,
            impact=impact,
            confidence=confidence,
        )
        #: Dedupe: the same quote imported twice must not become two evidence
        #: records. Return the existing record instead of appending.
        duplicate = self.repo.get_evidence_by_fingerprint(
            evidence.source_kind,
            evidence.source_name,
            evidence.name,
            evidence.content,
            evidence.url,
            evidence.raw,
        )
        if duplicate is not None:
            return duplicate
        evidence = self.repo.add_evidence(evidence)
        self.record_signal(
            SignalKind.EVIDENCE_INGESTED,
            f'Evidence from "{evidence.source_name}": {evidence.name[:60]}',
            subject_kind="evidence",
            subject_id=evidence.id,
            discriminator=evidence.id,
        )
        return evidence

    def get_evidence(self, evidence_id: str) -> Evidence | None:
        return self.repo.get_evidence(evidence_id)

    def list_evidence(
        self,
        job_id: str | None = None,
        step_id: str | None = None,
        outcome_id: str | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[Evidence]:
        return self.repo.list_evidence(
            job_id=job_id, step_id=step_id, outcome_id=outcome_id, limit=limit, offset=offset
        )

    def delete_evidence(self, evidence_id: str) -> None:
        if not self.repo.delete_evidence(evidence_id):
            raise EvidenceNotFoundError(
                evidence_id,
                "List the stored records with list_evidence() to find a valid id.",
            )

    def add_interview(
        self,
        title: str,
        participant_label: str,
        job_id: str | None = None,
        participant_role: str | None = None,
        conducted_at: str | None = None,
        source_kind: str = "manual",
        notes: str | None = None,
    ) -> Interview:
        if job_id is not None and self.repo.get_job(job_id) is None:
            raise JobNotFoundError(job_id)
        interview = Interview(
            id=str(uuid.uuid4()),
            job_id=job_id,
            title=title,
            participant_label=participant_label,
            participant_role=participant_role,
            conducted_at=conducted_at,
            source_kind=source_kind,
            notes=notes,
        )
        return self.repo.add_interview(interview)

    def get_interview(self, interview_id: str) -> Interview | None:
        return self.repo.get_interview(interview_id)

    def list_interviews(
        self,
        job_id: str | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[Interview]:
        return self.repo.list_interviews(job_id, limit=limit, offset=offset)

    def update_interview(self, interview_id: str, updates: dict[str, Any]) -> Interview:
        res = self.repo.update_interview(interview_id, updates)
        if not res:
            raise InterviewNotFoundError(interview_id)
        return res

    def delete_interview(self, interview_id: str) -> list[str]:
        """Delete an interview; return the ids of the quotes removed with it."""
        if self.repo.get_interview(interview_id) is None:
            raise InterviewNotFoundError(interview_id)
        return self.repo.delete_interview(interview_id)

    def add_quote(
        self,
        interview_id: str,
        text: str,
        speaker: str | None = None,
        start_ms: int | None = None,
        end_ms: int | None = None,
    ) -> InterviewQuote:
        """Append a quote to an interview.

        The ordinal is assigned here as ``max(ordinal)+1`` within the
        interview, so two quotes created in the same millisecond still have a
        deterministic order. A missing interview is rejected before any event
        is written.
        """
        if self.repo.get_interview(interview_id) is None:
            raise InterviewNotFoundError(interview_id)
        existing = self.repo.list_quotes(interview_id)
        next_ordinal = (existing[-1].ordinal + 1) if existing else 0
        quote = InterviewQuote(
            id=str(uuid.uuid4()),
            interview_id=interview_id,
            speaker=speaker,
            text=text,
            ordinal=next_ordinal,
            start_ms=start_ms,
            end_ms=end_ms,
        )
        return self.repo.add_quote(quote)

    def list_quotes(self, interview_id: str) -> list[InterviewQuote]:
        return self.repo.list_quotes(interview_id)

    def get_quote(self, quote_id: str) -> InterviewQuote | None:
        return self.repo.get_quote(quote_id)

    def import_transcript(
        self,
        text: str,
        *,
        title: str,
        participant_label: str,
        filename: str | None = None,
        fmt: str | None = None,
        job_id: str | None = None,
        participant_role: str | None = None,
        conducted_at: str | None = None,
        source_kind: str = "transcript",
    ) -> tuple[Interview, list[InterviewQuote]]:
        """Parse a transcript, then persist it as one interview.

        The parse is pure and runs first, so a malformed transcript raises
        before any interview or quote is written — there is no partial state.
        """
        from agentic_odi_core.transcript import detect_format, parse_transcript

        resolved = fmt or detect_format(text, filename)
        turns = parse_transcript(text, resolved)
        interview = self.add_interview(
            title=title,
            participant_label=participant_label,
            job_id=job_id,
            participant_role=participant_role,
            conducted_at=conducted_at,
            source_kind=source_kind,
        )
        quotes = [
            self.add_quote(
                interview.id,
                turn.text,
                speaker=turn.speaker,
                start_ms=turn.start_ms,
                end_ms=turn.end_ms,
            )
            for turn in turns
        ]
        return interview, quotes

    def extract_candidates(
        self,
        quote_id: str,
        extractor: Any,
        stage_hint: str | None = None,
    ) -> list[OutcomeCandidate]:
        """Propose candidates from one quote, storing each proposal once.

        Every proposal is validated with :func:`evaluate_outcome_statement`. An
        invalid one is stored as ``rejected`` with the validator's message in
        ``rationale`` — the evidence that the extractor is wrong is kept, not
        hidden. Candidates are keyed on ``(quote_id, normalised_statement)`` so
        re-running extraction adds nothing and never resets a human decision.
        No :class:`Outcome` is created here; only a person accepts a candidate.
        """
        quote = self.repo.get_quote(quote_id)
        if quote is None:
            raise QuoteNotFoundError(quote_id)
        interview = self.repo.get_interview(quote.interview_id)
        if interview is None:
            raise InterviewNotFoundError(quote.interview_id)

        existing = self._candidates_by_key(quote_id)
        # Validate every proposal before the first write: a malformed payload or
        # an out-of-range confidence must not leave a partly-written quote.
        proposals = list(extractor.propose(quote, interview, stage_hint))
        planned: list[tuple[str, OutcomeCandidate]] = []
        for proposal in proposals:
            statement = getattr(proposal, "statement", None)
            if not isinstance(statement, str):
                raise ValidationError(
                    f"extractor returned a proposal without a statement: {proposal!r}"
                )
            key = normalize(statement)
            if key in existing:
                continue
            verdict = evaluate_outcome_statement(statement)
            if verdict["valid"]:
                status = CandidateStatus.PROPOSED
                rationale = proposal.rationale
            else:
                status = CandidateStatus.REJECTED
                rationale = " ".join(verdict["issues"])
            planned.append(
                (
                    key,
                    OutcomeCandidate(
                        id=str(uuid.uuid4()),
                        interview_id=interview.id,
                        quote_id=quote_id,
                        statement=statement,
                        rationale=rationale,
                        confidence=proposal.confidence,
                        status=status,
                    ),
                )
            )
            # Collapse repeated statements within this same batch.
            existing.add(key)

        created: list[OutcomeCandidate] = []
        for _, candidate in planned:
            created.append(self.repo.add_outcome_candidate(candidate))
        return created

    def _candidates_by_key(self, quote_id: str) -> set[str]:
        """The normalised statements already stored for a quote."""
        return {
            normalize(c.statement)
            for c in self.repo.list_outcome_candidates()
            if c.quote_id == quote_id
        }

    def get_candidate(self, candidate_id: str) -> OutcomeCandidate | None:
        return self.repo.get_outcome_candidate(candidate_id)

    def list_candidates(
        self,
        interview_id: str | None = None,
        status: CandidateStatus | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[OutcomeCandidate]:
        return self.repo.list_outcome_candidates(interview_id, status, limit=limit, offset=offset)

    def update_candidate(self, candidate_id: str, updates: dict[str, Any]) -> OutcomeCandidate:
        candidate = self.repo.update_outcome_candidate(candidate_id, updates)
        if candidate is None:
            raise CandidateNotFoundError(candidate_id)
        return candidate

    def accept_candidate(
        self,
        candidate_id: str,
        *,
        importance: float,
        satisfaction: float,
        statement: str | None = None,
        step_id: str | None = None,
    ) -> tuple[OutcomeCandidate, Outcome, Evidence]:
        """Turn one proposed candidate into exactly one outcome with its evidence.

        The edited ``statement`` (or the proposed one) is validated *before* any
        write, then ``add_outcome`` runs, then the verbatim quote is written as
        an ``Evidence`` row, and only then is the candidate marked ``accepted``
        with the new ``outcome_id``. If the evidence write fails the new outcome
        is removed again, so a failure can never leave an accepted candidate
        without evidence or an orphan outcome.

        Accepting an already-accepted candidate is a no-op that returns what the
        first acceptance produced, so a retry cannot duplicate either the
        outcome or the evidence.
        """
        candidate = self.repo.get_outcome_candidate(candidate_id)
        if candidate is None:
            raise CandidateNotFoundError(candidate_id)

        if candidate.status == CandidateStatus.ACCEPTED and candidate.outcome_id:
            outcome = self.repo.get_outcome(candidate.outcome_id)
            if outcome is not None:
                return candidate, outcome, self._candidate_evidence(candidate)
        if candidate.status is not CandidateStatus.PROPOSED:
            raise ValidationError(
                f"Outcome candidate {candidate_id} is {candidate.status.value}, not proposed"
            )

        quote = self.repo.get_quote(candidate.quote_id)
        if quote is None:
            raise QuoteNotFoundError(candidate.quote_id)
        interview = self.repo.get_interview(candidate.interview_id)
        if interview is None:
            raise InterviewNotFoundError(candidate.interview_id)
        if interview.job_id is None:
            raise ValidationError(
                f"Interview {interview.id} is not linked to a job, so a candidate cannot "
                "become an outcome. Link the interview to a job first."
            )

        text = (statement or candidate.statement).strip()
        verdict = evaluate_outcome_statement(text)
        if not verdict["valid"]:
            raise InvalidOutcomeStatementError(verdict)

        outcome = self.add_outcome(
            interview.job_id,
            text,
            importance=importance,
            satisfaction=satisfaction,
            step_id=step_id,
        )
        try:
            evidence = self.add_evidence(
                source_name=interview.title,
                source_kind="interview",
                name="quote",
                content=quote.text,
                item_type="manual",
                raw={"interview_id": interview.id, "quote_id": quote.id},
                outcome_id=outcome.id,
            )
        except Exception as exc:
            log.warning(
                "quote evidence could not be written; rolling back outcome %s (%s)",
                outcome.id,
                type(exc).__name__,
            )
            self.repo.delete_outcome(outcome.id)
            raise
        accepted = self.repo.update_outcome_candidate(
            candidate.id,
            {
                "status": CandidateStatus.ACCEPTED,
                "statement": text,
                "outcome_id": outcome.id,
            },
        )
        if accepted is None:  # the candidate existed a moment ago
            raise CandidateNotFoundError(candidate.id)
        return accepted, outcome, evidence

    def reject_candidate(self, candidate_id: str, *, reason: str) -> OutcomeCandidate:
        """Reject a candidate, keeping it and a nonblank reason.

        The quote stays attached, so a rejected idea is still auditable. An
        empty reason is refused without touching the store.
        """
        candidate = self.repo.get_outcome_candidate(candidate_id)
        if candidate is None:
            raise CandidateNotFoundError(candidate_id)
        cleaned = (reason or "").strip()
        if not cleaned:
            raise ValidationError(
                f"A rejection reason is required for outcome candidate {candidate_id}; "
                "the reason is kept beside the candidate so the decision is defensible."
            )
        if candidate.status is CandidateStatus.ACCEPTED:
            raise ValidationError(
                f"Outcome candidate {candidate_id} was accepted; rejecting it would orphan "
                "the outcome it produced."
            )
        rejected = self.repo.update_outcome_candidate(
            candidate_id,
            {"status": CandidateStatus.REJECTED, "decision_reason": cleaned},
        )
        if rejected is None:  # the candidate existed a moment ago
            raise CandidateNotFoundError(candidate_id)
        return rejected

    def _candidate_evidence(self, candidate: OutcomeCandidate) -> Evidence:
        """The evidence row acceptance wrote for a candidate."""
        for item in self.repo.list_evidence(outcome_id=candidate.outcome_id):
            if item.raw.get("quote_id") == candidate.quote_id:
                return item
        raise EvidenceNotFoundError(
            candidate.outcome_id or candidate.id,
            "Acceptance should have written one evidence row for this candidate.",
        )

    def delete_candidate(self, candidate_id: str) -> None:
        if not self.repo.delete_outcome_candidate(candidate_id):
            raise CandidateNotFoundError(candidate_id)

    def suggest_duplicate_groups(
        self,
        interview_id: str | None = None,
        threshold: float = DUPLICATE_THRESHOLD,
    ) -> list[list[str]]:
        """Candidate id groups that look like the same need. Read-only.

        Only candidates still ``proposed`` are compared -- an accepted, rejected
        or merged candidate is a settled decision, not a merge source. Nothing is
        written, so a suggestion can never itself change the store.
        """
        candidates = self.list_candidates(
            interview_id=interview_id, status=CandidateStatus.PROPOSED
        )
        return find_duplicate_groups(candidates, threshold)

    def merge_candidates(
        self,
        target_id: str,
        merged_ids: list[str],
    ) -> tuple[Outcome, list[Evidence], list[OutcomeCandidate]]:
        """Absorb other candidates' quotes into one accepted outcome.

        ``target_id`` is an **outcome** id -- the outcome a person already
        accepted. Each id in ``merged_ids`` is a *proposed* candidate whose
        verbatim quote is written as an additional ``Evidence`` row on that
        outcome and then marked ``merged`` with ``merged_into=target_id``. No
        second outcome is created, and the source candidate and its quote are
        retained, so the original can be traced.

        Everything is validated before any write: an unknown target, a source
        that is accepted/rejected, or a source already merged elsewhere fails
        without moving anything. A source already merged into this same target
        is skipped, so repeating a merge changes nothing and duplicates no
        evidence. If a write fails part-way, the evidence rows and candidate
        updates made by this call are rolled back.
        """
        target = self.repo.get_outcome(target_id)
        if target is None:
            # A candidate id here is the common mistake: name it, rather than
            # reporting a bare "outcome not found".
            if self.repo.get_outcome_candidate(target_id) is not None:
                raise ValidationError(
                    f"{target_id} is a candidate, not an outcome; pass the outcome it was "
                    "accepted into as the merge target."
                )
            raise OutcomeNotFoundError(target_id)

        sources: list[OutcomeCandidate] = []
        interviews: dict[str, Interview | None] = {}
        seen: set[str] = set()
        for candidate_id in merged_ids:
            if candidate_id in seen:
                continue
            seen.add(candidate_id)
            candidate = self.repo.get_outcome_candidate(candidate_id)
            if candidate is None:
                raise CandidateNotFoundError(candidate_id)
            if candidate.status is CandidateStatus.MERGED:
                if candidate.merged_into == target_id:
                    continue  # already absorbed here; repeating changes nothing
                raise ValidationError(
                    f"Candidate {candidate_id} is already merged into "
                    f"{candidate.merged_into}; only a proposed candidate can be merged."
                )
            if candidate.status is not CandidateStatus.PROPOSED:
                raise ValidationError(
                    f"Candidate {candidate_id} is {candidate.status.value}; "
                    "only a proposed candidate can be merged."
                )
            interview = self.repo.get_interview(candidate.interview_id)
            if interview is not None and interview.job_id and target.job_id != interview.job_id:
                raise ValidationError(
                    f"Candidate {candidate_id} belongs to job {interview.job_id}, but outcome "
                    f"{target_id} belongs to job {target.job_id}."
                )
            interviews[candidate_id] = interview
            sources.append(candidate)

        written_evidence: list[Evidence] = []
        merged: list[OutcomeCandidate] = []
        try:
            for candidate in sources:
                quote = self.repo.get_quote(candidate.quote_id)
                if quote is None:
                    raise QuoteNotFoundError(candidate.quote_id)
                interview = interviews.get(candidate.id)
                source_name = interview.title if interview is not None else "Interview quote"
                raw: dict[str, Any] = {
                    "candidate_id": candidate.id,
                    "quote_id": quote.id,
                    "merged_from_candidate_id": candidate.id,
                }
                if interview is not None:
                    raw["interview_id"] = interview.id
                # ``add_evidence`` de-duplicates by fingerprint and returns an
                # existing row instead of writing a second one. Track only the
                # rows this call actually created, so a rollback cannot delete
                # evidence that was already in the store.
                existing = self.repo.get_evidence_by_fingerprint(
                    "interview", source_name, "quote", quote.text, None, raw
                )
                if existing is None:
                    written_evidence.append(
                        self.add_evidence(
                            source_name=source_name,
                            source_kind="interview",
                            name="quote",
                            content=quote.text,
                            item_type="manual",
                            raw=raw,
                            outcome_id=target_id,
                        )
                    )
                updated = self.repo.update_outcome_candidate(
                    candidate.id,
                    {"status": CandidateStatus.MERGED, "merged_into": target_id},
                )
                if updated is None:  # the candidate existed a moment ago
                    raise CandidateNotFoundError(candidate.id)
                merged.append(updated)
        except Exception as exc:  # noqa: BLE001 - roll back on every failure, then re-raise
            log.warning("candidate merge rolled back after %s", type(exc).__name__)
            for evidence in written_evidence:
                self.repo.delete_evidence(evidence.id)
            for candidate in merged:
                self.repo.update_outcome_candidate(
                    candidate.id,
                    {"status": CandidateStatus.PROPOSED, "merged_into": None},
                )
            raise
        return target, written_evidence, merged

    # -- Candidate solutions: the proposed bets that serve underserved outcomes.

    def list_solutions(
        self,
        job_id: str | None = None,
        status: str | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[CandidateSolution]:
        """Return proposed solutions, newest first.

        ``job_id`` narrows by derivation, not by a stored column: a solution
        qualifies when any of its outcomes belongs to the job.
        """
        wanted = _candidate_status(status) if status is not None else None
        solutions = self.repo.list_candidates()
        if wanted is not None:
            solutions = [solution for solution in solutions if solution.status == wanted]
        if job_id is not None:
            job_outcomes = {outcome.id for outcome in self.get_outcomes(job_id=job_id)}
            solutions = [
                solution
                for solution in solutions
                if job_outcomes.intersection(solution.outcome_ids)
            ]
        solutions.sort(key=lambda solution: solution.created_at, reverse=True)
        return page(solutions, limit, offset)

    def update_solution(self, candidate_id: str, updates: dict[str, Any]) -> CandidateSolution:
        """Apply a status change (or another field) to a proposed solution."""
        if not updates:
            raise ValidationError(
                "update_solution needs at least one field to change, such as status."
            )
        cleaned = dict(updates)
        if "status" in cleaned:
            cleaned["status"] = _candidate_status(cleaned["status"])
        if self.repo.get_candidate(candidate_id) is None:
            raise CandidateNotFoundError(candidate_id)
        updated = self.repo.update_candidate(candidate_id, cleaned)
        if updated is None:
            raise ValidationError(
                f"Solution {candidate_id} could not be updated with {sorted(cleaned)}."
            )
        return updated

    def promote_evidence(
        self,
        evidence_id: str,
        target: str,
        job_id: str | None = None,
        statement: str | None = None,
        name: str | None = None,
        importance: float | None = None,
        satisfaction: float | None = None,
        force: bool = False,
    ) -> Job | Outcome:
        evidence = self.repo.get_evidence(evidence_id)
        if evidence is None:
            raise EvidenceNotFoundError(
                evidence_id,
                "List the stored records with list_evidence() to find a valid id.",
            )
        if target == "job":
            label = (
                (name or evidence.name).strip() or _first_line(evidence.content) or "Imported job"
            )
            return self.add_job(label, description=evidence.content or None)
        if target == "outcome":
            #: One quote promotes at most once. If this evidence — or a repeat
            #: import of the same quote — already supports an outcome, link to
            #: it instead of creating a second opportunity the landscape would
            #: count as independent demand. ``force`` overrides deliberately.
            existing = self.promoted_outcome_for(evidence_id)
            if existing is not None and not force:
                if evidence.outcome_id != existing.id:
                    self.repo.update_evidence(evidence.id, {"outcome_id": existing.id})
                return existing
            target_job_id = job_id or evidence.job_id
            if target_job_id is None:
                raise ValidationError("job_id is required to promote evidence to an outcome")
            text = (
                statement
                or evidence.name.strip()
                or _first_line(evidence.content)
                or "Untitled outcome"
            )
            if importance is None or satisfaction is None:
                raise ValidationError(
                    "Promoting evidence to an outcome requires both importance and satisfaction scores."
                )
            #: A quote is only as strong as its confidence: the inputs are
            #: discounted before the shared scorer runs, so a claimed quote
            #: cannot outrank a verified one on identical raw inputs.
            weighted_importance, weighted_satisfaction = confidence_weighted_inputs(
                importance, satisfaction, evidence.confidence
            )
            outcome = self.add_outcome(
                target_job_id,
                text,
                importance=weighted_importance,
                satisfaction=weighted_satisfaction,
                step_id=evidence.step_id,
            )
            #: Record the bidirectional link: evidence → outcome.
            self.repo.update_evidence(evidence.id, {"outcome_id": outcome.id})
            self.record_signal(
                SignalKind.EVIDENCE_PROMOTED,
                f'Evidence promoted to an outcome: "{outcome.statement[:60]}"',
                subject_kind="outcome",
                subject_id=outcome.id,
                severity="notice",
                discriminator=outcome.id,
            )
            return outcome
        raise ValidationError(f"Unknown promotion target: {target}")

    def promoted_outcome_for(self, evidence_id: str) -> Outcome | None:
        """The outcome a quote already supports, if any.

        A quote is identified by its promotion fingerprint — source plus
        normalized content — so a repeat import that produced a second evidence
        row still resolves to the one outcome. The row's own ``outcome_id`` is
        checked first; otherwise every evidence row sharing the fingerprint is
        consulted. Returns ``None`` when the quote has not been promoted.
        """
        evidence = self.repo.get_evidence(evidence_id)
        if evidence is None:
            raise EvidenceNotFoundError(
                evidence_id,
                "List the stored records with list_evidence() to find a valid id.",
            )
        if evidence.outcome_id is not None:
            linked = self.repo.get_outcome(evidence.outcome_id)
            if linked is not None:
                return linked
        fingerprint = compute_promotion_fingerprint(
            evidence.source_kind, evidence.source_name, evidence.content
        )
        for candidate in self.repo.list_evidence():
            if candidate.outcome_id is None:
                continue
            if (
                compute_promotion_fingerprint(
                    candidate.source_kind, candidate.source_name, candidate.content
                )
                != fingerprint
            ):
                continue
            linked = self.repo.get_outcome(candidate.outcome_id)
            if linked is not None:
                return linked
        return None

    def require_unpromoted(self, evidence_id: str) -> None:
        """Raise :class:`AlreadyPromotedError` when a quote already supports an outcome.

        A caller that must not silently merge — a strict client or an import
        job — uses this to turn a repeat promotion into a typed conflict
        carrying the existing outcome id, rather than a second opportunity.
        """
        existing = self.promoted_outcome_for(evidence_id)
        if existing is not None:
            raise AlreadyPromotedError(existing.id)

    def propose_outcome_from_evidence(self, evidence_id: str) -> OutcomeProposal:
        """Propose a desired outcome from one evidence record.

        Uses the default heuristic strategy (deterministic, offline, no LLM).
        Returns the proposal; nothing is written to the ODI store until the
        proposal is approved.
        """
        strategy: ProposalStrategy = HeuristicProposalStrategy()
        evidence = self.repo.get_evidence(evidence_id)
        if evidence is None:
            raise EvidenceNotFoundError(
                evidence_id,
                "List the stored records with list_evidence() to find a valid id.",
            )
        jobs = self.repo.list_jobs()
        steps = self.repo.list_steps()
        proposal = strategy.propose(evidence, jobs, steps)
        if proposal is None:
            raise ValidationError(
                f"No candidate outcome could be extracted from evidence {evidence_id}. "
                "The record does not contain a recognizable customer problem."
            )
        # Persist the proposal so it can be approved/rejected later.
        return self.repo.add_proposal(proposal)

    def propose_outcomes_from_batch(self, evidence_ids: list[str]) -> list[OutcomeProposal]:
        """Propose desired outcomes from a batch of evidence records.

        Each record is proposed independently. Records that yield no candidate
        outcome are skipped (not raised) so a batch can contain mixed content.
        """
        proposals: list[OutcomeProposal] = []
        strategy: ProposalStrategy = HeuristicProposalStrategy()
        jobs = self.repo.list_jobs()
        steps = self.repo.list_steps()
        for evidence_id in evidence_ids:
            evidence = self.repo.get_evidence(evidence_id)
            if evidence is None:
                continue
            proposal = strategy.propose(evidence, jobs, steps)
            if proposal is not None:
                proposals.append(self.repo.add_proposal(proposal))
        return proposals

    def list_proposals(self, status: ProposalStatus | None = None) -> list[OutcomeProposal]:
        """List all proposals, optionally filtered by status."""
        return self.repo.list_proposals(status=status)

    def approve_proposal(
        self,
        proposal_id: str,
        statement: str | None = None,
        importance: float | None = None,
        satisfaction: float | None = None,
    ) -> Outcome:
        """Approve a proposal and write it as an Outcome through add_outcome.

        If ``statement`` is provided, the edited statement is validated before
        writing. Importance/satisfaction defaults come from the proposal.
        """
        proposal = self.repo.get_proposal(proposal_id)
        if proposal is None:
            raise ValidationError(f"Proposal {proposal_id} not found.")
        if proposal.status != ProposalStatus.PROPOSED:
            raise ValidationError(
                f"Proposal {proposal_id} is already {proposal.status.value}; "
                "cannot approve a non-proposed proposal."
            )

        final_statement = statement or proposal.statement
        # Validate the (possibly edited) statement through the same path as any
        # other outcome write.
        verdict = evaluate_outcome_statement(final_statement)
        if not verdict["valid"]:
            raise InvalidOutcomeStatementError(verdict)

        final_importance = proposal.importance if importance is None else importance
        final_satisfaction = proposal.satisfaction if satisfaction is None else satisfaction
        if final_importance is None or final_satisfaction is None:
            raise ValidationError(
                f"Proposal {proposal_id} has no scored importance or satisfaction; "
                "approve it with explicit importance and satisfaction values."
            )

        if proposal.job_id is None:
            raise ValidationError(f"Proposal {proposal_id} has no routed job; cannot approve.")

        #: A proposal is mined from one evidence record. If that record is still
        #: stored, its confidence discounts the inputs before the shared scorer
        #: runs — the same rule as a direct promotion.
        source = self.repo.get_evidence(proposal.evidence_id)
        if source is not None:
            final_importance, final_satisfaction = confidence_weighted_inputs(
                final_importance, final_satisfaction, source.confidence
            )

        outcome = self.add_outcome(
            proposal.job_id,
            final_statement,
            importance=final_importance,
            satisfaction=final_satisfaction,
            step_id=proposal.step_id,
        )
        # Mark the proposal as approved (or edited if statement changed).
        new_status = ProposalStatus.EDITED if statement is not None else ProposalStatus.APPROVED
        self.repo.update_proposal(proposal_id, {"status": new_status, "outcome_id": outcome.id})
        return outcome

    def reject_proposal(self, proposal_id: str) -> OutcomeProposal:
        """Reject a proposal. Nothing is written to the ODI store."""
        proposal = self.repo.get_proposal(proposal_id)
        if proposal is None:
            raise ValidationError(f"Proposal {proposal_id} not found.")
        if proposal.status != ProposalStatus.PROPOSED:
            raise ValidationError(
                f"Proposal {proposal_id} is already {proposal.status.value}; "
                "cannot reject a non-proposed proposal."
            )
        rejected = self.repo.update_proposal(proposal_id, {"status": ProposalStatus.REJECTED})
        if rejected is None:
            raise ValidationError(f"Proposal {proposal_id} not found.")
        return rejected

    def compute_opportunity(self, importance: float, satisfaction: float) -> float:
        return compute_opportunity_score(importance, satisfaction)

    def start_conversation(self, title: str | None = None) -> Conversation:
        return self.repo.add_conversation(Conversation(title=title))

    def list_conversations(self, limit: int | None = None, offset: int = 0) -> list[Conversation]:
        return self.repo.list_conversations(limit=limit, offset=offset)

    def get_conversation(self, conversation_id: str) -> Conversation:
        conversation = self.repo.get_conversation(conversation_id)
        if conversation is None:
            raise ConversationNotFoundError(conversation_id)
        return conversation

    def conversation_thread(
        self, conversation_id: str, limit: int | None = None, before: str | None = None
    ) -> list[Message]:
        """The thread oldest first — the order a reloaded transcript renders in."""
        self.get_conversation(conversation_id)
        return self.repo.list_messages(conversation_id, limit=limit, before=before)

    def append_message(
        self,
        conversation_id: str,
        role: MessageRole,
        content: str = "",
        parts: list[dict[str, Any]] | None = None,
        tool_calls: list[dict[str, Any]] | None = None,
        model: str | None = None,
        tokens_in: int | None = None,
        tokens_out: int | None = None,
        message_id: str | None = None,
        parent_id: str | None = None,
    ) -> Message:
        conversation = self.get_conversation(conversation_id)
        message = self.repo.add_message(
            Message(
                id=message_id or str(uuid.uuid4()),
                conversation_id=conversation_id,
                parent_id=parent_id,
                role=role,
                content=content,
                parts=list(parts or []),
                tool_calls=list(tool_calls or []),
                model=model,
                tokens_in=tokens_in,
                tokens_out=tokens_out,
            )
        )
        updates: dict[str, Any] = {"updated_at": _now_iso(), "head_id": message.id}
        if conversation.title is None and role == "user":
            title = _first_line(content)[:_TITLE_LENGTH]
            if title:
                updates["title"] = title
        self.repo.update_conversation(conversation_id, updates)
        return message

    def update_conversation(self, conversation_id: str, updates: dict[str, Any]) -> Conversation:
        updated = self.repo.update_conversation(
            conversation_id, {**updates, "updated_at": _now_iso()}
        )
        if updated is None:
            raise ConversationNotFoundError(conversation_id)
        return updated

    def delete_conversation(self, conversation_id: str) -> None:
        if not self.repo.delete_conversation(conversation_id):
            raise ConversationNotFoundError(conversation_id)

    def remember(
        self,
        text: str,
        category: ObservationCategory = "other",
        conversation_id: str | None = None,
        source_message_id: str | None = None,
        data: dict[str, Any] | None = None,
        confidence: float = 0.5,
    ) -> Observation:
        """Write what the agent learned as a proposal, never as a confirmed fact."""
        stripped = text.strip()
        if not stripped:
            raise ValidationError("an observation needs text")
        return self.repo.add_observation(
            Observation(
                text=stripped,
                category=category,
                conversation_id=conversation_id,
                source_message_id=source_message_id,
                data=dict(data or {}),
                confidence=confidence,
            )
        )

    def list_observations(
        self, status: str | None = None, limit: int | None = None, offset: int = 0
    ) -> list[Observation]:
        return self.repo.list_observations(status=status, limit=limit, offset=offset)

    def confirmed_observations(self) -> list[Observation]:
        """The only observations an agent may carry forward into a prompt."""
        return self.repo.list_observations(status="confirmed")

    def get_observation(self, observation_id: str) -> Observation:
        observation = self.repo.get_observation(observation_id)
        if observation is None:
            raise ObservationNotFoundError(observation_id)
        return observation

    def update_observation(self, observation_id: str, updates: dict[str, Any]) -> Observation:
        updated = self.repo.update_observation(
            observation_id, {**updates, "updated_at": _now_iso()}
        )
        if updated is None:
            raise ObservationNotFoundError(observation_id)
        return updated

    def set_observation_status(self, observation_id: str, status: ObservationStatus) -> Observation:
        if status not in ("confirmed", "dismissed", "proposed"):
            raise ValidationError(f"unknown observation status: {status}")
        return self.update_observation(observation_id, {"status": status})

    def delete_observation(self, observation_id: str) -> None:
        if not self.repo.delete_observation(observation_id):
            raise ObservationNotFoundError(observation_id)

    def save_brief(
        self,
        product_name: str = "",
        product_url: str = "",
        target_user: str = "",
        job_statement: str = "",
        core_problem: str = "",
        v2mom: V2MOM | None = None,
    ) -> Brief:
        return self.repo.save_brief(
            Brief(
                product_name=product_name,
                product_url=product_url,
                target_user=target_user,
                job_statement=job_statement,
                core_problem=core_problem,
                v2mom=v2mom,
            )
        )

    def get_brief(self) -> Brief | None:
        return self.repo.get_brief()

    def schedule_work(
        self,
        name: str,
        schedule_expression: str,
        agent_id: str = "default-agent",
        trigger_type: ScheduledWorkTriggerType | str = ScheduledWorkTriggerType.ONESHOT,
        payload: dict[str, Any] | None = None,
        job_id: str | None = None,
    ) -> ScheduledWork:
        if job_id is not None and self.repo.get_job(job_id) is None:
            raise JobNotFoundError(job_id)
        if isinstance(trigger_type, str):
            trigger_type = ScheduledWorkTriggerType(trigger_type)
        from .schedule import compute_next_run, validate_schedule_expression

        validate_schedule_expression(schedule_expression)
        next_run = compute_next_run(schedule_expression)
        work = ScheduledWork(
            id=str(uuid.uuid4()),
            name=name,
            agent_id=agent_id,
            trigger_type=trigger_type,
            schedule_expression=schedule_expression,
            payload=payload or {},
            status=ScheduledWorkStatus.SCHEDULED,
            job_id=job_id,
            next_run_at=next_run.isoformat(),
        )
        return self.repo.add_scheduled_work(work)

    def get_scheduled_work(self, work_id: str) -> ScheduledWork:
        work = self.repo.get_scheduled_work(work_id)
        if work is None:
            raise ScheduledWorkNotFoundError(work_id)
        return work

    def list_scheduled_work(
        self, job_id: str | None = None, status: str | None = None
    ) -> list[ScheduledWork]:
        return self.repo.list_scheduled_work(job_id=job_id, status=status)

    def cancel_scheduled_work(self, work_id: str) -> ScheduledWork:
        work = self.repo.get_scheduled_work(work_id)
        if work is None:
            raise ScheduledWorkNotFoundError(work_id)
        updated = self.repo.update_scheduled_work(
            work_id, {"status": ScheduledWorkStatus.CANCELLED}
        )
        if updated is None:
            raise ScheduledWorkNotFoundError(work_id)
        return updated

    def run_scheduled_work(
        self,
        work_id: str,
        runner: Callable[[ScheduledWork], Any],
        *,
        now: datetime | None = None,
    ) -> ScheduledWork:
        """Execute one scheduled run and record its outcome honestly.

        A run that raises is recorded as ``failed`` with the exception's type and
        message, a consecutive-attempt count, and a bounded backoff; it is never
        recorded as completed. After ``MAX_RETRY_ATTEMPTS`` consecutive failures
        the item stops being scheduled and is marked ``needs attention`` so a
        permanent failure does not retry forever. A success resets the counter.
        """
        from .schedule import MAX_RETRY_ATTEMPTS, retry_delay_minutes

        work = self.repo.get_scheduled_work(work_id)
        if work is None:
            raise ScheduledWorkNotFoundError(work_id)
        if now is None:
            now = datetime.now(timezone.utc)
        now_str = now.isoformat()
        try:
            runner(work)
        except Exception as exc:  # noqa: BLE001 - any failure is a failed run
            attempts = work.attempts + 1
            error = _describe_run_error(exc)
            log.warning("scheduled work %s failed: %s", work_id, error)
            if attempts >= MAX_RETRY_ATTEMPTS:
                next_str = None
                summary = (
                    f"Failed at {now_str} — {error} · attempt {attempts} of "
                    f"{MAX_RETRY_ATTEMPTS} · needs attention"
                )
                status = ScheduledWorkStatus.FAILED
            else:
                next_run = now + timedelta(minutes=retry_delay_minutes(attempts))
                next_str = next_run.isoformat()
                summary = (
                    f"Failed at {now_str} — {error} · attempt {attempts} of "
                    f"{MAX_RETRY_ATTEMPTS} · retrying at {next_str}"
                )
                status = ScheduledWorkStatus.SCHEDULED
            updates = {
                "status": status,
                "last_run_at": now_str,
                "last_status": "failed",
                "attempts": attempts,
                "last_error": error,
                "next_run_at": next_str,
                "result_summary": summary,
            }
        else:
            updates = {
                "status": ScheduledWorkStatus.COMPLETED,
                "last_run_at": now_str,
                "last_status": "ok",
                "attempts": 0,
                "last_error": None,
                "next_run_at": None,
                "result_summary": f"Ran at {now_str}.",
            }
        updated = self.repo.update_scheduled_work(work_id, updates)
        if updated is None:
            raise ScheduledWorkNotFoundError(work_id)
        return updated

    def trigger_scheduled_work(self, work_id: str) -> ScheduledWork:
        from datetime import datetime, timezone

        work = self.repo.get_scheduled_work(work_id)
        if work is None:
            raise ScheduledWorkNotFoundError(work_id)
        now = datetime.now(timezone.utc)
        now_str = now.isoformat()
        from .schedule import compute_next_run

        try:
            next_run = compute_next_run(work.schedule_expression, now=now)
            next_str = next_run.isoformat()
        except ValueError:
            next_str = None
        updates = {
            "status": ScheduledWorkStatus.COMPLETED,
            "last_run_at": now_str,
            "next_run_at": next_str,
            "result_summary": f"Executed at {now_str}.",
        }
        updated = self.repo.update_scheduled_work(work_id, updates)
        if updated is None:
            raise ScheduledWorkNotFoundError(work_id)
        # A trigger is the completion a person can reach — the MCP tool, the CLI
        # and the Studio's run button all land here — so the briefing the morning
        # card reads is written at this point. Nothing executes in this path, so
        # the run reports no changes rather than inventing one.
        self.complete_scheduled_work(work_id)
        finished = self.repo.get_scheduled_work(work_id)
        return finished if finished is not None else updated

    def complete_scheduled_work(
        self, work_id: str, changes: list[RunChange] | None = None
    ) -> Briefing:
        """Mark a run finished and write the briefing a person reads in the morning.

        This is the completion point: it flips the run to ``completed`` and
        stores exactly one briefing for that run. A rerun of the same work id
        replaces its own briefing instead of leaving two behind, and a run that
        produced no structured changes stores an honestly empty briefing rather
        than inventing a line.

        The briefing is keyed by a separate *execution id*, not by the recurring
        work id: retries of one execution reuse the stored id, while each
        distinct execution gets a fresh one. That keeps reruns from collapsing
        into a single ``run_id`` and losing their own briefing.
        """
        work = self.repo.get_scheduled_work(work_id)
        if work is None:
            raise ScheduledWorkNotFoundError(work_id)
        now = datetime.now(timezone.utc)
        # A separate execution id identifies this run distinctly from the
        # recurring work id. Retries of one execution reuse the stored id; a
        # new execution gets a fresh one.
        execution_id = (work.payload or {}).get("execution_id") or str(uuid.uuid4())
        payload = dict(work.payload or {})
        payload["execution_id"] = execution_id
        # Build and validate the briefing before flipping the run to COMPLETED so
        # a bad change can never leave a completed run without a briefing.
        result = RunResult(run_id=execution_id, changes=tuple(changes or ()), created_at=now)
        briefing = build_briefing(result)
        updated = self.repo.update_scheduled_work(
            work_id,
            {
                "status": ScheduledWorkStatus.COMPLETED,
                "last_run_at": now.isoformat(),
                "payload": payload,
            },
        )
        if updated is None:
            raise ScheduledWorkNotFoundError(work_id)
        self.repo.add_briefing(briefing)
        return briefing

    def get_latest_briefing(self) -> Briefing | None:
        return self.repo.get_latest_briefing()

    # -- Stage 5: outcome-based segments -------------------------------------

    def segment_market(self, job_id: str | None = None, people: str | None = None) -> list[Segment]:
        """Cluster the outcomes into segments and persist what the clustering found.

        ``people`` is the group described in the customer's own words when the
        caller has them; a group derived from the outcomes is labelled inferred.
        Re-running is safe: a cluster keeps the same id, so the stored segment is
        updated with the new evidence instead of a second copy appearing.
        """
        jobs = [job for job in self.repo.list_jobs() if job_id is None or job.id == job_id]
        if job_id is not None and not jobs:
            raise JobNotFoundError(job_id)
        outcomes = list(self.repo.outcomes.values())
        strategy = self.segmentation or OutcomeClusterStrategy(
            steps=list(self.repo.steps.values()), people=people
        )
        #: One read for the whole derivation: the revision the clusters were
        #: computed from, stamped on every segment so a later outcome rescore
        #: is what makes them stale — not the write of the segment itself.
        stamp = self.repo.last_input_event_id()
        return [
            self.save_segment(item.model_copy(update={"computed_at_event_id": stamp}))
            for item in strategy.segment(jobs, outcomes)
        ]

    def list_segments(self, job_id: str | None = None) -> list[Segment]:
        return [
            self._label_freshness(segment) for segment in self.repo.list_segments(job_id=job_id)
        ]

    def get_segment(self, segment_id: str) -> Segment:
        segment = self.repo.get_segment(segment_id)
        if segment is None:
            raise SegmentNotFoundError(segment_id, "run segment_market to produce segments")
        return self._label_freshness(segment)

    def _label_freshness(self, artifact: _Artifact) -> _Artifact:
        """Stamp the read-time ``stale`` flag: derived, never written back.

        The store revision the artifact was derived from is compared against the
        input revision *now*, so a verdict computed after the latest outcome
        rescore reads as current and one computed before it reads as stale.
        """
        stale = is_stale(artifact, self.repo.last_input_event_id())
        return artifact.model_copy(update={"stale": stale})

    def save_segment(self, segment: Segment) -> Segment:
        """Persist one segment, rejecting one the store cannot vouch for."""
        if segment.job_id is not None and self.repo.get_job(segment.job_id) is None:
            raise JobNotFoundError(segment.job_id)
        missing = [oid for oid in segment.outcome_ids if self.repo.get_outcome(oid) is None]
        if missing:
            raise ValidationError(f"Segment cites outcomes that do not exist: {', '.join(missing)}")
        if len(segment.outcome_ids) < MIN_OUTCOMES_PER_SEGMENT:
            raise ValidationError(
                f"A segment needs at least {MIN_OUTCOMES_PER_SEGMENT} outcomes; "
                f"{segment.name} has {len(segment.outcome_ids)}. "
                "It is a hypothesis, and belongs in the unclustered group."
            )
        existing = self.repo.get_segment(segment.id)
        saved = (
            self.repo.update_segment(
                segment.id,
                segment.model_dump(mode="json", exclude={"id", "created_at", "stale"}),
            )
            if existing is not None
            else self.repo.add_segment(segment)
        )
        if saved is None:
            raise SegmentNotFoundError(segment.id)
        self._emit_segment_signal(saved, is_new=existing is None)
        return self._label_freshness(saved)

    def _emit_segment_signal(self, segment: Segment, *, is_new: bool) -> None:
        severity = "notice" if segment.verdict is SegmentVerdict.UNDERSERVED else "info"
        self.record_signal(
            SignalKind.SEGMENT_IDENTIFIED,
            f'{"Segment identified" if is_new else "Segment re-scored"}: "{segment.name}"',
            subject_kind="segment",
            subject_id=segment.id,
            severity=severity,
            detail=segment.rationale[:500],
            discriminator=f"verdict={segment.verdict},confidence={segment.confidence}",
            source_event_id=self.repo.last_event_id(),
        )

    def unclustered_outcomes(self, job_id: str | None = None) -> list[Outcome]:
        """Outcomes that joined no segment — reported, never dropped."""
        outcomes = list(self.repo.outcomes.values())
        if job_id is not None:
            outcomes = [outcome for outcome in outcomes if outcome.job_id == job_id]
        return unclustered_outcomes(self.repo.list_segments(), outcomes)

    # -- Stage 6: the strategy they imply ------------------------------------

    def propose_strategy(
        self, segment_ids: list[str] | None = None, job_id: str | None = None
    ) -> Strategy:
        """Recommend the one path the evidence supports, and persist it.

        ``job_id`` narrows the scope to that job's segments. Raises
        :class:`NoStrategyEvidenceError` when no path has evidence: a bet built
        on nothing is the fabrication this stage exists to avoid.
        """
        if job_id is not None and self.repo.get_job(job_id) is None:
            raise JobNotFoundError(job_id)
        segments = self._segments_in_scope(segment_ids, job_id)
        jobs = self.repo.list_jobs()
        outcomes = list(self.repo.outcomes.values())
        #: The revision the recommendation was computed from, read once and
        #: stamped so a later score change is what makes it stale.
        stamp = self.repo.last_input_event_id()
        strategy = build_strategy(segments, jobs, outcomes)
        if strategy is None:
            underserved = sum(1 for item in segments if item.verdict is SegmentVerdict.UNDERSERVED)
            overserved = sum(1 for item in segments if item.verdict is SegmentVerdict.OVERSERVED)
            known = {job.id for job in jobs}
            orphans = [item for item in outcomes if item.job_id not in known]
            leftover = len(unclustered_outcomes(segments, outcomes))
            raise NoStrategyEvidenceError(
                f"No path is supported yet: {len(segments)} segment(s) in scope, "
                f"{underserved} underserved, {overserved} overserved, "
                f"{len(orphans)} outcome(s) outside a stored job, {leftover} unclustered. "
                "Score outcomes against a job map before asking for a strategy."
            )
        return self.save_strategy(strategy.model_copy(update={"computed_at_event_id": stamp}))

    def _segments_in_scope(
        self, segment_ids: list[str] | None, job_id: str | None = None
    ) -> list[Segment]:
        if segment_ids is None:
            return self.repo.list_segments(job_id=job_id)
        return [self.get_segment(segment_id) for segment_id in segment_ids]

    def list_strategies(self, segment_id: str | None = None) -> list[Strategy]:
        return [
            self._label_freshness(strategy)
            for strategy in self.repo.list_strategies(segment_id=segment_id)
        ]

    def get_strategy(self) -> Strategy | None:
        """The most recently recorded strategy, or ``None``."""
        strategies = self.repo.list_strategies()
        return self._label_freshness(strategies[-1]) if strategies else None

    def save_strategy(self, strategy: Strategy) -> Strategy:
        """Persist a strategy, requiring the alternatives it beat."""
        if not strategy.rejected:
            raise ValidationError(
                "A strategy without its rejected alternatives is a conclusion, "
                "not a recommendation."
            )
        if strategy.segment_id is not None and self.repo.get_segment(strategy.segment_id) is None:
            raise SegmentNotFoundError(strategy.segment_id, "propose_strategy from stored segments")
        existing = self.repo.get_strategy(strategy.id)
        saved = (
            self.repo.update_strategy(
                strategy.id,
                strategy.model_dump(mode="json", exclude={"id", "created_at", "stale"}),
            )
            if existing is not None
            else self.repo.add_strategy(strategy)
        )
        if saved is None:
            raise StrategyNotFoundError(strategy.id)
        self.record_signal(
            SignalKind.STRATEGY_PROPOSED,
            f"Strategy proposed: {saved.kind.value}",
            subject_kind="strategy",
            subject_id=saved.id,
            severity="notice",
            detail=saved.thesis[:500],
            discriminator=f"kind={saved.kind.value},segment={saved.segment_id or ''}",
        )
        return self._label_freshness(saved)

    def save_v2mom(self, v2mom: V2MOM) -> V2MOM:
        """Persist the vision, values, methods, obstacles, and measures."""
        return self.repo.add_v2mom(v2mom)

    def get_v2mom(self) -> V2MOM | None:
        """The stored vision and its lists, or ``None`` when none was captured."""
        return self.repo.get_v2mom()

    def link_outcome(self, outcome_id: str, field: str, text: str) -> Outcome:
        """Record that an outcome advances one V2MOM method or measure.

        The target must exist *now*: ``text`` is matched against the current
        vision under ``field`` and unknown text is a validation error naming the
        entries that do exist, never a fuzzy match. Linking the same pair twice
        is idempotent.
        """
        outcome = self.repo.get_outcome(outcome_id)
        if outcome is None:
            raise OutcomeNotFoundError(outcome_id)
        objective = self._resolve_objective(field, text)
        alignment = OutcomeAlignment(field=field, key=objective.key, text=objective.text)
        if any(
            existing.field == alignment.field and existing.key == alignment.key
            for existing in outcome.trace
        ):
            return outcome
        # The repository event payload must stay JSON-serializable, so the link
        # travels as its plain dict form rather than as the model.
        trace = [*outcome.trace, alignment.model_dump(mode="json")]
        updated = self.repo.update_outcome(outcome_id, {"trace": trace})
        if updated is None:
            raise OutcomeNotFoundError(outcome_id)
        return updated

    def unlink_outcome(self, outcome_id: str, field: str, key: str) -> Outcome:
        """Remove one link from an outcome. Removing a link that is not there is a no-op."""
        outcome = self.repo.get_outcome(outcome_id)
        if outcome is None:
            raise OutcomeNotFoundError(outcome_id)
        remaining = [
            alignment.model_dump(mode="json")
            for alignment in outcome.trace
            if not (alignment.field == field and alignment.key == key)
        ]
        updated = self.repo.update_outcome(outcome_id, {"trace": remaining})
        if updated is None:
            raise OutcomeNotFoundError(outcome_id)
        return updated

    def list_alignments(self, outcome_id: str | None = None) -> list[dict[str, str]]:
        """Every recorded link, optionally for one outcome."""
        outcomes = (
            [self.repo.get_outcome(outcome_id)]
            if outcome_id is not None
            else list(self.repo.outcomes.values())
        )
        return [
            {
                "outcome_id": outcome.id,
                "field": alignment.field,
                "key": alignment.key,
                "text": alignment.text,
            }
            for outcome in outcomes
            if outcome is not None
            for alignment in outcome.trace
        ]

    def add_link(self, link: Link) -> Link:
        """Create a typed link between two entities.

        Duplicate links (same source, target, and relationship) raise
        ``ConflictError``. The model validates the relationship type and
        entity types.
        """
        return self.repo.add_link(link)

    def list_links(
        self,
        source_type: str | None = None,
        source_id: str | None = None,
        target_type: str | None = None,
        target_id: str | None = None,
        relationship_type: str | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[Link]:
        """List links, optionally filtered by source/target entity and relationship type."""
        return self.repo.list_links(
            source_type=source_type,
            source_id=source_id,
            target_type=target_type,
            target_id=target_id,
            relationship_type=relationship_type,
            limit=limit,
            offset=offset,
        )

    def remove_link(self, link_id: str) -> bool:
        """Remove a link by ID. Returns ``True`` if removed, ``False`` if not found."""
        return self.repo.remove_link(link_id)

    def traceability_report(self) -> TraceabilityReport:
        """The three failures: orphans, unfunded objectives, and drift.

        Read-only: it never repairs a link, and with no objectives defined it
        says so rather than returning three empty sections.
        """
        return compute_traceability_report(self.repo.get_v2mom(), list(self.repo.outcomes.values()))

    def _resolve_objective_links(
        self, objectives: Sequence[Mapping[str, str]] | None
    ) -> list[dict[str, str]] | None:
        """Resolve a list of ``{field, text}`` links against the stored vision.

        Every entry must name a method or measure the vision holds *now*; an
        unknown one is a validation error naming the entries that do exist,
        never a fuzzy match. ``None`` means "leave the links untouched"; an
        empty list means "this outcome advances nothing", which is legal and
        reported as an orphan rather than refused.
        """
        if objectives is None:
            return None
        resolved: list[dict[str, str]] = []
        seen: set[tuple[str, str]] = set()
        for index, entry in enumerate(objectives):
            if not isinstance(entry, Mapping) or "field" not in entry or "text" not in entry:
                raise ValidationError(f"objective link {index} must have 'field' and 'text'")
            field = str(entry["field"])
            objective = self._resolve_objective(field, str(entry["text"]))
            if (objective.field, objective.key) in seen:
                continue
            seen.add((objective.field, objective.key))
            resolved.append(
                OutcomeAlignment(field=field, key=objective.key, text=objective.text).model_dump(
                    mode="json"
                )
            )
        return resolved

    def _resolve_objective(self, field: str, text: str) -> Objective:
        """Find the current objective named by ``text``, or refuse.

        The refusal names the entries that do exist, because "unknown objective"
        with no list is a dead end for the caller.
        """
        objectives = objectives_from_v2mom(self.repo.get_v2mom())
        available = [item for item in objectives if item.field == field]
        wanted = objective_key(field, text)
        for objective in available:
            if objective.key == wanted:
                return objective
        known = ", ".join(f'"{item.text}"' for item in available) or "none"
        raise ValidationError(
            f"No {field} in the vision matches {text!r}. Current {field}s: {known}."
        )
