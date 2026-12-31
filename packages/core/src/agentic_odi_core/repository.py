"""Repository interfaces and in-memory implementation."""

from __future__ import annotations

import copy
import hashlib
import json
import logging
import threading
import unicodedata
from collections.abc import Iterator
from contextlib import AbstractContextManager, contextmanager
from datetime import datetime, timezone
from typing import Any, Protocol, TypeVar

from pydantic import ValidationError as PydanticValidationError

from agentic_odi_core.briefing import Briefing
from agentic_odi_core.errors import ConflictError, ValidationError
from agentic_odi_core.mapping import OutcomeProposal, ProposalStatus
from agentic_odi_core.models import (
    BRIEF_ID,
    V2MOM,
    Alternative,
    AlternativeLink,
    Bet,
    BetRecord,
    Brief,
    CandidateSolution,
    CandidateStatus,
    Conversation,
    CustomerOutcome,
    Decision,
    DecisionRecord,
    EntityType,
    Evidence,
    ExtractedCandidate,
    Interview,
    InterviewQuote,
    Job,
    Link,
    MeasurementRecord,
    Message,
    Observation,
    Outcome,
    OutcomeCandidate,
    ScheduledWork,
    ScoreSnapshot,
    Segment,
    Signal,
    Step,
    Strategy,
    Study,
    StudyUsage,
    SurveyInputSet,
    Theme,
    parse_iso_timestamp,
)

_Item = TypeVar("_Item")

#: Characters a connector may wrap a quote in; stripped before fingerprinting so
#: ``"Lost hours"`` and ``Lost hours`` identify the same customer sentence.
_WRAPPING_QUOTES = "\"'“”‘’«»"

log = logging.getLogger(__name__)

#: A workspace has exactly one V2MOM, and the model carries no id, so the store
#: keys it by this constant rather than a generated one.
V2MOM_ID = "v2mom"

#: Fixed, values-free guidance for model-level validators, whose Pydantic error
#: has an empty ``loc``. Keyed by model name so the update error still names the
#: affected fields and how to correct them without copying validator messages,
#: which may embed caller input.
_MODEL_UPDATE_DIAGNOSTICS = {
    "Outcome": (
        "value_basis/value_source, importance_n/satisfaction_n/score_method, "
        "opportunity_low/opportunity_high: set a value_source for a market or "
        "pilot value_basis; a sample above one needs a survey or import "
        "score_method; provide both opportunity band bounds together with "
        "opportunity_low not exceeding opportunity_high"
    ),
    "SurveyInputSet": (
        "respondent_refs/pairs: respondent_refs must be empty or one token per pair"
    ),
    "Study": (
        "status/closed_at: a closed study needs closed_at and an open study must not carry it"
    ),
    "Theme": "parent_id/id: a theme cannot be its own parent",
    "Link": (
        "source_type/source_id/target_type/target_id/relationship_type, "
        "external_system/external_id: a link cannot target itself, endpoints "
        "must fit relationship_type, and external_system/external_id must be "
        "set together or both omitted"
    ),
}


def validate_model_update(model: type[Any], current: dict[str, Any]) -> Any:
    """Validate a merged live update, raising the domain ``ValidationError``.

    Carries field locations and Pydantic error types (or fixed field guidance
    for model-level failures) without echoing caller values, so diagnosed
    failures cannot leak unvalidated input in the message or chained traceback.
    """
    try:
        return model.model_validate(current)
    except PydanticValidationError as exc:
        failures = ", ".join(
            f"{'.'.join(str(part) for part in err['loc'])}: {err['type']}"
            if err["loc"]
            else f"model: {_MODEL_UPDATE_DIAGNOSTICS.get(model.__name__, 'validation failed')}"
            for err in exc.errors()
        )
        raise ValidationError(
            f"invalid {model.__name__} update: {failures or 'validation failed'}"
        ) from None


#: Event types that describe a stored write but do not advance the input
#: revision. A briefing is a derived read-model of a finished run: persisting
#: it must not make previously derived records appear stale, and replaying the
#: log must rebuild briefings without re-numbering the real changes.
_DERIVED_EVENT_TYPES: frozenset[str] = frozenset({"BRIEFING_WRITTEN"})


def rank_outcomes(outcomes: list[Outcome], by: str = "opportunity_score") -> list[Outcome]:
    """Rank outcomes, highest first, unscored last.

    ``by`` keeps ``opportunity_score`` as the default so no existing caller
    changes silently. ``by="opportunity_low"`` ranks by the low end of the band
    — the honest ordering — falling back to the point score when no band is
    stored, and keeps unscored outcomes last rather than sorting them as zero.
    An unknown ``by`` is rejected rather than silently ignored.
    """
    if by not in ("opportunity_score", "opportunity_low"):
        raise ValueError(f"unknown ranking key {by!r}")

    def key(outcome: Outcome) -> tuple[bool, float]:
        if by == "opportunity_low":
            basis = outcome.opportunity_low
            if basis is None:
                basis = outcome.opportunity_score
        else:
            basis = outcome.opportunity_score
        return (basis is None, -(basis or 0.0))

    return sorted(outcomes, key=key)


def page(items: list[_Item], limit: int | None = None, offset: int = 0) -> list[_Item]:
    """Slice a list for pagination; no arguments returns everything.

    ``limit``/``offset`` are validated here so both repositories reject a
    nonsensical page the same way instead of silently slicing from the end.
    """
    if offset < 0:
        raise ValueError("offset must be >= 0")
    if limit is not None and limit < 0:
        raise ValueError("limit must be >= 0")
    sliced = items[offset:] if offset else items
    return sliced if limit is None else sliced[:limit]


def link_identity(link: Link) -> tuple[str, str, str, str, str]:
    """The five columns that make two links the same relationship.

    Duplicates are a property of the endpoints and the relationship, not of the
    generated id, so both repositories key on this tuple.
    """
    return (
        link.source_type,
        link.source_id,
        link.target_type,
        link.target_id,
        link.relationship_type.value,
    )


def rank_signals(signals: list[Signal]) -> list[Signal]:
    """Surfaced signals, newest first.

    Dismissed signals left the feed; budget-suppressed ones were recorded but
    are not surfaced, so neither kind appears. Urgent signals bypass the
    budget, so they were never suppressed in the first place.
    """
    return sorted(
        (signal for signal in signals if signal.dismissed_at is None and not signal.suppressed),
        key=lambda signal: signal.created_at,
        reverse=True,
    )


def unread_signals(signals: list[Signal]) -> list[Signal]:
    """Unread means unseen: surfaced and not yet read."""
    return [signal for signal in rank_signals(signals) if signal.read_at is None]


def signals_about(
    signals: list[Signal],
    subject_kind: str | None = None,
    subject_ids: list[str] | None = None,
) -> list[Signal]:
    """Signals matching ``subject_kind`` and/or ``subject_ids``.

    ``None`` means "do not filter" on that dimension: omitting both reads the
    whole feed, passing ``subject_kind`` alone returns every signal for that
    kind of subject, and passing ``subject_ids=[]`` matches nothing rather than
    quietly reading as the whole feed. ``subject_kind`` and ``subject_ids``
    narrow independently because ids are unique within a kind and not across
    kinds.
    """
    if subject_kind is None and subject_ids is None:
        return list(signals)
    allowed = None if subject_ids is None else set(subject_ids)
    return [
        signal
        for signal in signals
        if (subject_kind is None or signal.subject_kind == subject_kind)
        and (allowed is None or (signal.subject_id is not None and signal.subject_id in allowed))
    ]


OUTCOME_SORTS = ("opportunity_score", "insertion")


def sort_outcomes(items: list[Outcome], sort: str = "opportunity_score") -> list[Outcome]:
    """Order outcomes for reading, best opportunity first by default.

    ``opportunity_score`` puts the highest scores first and leaves unscored
    outcomes last, since a missing score is not evidence of low opportunity.
    ``insertion`` keeps whatever order the store produced.
    """
    if sort == "insertion":
        return list(items)
    if sort not in OUTCOME_SORTS:
        raise ValueError(f"Unknown outcome sort: {sort}")
    return rank_outcomes(items)


def compute_evidence_fingerprint(
    source_kind: str,
    source_name: str,
    name: str,
    content: str,
    url: str | None,
    raw: dict[str, Any] | None,
) -> str:
    """Fingerprint for an evidence record: sha256 over its content-defining fields.

    Records that share ``source_kind``, ``source_name``, ``name``, ``content``,
    ``url`` and ``raw`` describe the same customer quote / observation, so a
    repeat import or promotion must not create a duplicate evidence row.
    """
    payload = json.dumps(
        [source_kind, source_name, name, content, url or "", raw or {}],
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def normalize_quote_text(text: str) -> str:
    """Normalize quote text so two renderings of one quote share an identity.

    Unicode NFC, collapsed whitespace, casefold, wrapping quotes removed, and
    terminal punctuation stripped. A connector that re-renders the same
    sentence — extra spaces, a smart quote, a trailing period — must not look
    like a second customer.
    """
    normalized = unicodedata.normalize("NFC", text or "")
    normalized = " ".join(normalized.split()).casefold()
    while normalized and normalized[0] in _WRAPPING_QUOTES:
        normalized = normalized[1:].lstrip()
    while normalized and normalized[-1] in _WRAPPING_QUOTES:
        normalized = normalized[:-1].rstrip()
    normalized = normalized.rstrip(".!?,;:")
    return normalized


def compute_promotion_fingerprint(source_kind: str, source_name: str, content: str) -> str:
    """Fingerprint a quote by what identifies it, not how it was labelled.

    Hashes the source with the *normalized* content, joined by ``\\x1f`` the way
    signals do. ``name`` and ``raw`` are deliberately excluded: connectors
    relabel records and payloads carry fetch timestamps, so including them
    would let one quote become several opportunities.
    """
    payload = "\x1f".join([source_kind or "", source_name or "", normalize_quote_text(content)])
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


class Repository(Protocol):
    jobs: dict[str, Job]
    steps: dict[str, Step]
    outcomes: dict[str, Outcome]
    proposals: dict[str, OutcomeProposal]
    customer_outcomes: dict[str, CustomerOutcome]
    alternatives: dict[str, Alternative]
    alternative_links: dict[tuple[str, str], AlternativeLink]
    evidence: dict[str, Evidence]
    decisions: dict[str, Decision]
    bets: dict[str, Bet]
    score_snapshots: list[ScoreSnapshot]
    extracted_candidates: dict[str, ExtractedCandidate]
    decision_records: dict[str, DecisionRecord]
    bet_records: dict[str, BetRecord]
    measurements: dict[str, MeasurementRecord]
    signals: dict[str, Signal]
    scheduled_work: dict[str, ScheduledWork]
    survey_input_sets: dict[str, SurveyInputSet]
    segments: dict[str, Segment]
    strategies: dict[str, Strategy]
    candidates: dict[str, CandidateSolution]
    v2mom: dict[str, V2MOM]
    studies: dict[str, Study]
    study_usage: dict[str, StudyUsage]
    interviews: dict[str, Interview]
    quotes: dict[str, InterviewQuote]
    outcome_candidates: dict[str, OutcomeCandidate]
    links: dict[str, Link]
    themes: dict[str, Theme]

    def add_job(self, job: Job) -> Job: ...
    def list_jobs(self, limit: int | None = None, offset: int = 0) -> list[Job]: ...
    def get_job(self, job_id: str) -> Job | None: ...
    def update_job(self, job_id: str, updates: dict) -> Job | None: ...
    def delete_job(self, job_id: str) -> bool: ...
    def add_step(self, step: Step) -> Step: ...
    def get_step(self, step_id: str) -> Step | None: ...
    def list_steps(self, limit: int | None = None, offset: int = 0) -> list[Step]: ...
    def get_steps_for_job(
        self, job_id: str, limit: int | None = None, offset: int = 0
    ) -> list[Step]: ...
    def update_step(self, step_id: str, updates: dict) -> Step | None: ...
    def delete_step(self, step_id: str) -> bool: ...
    def add_outcome(self, outcome: Outcome) -> Outcome: ...
    def get_outcome(self, outcome_id: str) -> Outcome | None: ...
    def get_outcomes(
        self,
        job_id: str,
        step_id: str | None = None,
        limit: int | None = None,
        offset: int = 0,
        sort: str = "opportunity_score",
    ) -> list[Outcome]: ...
    def update_outcome(self, outcome_id: str, updates: dict) -> Outcome | None: ...
    def delete_outcome(self, outcome_id: str) -> bool: ...
    def add_customer_outcome(self, co: CustomerOutcome) -> CustomerOutcome: ...
    def get_customer_outcome(self, outcome_id: str) -> CustomerOutcome | None: ...
    def list_customer_outcomes(
        self,
        job_id: str | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[CustomerOutcome]: ...
    def update_customer_outcome(self, outcome_id: str, updates: dict) -> CustomerOutcome | None: ...
    def delete_customer_outcome(self, outcome_id: str) -> bool: ...
    def add_alternative(self, alternative: Alternative) -> Alternative: ...
    def get_alternative(self, alternative_id: str) -> Alternative | None: ...
    def list_alternatives(
        self, job_id: str | None = None, limit: int | None = None, offset: int = 0
    ) -> list[Alternative]: ...
    def delete_alternative(self, alternative_id: str) -> bool: ...
    def link_alternative(self, link: AlternativeLink) -> AlternativeLink: ...
    def get_alternative_link(
        self, outcome_id: str, alternative_id: str
    ) -> AlternativeLink | None: ...
    def list_alternative_links(
        self,
        outcome_id: str | None = None,
        alternative_id: str | None = None,
        job_id: str | None = None,
    ) -> list[AlternativeLink]: ...
    def unlink_alternative(self, outcome_id: str, alternative_id: str) -> bool: ...
    def add_evidence(self, evidence: Evidence) -> Evidence: ...
    def get_evidence(self, evidence_id: str) -> Evidence | None: ...
    def get_evidence_by_fingerprint(
        self,
        source_kind: str,
        source_name: str,
        name: str,
        content: str,
        url: str | None,
        raw: dict[str, Any] | None,
    ) -> Evidence | None: ...
    def update_evidence(self, evidence_id: str, updates: dict[str, Any]) -> Evidence | None: ...
    def list_evidence(
        self,
        job_id: str | None = None,
        step_id: str | None = None,
        outcome_id: str | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[Evidence]: ...
    def delete_evidence(self, evidence_id: str) -> bool: ...
    def add_decision(self, decision: Decision) -> Decision: ...
    def get_decision(self, decision_id: str) -> Decision | None: ...
    def list_decisions(
        self, job_id: str, limit: int | None = None, offset: int = 0
    ) -> list[Decision]: ...
    def update_decision(self, decision_id: str, updates: dict) -> Decision | None: ...
    def add_bet(self, bet: Bet) -> Bet: ...
    def get_bet(self, bet_id: str) -> Bet | None: ...
    def list_bets(
        self,
        job_id: str | None = None,
        decision_id: str | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[Bet]: ...
    def update_bet(self, bet_id: str, updates: dict) -> Bet | None: ...
    def delete_segment(self, segment_id: str) -> bool: ...
    def add_score_snapshot(self, snapshot: ScoreSnapshot) -> ScoreSnapshot: ...
    def list_score_snapshots(self, outcome_id: str | None = None) -> list[ScoreSnapshot]: ...
    def add_extracted_candidate(self, candidate: ExtractedCandidate) -> ExtractedCandidate: ...
    def get_extracted_candidate(self, candidate_id: str) -> ExtractedCandidate | None: ...
    def list_extracted_candidates(
        self,
        quote_id: str | None = None,
        job_id: str | None = None,
        status: CandidateStatus | None = None,
        limit: int | None = None,
        offset: int = 0,
        interview_id: str | None = None,
    ) -> list[ExtractedCandidate]: ...
    def update_extracted_candidate(
        self, candidate_id: str, updates: dict
    ) -> ExtractedCandidate | None: ...
    def update_extracted_candidate_if_status(
        self,
        candidate_id: str,
        expected_status: CandidateStatus,
        updates: dict,
    ) -> ExtractedCandidate | None:
        """Apply ``updates`` only if the candidate is currently ``expected_status``.

        The atomic decision transition: returns the updated candidate, or
        ``None`` when the row is missing or its status has moved on. Callers
        re-read to distinguish those two cases.
        """
        ...

    def add_decision_record(self, decision: DecisionRecord) -> DecisionRecord: ...
    def get_decision_record(self, decision_id: str) -> DecisionRecord | None: ...
    def list_decision_records(
        self, subject_id: str | None = None, limit: int | None = None, offset: int = 0
    ) -> list[DecisionRecord]: ...
    def add_bet_record(self, bet: BetRecord) -> BetRecord: ...
    def get_bet_record(self, bet_id: str) -> BetRecord | None: ...
    def list_bet_records(
        self, decision_id: str | None = None, limit: int | None = None, offset: int = 0
    ) -> list[BetRecord]: ...
    def add_measurement(self, measurement: MeasurementRecord) -> MeasurementRecord: ...
    def get_measurement(self, measurement_id: str) -> MeasurementRecord | None: ...
    def list_measurements(
        self, bet_id: str | None = None, limit: int | None = None, offset: int = 0
    ) -> list[MeasurementRecord]: ...
    def add_signal(self, signal: Signal) -> Signal: ...
    def get_signal(self, signal_id: str) -> Signal | None: ...
    def list_signals(
        self,
        unread_only: bool = False,
        limit: int = 50,
        subject_kind: str | None = None,
        subject_ids: list[str] | None = None,
    ) -> list[Signal]: ...
    def mark_signal_read(self, signal_id: str) -> Signal | None: ...
    def dismiss_signal(self, signal_id: str) -> Signal | None: ...
    def count_unread_signals(self) -> int: ...
    def add_scheduled_work(self, work: ScheduledWork) -> ScheduledWork: ...
    def get_scheduled_work(self, work_id: str) -> ScheduledWork | None: ...
    def list_scheduled_work(
        self, job_id: str | None = None, status: str | None = None
    ) -> list[ScheduledWork]: ...
    def update_scheduled_work(self, work_id: str, updates: dict) -> ScheduledWork | None: ...
    def delete_scheduled_work(self, work_id: str) -> bool: ...
    def add_briefing(self, briefing: Briefing) -> Briefing: ...
    def get_latest_briefing(self) -> Briefing | None: ...
    def list_briefings(self) -> list[Briefing]: ...
    def add_segment(self, segment: Segment) -> Segment: ...
    def get_segment(self, segment_id: str) -> Segment | None: ...
    def list_segments(self, job_id: str | None = None) -> list[Segment]: ...
    def update_segment(self, segment_id: str, updates: dict) -> Segment | None: ...
    def add_study(self, study: Study) -> Study: ...
    def get_study(self, study_id: str) -> Study | None: ...
    def list_studies(self, job_id: str | None = None) -> list[Study]: ...
    def update_study(self, study_id: str, updates: dict) -> Study | None: ...
    def add_study_usage(self, usage: StudyUsage) -> StudyUsage: ...
    def list_study_usage(self, study_id: str) -> list[StudyUsage]: ...
    def add_link(self, link: Link) -> Link: ...
    def get_link(self, link_id: str) -> Link | None: ...
    def list_links(
        self,
        source_type: str | None = None,
        source_id: str | None = None,
        target_type: str | None = None,
        target_id: str | None = None,
        relationship_type: str | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[Link]: ...
    def remove_link(self, link_id: str) -> bool: ...
    def add_theme(self, theme: Theme) -> Theme: ...
    def get_theme(self, theme_id: str) -> Theme | None: ...
    def list_themes(self, job_id: str | None = None) -> list[Theme]: ...
    def update_theme(self, theme_id: str, updates: dict) -> Theme | None: ...
    def delete_theme(self, theme_id: str) -> bool: ...
    def change_theme_membership(
        self, outcome_id: str, added: list[str], removed: list[str]
    ) -> Outcome | None: ...
    def add_strategy(self, strategy: Strategy) -> Strategy: ...
    def get_strategy(self, strategy_id: str) -> Strategy | None: ...
    def list_strategies(self, segment_id: str | None = None) -> list[Strategy]: ...
    def update_strategy(self, strategy_id: str, updates: dict) -> Strategy | None: ...
    def add_interview(self, interview: Interview) -> Interview: ...
    def get_interview(self, interview_id: str) -> Interview | None: ...
    def list_interviews(
        self,
        job_id: str | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[Interview]: ...
    def update_interview(self, interview_id: str, updates: dict) -> Interview | None: ...
    def delete_interview(self, interview_id: str) -> list[str]: ...
    def add_quote(self, quote: InterviewQuote) -> InterviewQuote: ...
    def get_quote(self, quote_id: str) -> InterviewQuote | None: ...
    def list_quotes(self, interview_id: str) -> list[InterviewQuote]: ...
    def add_candidate(self, candidate: CandidateSolution) -> CandidateSolution: ...
    def get_candidate(self, candidate_id: str) -> CandidateSolution | None: ...
    def list_candidates(self) -> list[CandidateSolution]: ...
    def update_candidate(self, candidate_id: str, updates: dict) -> CandidateSolution | None: ...
    def add_proposal(self, proposal: OutcomeProposal) -> OutcomeProposal: ...
    def get_proposal(self, proposal_id: str) -> OutcomeProposal | None: ...
    def list_proposals(self, status: ProposalStatus | None = None) -> list[OutcomeProposal]: ...
    def update_proposal(self, proposal_id: str, updates: dict) -> OutcomeProposal | None: ...

    def add_outcome_candidate(self, candidate: OutcomeCandidate) -> OutcomeCandidate: ...
    def get_outcome_candidate(self, candidate_id: str) -> OutcomeCandidate | None: ...
    def list_outcome_candidates(
        self,
        interview_id: str | None = None,
        status: CandidateStatus | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[OutcomeCandidate]: ...
    def update_outcome_candidate(
        self, candidate_id: str, updates: dict
    ) -> OutcomeCandidate | None: ...
    def delete_outcome_candidate(self, candidate_id: str) -> bool: ...

    def add_conversation(self, conversation: Conversation) -> Conversation: ...
    def get_conversation(self, conversation_id: str) -> Conversation | None: ...
    def list_conversations(
        self, limit: int | None = None, offset: int = 0
    ) -> list[Conversation]: ...
    def update_conversation(self, conversation_id: str, updates: dict) -> Conversation | None: ...
    def delete_conversation(self, conversation_id: str) -> bool: ...
    def add_message(self, message: Message) -> Message: ...
    def list_messages(
        self, conversation_id: str, limit: int | None = None, before: str | None = None
    ) -> list[Message]: ...
    def save_brief(self, brief: Brief) -> Brief: ...
    def get_brief(self) -> Brief | None: ...
    def add_observation(self, observation: Observation) -> Observation: ...
    def get_observation(self, observation_id: str) -> Observation | None: ...
    def list_observations(
        self, status: str | None = None, limit: int | None = None, offset: int = 0
    ) -> list[Observation]: ...
    def update_observation(self, observation_id: str, updates: dict) -> Observation | None: ...
    def delete_observation(self, observation_id: str) -> bool: ...

    def last_event_id(self) -> int: ...

    def last_input_event_id(self) -> int: ...

    def add_survey_input_set(self, input_set: SurveyInputSet) -> SurveyInputSet: ...
    def get_survey_input_set(self, outcome_id: str) -> SurveyInputSet | None: ...
    def delete_survey_input_set(self, outcome_id: str) -> bool: ...
    def clear(self) -> None: ...
    def reload(self) -> None: ...
    def commit(self) -> None: ...
    def checkpoint(self, mode: str = "TRUNCATE") -> None: ...
    @property
    def integrity(self) -> str: ...
    def close(self) -> None: ...
    def health(self) -> bool: ...

    def transaction(self) -> AbstractContextManager[None]:
        """Run a multi-event write as one atomic unit (roll back on failure)."""
        ...

    def add_v2mom(self, v2mom: V2MOM) -> V2MOM: ...

    def get_v2mom(self) -> V2MOM | None: ...


class InMemoryRepository:
    #: Guards the check-and-set in ``update_extracted_candidate_if_status`` so
    #: two deciders cannot both flip one candidate from ``proposed``, and
    #: serializes in-memory transaction blocks so a concurrent rollback cannot
    #: restore an older snapshot over another writer's committed work.
    #: Class-level: a lock is synchronization, not per-instance store state,
    #: so ``clear()`` parity over instance attributes must not see it.
    _candidate_decision_lock = threading.RLock()

    def __init__(self) -> None:
        self.jobs: dict[str, Job] = {}
        self.steps: dict[str, Step] = {}
        self.outcomes: dict[str, Outcome] = {}
        self.proposals: dict[str, OutcomeProposal] = {}
        self.customer_outcomes: dict[str, CustomerOutcome] = {}
        self.alternatives: dict[str, Alternative] = {}
        self.alternative_links: dict[tuple[str, str], AlternativeLink] = {}
        self.evidence: dict[str, Evidence] = {}
        self.decisions: dict[str, Decision] = {}
        self.bets: dict[str, Bet] = {}
        self.score_snapshots: list[ScoreSnapshot] = []
        self.extracted_candidates: dict[str, ExtractedCandidate] = {}
        self.decision_records: dict[str, DecisionRecord] = {}
        self.bet_records: dict[str, BetRecord] = {}
        self.measurements: dict[str, MeasurementRecord] = {}
        self.signals: dict[str, Signal] = {}
        self.scheduled_work: dict[str, ScheduledWork] = {}
        self.survey_input_sets: dict[str, SurveyInputSet] = {}
        #: Keyed by run id: a rerun of the same run replaces its own briefing
        #: instead of leaving two behind.
        self.briefings: dict[str, Briefing] = {}
        self.segments: dict[str, Segment] = {}
        self.strategies: dict[str, Strategy] = {}
        #: Stage 6's candidates: proposed solutions linked to the outcomes they serve.
        self.candidates: dict[str, CandidateSolution] = {}
        #: Quote-extracted candidates awaiting review, distinct from stage-6 solutions.
        self.outcome_candidates: dict[str, OutcomeCandidate] = {}
        #: The store holds one vision; it is keyed by a fixed name rather than a
        #: generated id because a workspace has exactly one V2MOM.
        self.v2mom: dict[str, V2MOM] = {}
        self.studies: dict[str, Study] = {}
        self.study_usage: dict[str, StudyUsage] = {}
        self.conversations: dict[str, Conversation] = {}
        self.messages: dict[str, Message] = {}
        self.observations: dict[str, Observation] = {}
        #: A workspace holds one brief, keyed by the fixed name the model declares.
        self.brief: dict[str, Brief] = {}
        self.interviews: dict[str, Interview] = {}
        self.quotes: dict[str, InterviewQuote] = {}
        self.links: dict[str, Link] = {}
        self.themes: dict[str, Theme] = {}
        self._last_event_id = 0
        self._last_input_event_id = 0

    def last_event_id(self) -> int:
        """Id of the most recent stored write, 0 before any.

        Mirrors ``SQLiteRepository.last_event_id``: the id names the change, so
        a signal can point at what produced it. In the event-sourced store the id
        is the appended row's rowid and these two are the same thing.
        """
        return self._last_event_id

    def last_input_event_id(self) -> int:
        """Id of the most recent write that is an input to derivation.

        Segments and strategies are derived *from* the store, so writing one is
        not a change to the inputs a later derivation would read. Counting only
        the non-derived writes is what lets a freshly derived artifact read as
        current while a later outcome rescore makes it stale.
        """
        return self._last_input_event_id

    def _append_event(self) -> None:
        #: Spend an id only where the event-sourced store would append an event:
        #: a write that found nothing to change must not look like a new change.
        self._last_event_id += 1
        self._last_input_event_id = self._last_event_id

    def _append_non_input_event(self) -> None:
        #: A derived or non-derivation write (chat turns, conversations, briefs,
        #: observations, scheduled work) spends an event id without advancing
        #: the input revision, so unrelated writes never make segments stale.
        self._last_event_id += 1

    def _append_derived_event(self) -> None:
        #: A derived write spends an event id but leaves the input revision
        #: where it was, so deriving twice from the same inputs reads as fresh.
        self._append_non_input_event()

    def add_job(self, job: Job) -> Job:
        self._append_event()
        self.jobs[job.id] = job
        return job

    def list_jobs(self, limit: int | None = None, offset: int = 0) -> list[Job]:
        return page(list(self.jobs.values()), limit, offset)

    def get_job(self, job_id: str) -> Job | None:
        return self.jobs.get(job_id)

    def update_job(self, job_id: str, updates: dict) -> Job | None:
        job = self.jobs.get(job_id)
        if not job:
            return None
        # ``exclude_unset`` omits an id that was never passed explicitly, and
        # ``model_validate`` would then mint a fresh one. Pin it from the key.
        current = job.model_dump(exclude_unset=True)
        current.update(updates)
        current["id"] = job_id
        new_job = self._validate_update(type(job), current)
        self._append_event()
        self.jobs[job_id] = new_job
        return new_job

    def delete_job(self, job_id: str) -> bool:
        if job_id not in self.jobs:
            return False
        self._append_event()
        del self.jobs[job_id]
        deleted_steps = {k for k, v in self.steps.items() if v.job_id == job_id}
        for key in deleted_steps:
            del self.steps[key]
        deleted_outcomes = {k for k, v in self.outcomes.items() if v.job_id == job_id}
        for key in deleted_outcomes:
            del self.outcomes[key]
        for key in [k for k, v in self.customer_outcomes.items() if v.job_id == job_id]:
            del self.customer_outcomes[key]
        for key in [k for k, v in self.extracted_candidates.items() if v.job_id == job_id]:
            del self.extracted_candidates[key]
        self._cascade_decisions()
        for key in [k for k, v in self.alternatives.items() if v.job_id == job_id]:
            del self.alternatives[key]
        deleted_segments = {k for k, v in self.segments.items() if v.job_id == job_id}
        for key in deleted_segments:
            del self.segments[key]
        deleted_strategies = {
            k for k, v in self.strategies.items() if v.segment_id in deleted_segments
        }
        for key in deleted_strategies:
            del self.strategies[key]
        self._drop_orphan_alternative_links()
        #: Do not destroy research evidence: unlink references to the removed
        #: job, its steps and its outcomes instead of deleting the rows.
        for key, ev in list(self.evidence.items()):
            updates: dict[str, Any] = {}
            if ev.job_id == job_id:
                updates["job_id"] = None
            if ev.step_id in deleted_steps:
                updates["step_id"] = None
            if ev.outcome_id in deleted_outcomes:
                updates["outcome_id"] = None
            if updates:
                current = ev.model_dump(exclude_unset=True)
                current.update(updates)
                current["id"] = key
                self.evidence[key] = Evidence.model_validate(current)
        #: The PR's decisions and bets hang off the removed job's outcomes, so
        #: they cascade; the evidence rows stay, unlinked.
        for key in [k for k, v in self.decisions.items() if v.job_id == job_id]:
            del self.decisions[key]
        for key in [
            k
            for k, v in self.bets.items()
            if v.decision_id not in self.decisions or v.outcome_id not in self.outcomes
        ]:
            del self.bets[key]
        self.score_snapshots = [s for s in self.score_snapshots if s.outcome_id in self.outcomes]
        self._drop_orphan_survey_input_sets()
        for key in [k for k, v in self.interviews.items() if v.job_id == job_id]:
            del self.interviews[key]
            for quote_key in [q for q, v in self.quotes.items() if v.interview_id == key]:
                del self.quotes[quote_key]
            for candidate_key in [
                c for c, v in self.outcome_candidates.items() if v.interview_id == key
            ]:
                del self.outcome_candidates[candidate_key]
        self._drop_links_for_ids(
            {(EntityType.JOB, job_id)}
            | {(EntityType.STEP, key) for key in deleted_steps}
            | {(EntityType.OUTCOME, key) for key in deleted_outcomes}
            | {(EntityType.SEGMENT, key) for key in deleted_segments}
            | {(EntityType.STRATEGY, key) for key in deleted_strategies}
        )
        return True

    def add_step(self, step: Step) -> Step:
        self._append_event()
        self.steps[step.id] = step
        return step

    def get_step(self, step_id: str) -> Step | None:
        return self.steps.get(step_id)

    def get_steps_for_job(
        self, job_id: str, limit: int | None = None, offset: int = 0
    ) -> list[Step]:
        steps = [s for s in self.steps.values() if s.job_id == job_id]
        return page(steps, limit, offset)

    def update_step(self, step_id: str, updates: dict) -> Step | None:
        step = self.steps.get(step_id)
        if not step:
            return None
        # ``exclude_unset`` omits an id that was never passed explicitly, and
        # ``model_validate`` would then mint a fresh one. Pin it from the key.
        current = step.model_dump(exclude_unset=True)
        current.update(updates)
        current["id"] = step_id
        new_step = self._validate_update(type(step), current)
        self._append_event()
        self.steps[step_id] = new_step
        return new_step

    def delete_step(self, step_id: str) -> bool:
        if step_id not in self.steps:
            return False
        self._append_event()
        del self.steps[step_id]
        deleted_outcomes = {k for k, v in self.outcomes.items() if v.step_id == step_id}
        for key in deleted_outcomes:
            del self.outcomes[key]
        for key in [k for k, v in self.customer_outcomes.items() if v.step_id == step_id]:
            del self.customer_outcomes[key]
        for key in [k for k, v in self.extracted_candidates.items() if v.step_id == step_id]:
            del self.extracted_candidates[key]
        self._cascade_decisions()
        for key in [
            k
            for k, v in self.bets.items()
            if v.decision_id not in self.decisions or v.outcome_id not in self.outcomes
        ]:
            del self.bets[key]
        self.score_snapshots = [s for s in self.score_snapshots if s.outcome_id in self.outcomes]
        self._drop_orphan_alternative_links()
        #: Unlink evidence instead of destroying it.
        for key, ev in list(self.evidence.items()):
            updates: dict[str, Any] = {}
            if ev.step_id == step_id:
                updates["step_id"] = None
            if ev.outcome_id in deleted_outcomes:
                updates["outcome_id"] = None
            if updates:
                current = ev.model_dump(exclude_unset=True)
                current.update(updates)
                current["id"] = key
                self.evidence[key] = Evidence.model_validate(current)
        self._drop_orphan_survey_input_sets()
        self._drop_links_for_ids(
            {(EntityType.STEP, step_id)} | {(EntityType.OUTCOME, key) for key in deleted_outcomes}
        )
        return True

    def list_steps(self, limit: int | None = None, offset: int = 0) -> list[Step]:
        return page(list(self.steps.values()), limit, offset)

    def add_proposal(self, proposal: OutcomeProposal) -> OutcomeProposal:
        self._append_event()
        self.proposals[proposal.id] = proposal
        return proposal

    def get_proposal(self, proposal_id: str) -> OutcomeProposal | None:
        return self.proposals.get(proposal_id)

    def list_proposals(self, status: ProposalStatus | None = None) -> list[OutcomeProposal]:
        props = list(self.proposals.values())
        if status is not None:
            props = [p for p in props if p.status == status]
        return props

    def update_proposal(self, proposal_id: str, updates: dict) -> OutcomeProposal | None:
        proposal = self.proposals.get(proposal_id)
        if not proposal:
            return None
        current = proposal.model_dump(exclude_unset=True)
        current.update(updates)
        current["id"] = proposal_id
        new_proposal = self._validate_update(OutcomeProposal, current)
        self._append_event()
        self.proposals[proposal_id] = new_proposal
        return new_proposal

    def add_outcome(self, outcome: Outcome) -> Outcome:
        self._append_event()
        self.outcomes[outcome.id] = outcome
        return outcome

    def get_outcome(self, outcome_id: str) -> Outcome | None:
        return self.outcomes.get(outcome_id)

    def get_outcomes(
        self,
        job_id: str,
        step_id: str | None = None,
        limit: int | None = None,
        offset: int = 0,
        sort: str = "opportunity_score",
    ) -> list[Outcome]:
        outs = [o for o in self.outcomes.values() if o.job_id == job_id]
        if step_id is not None:
            outs = [o for o in outs if o.step_id == step_id]
        return page(sort_outcomes(outs, sort), limit, offset)

    def update_outcome(self, outcome_id: str, updates: dict) -> Outcome | None:
        outcome = self.outcomes.get(outcome_id)
        if not outcome:
            return None
        # ``exclude_unset`` omits an id that was never passed explicitly, and
        # ``model_validate`` would then mint a fresh one. Pin it from the key.
        current = outcome.model_dump(exclude_unset=True)
        current.update(updates)
        current["id"] = outcome_id
        new_outcome = self._validate_update(type(outcome), current)
        self._append_event()
        self.outcomes[outcome_id] = new_outcome
        return new_outcome

    def delete_outcome(self, outcome_id: str) -> bool:
        if outcome_id in self.outcomes:
            self._append_event()
            del self.outcomes[outcome_id]
            self.score_snapshots = [s for s in self.score_snapshots if s.outcome_id != outcome_id]
            self.survey_input_sets.pop(outcome_id, None)
            self._drop_orphan_alternative_links()
            #: Unlink evidence instead of destroying it: point outcome_id to NULL
            #: so the quote survives the outcome's removal.
            for key, ev in list(self.evidence.items()):
                if ev.outcome_id == outcome_id:
                    current = ev.model_dump(exclude_unset=True)
                    current["outcome_id"] = None
                    current["id"] = key
                    self.evidence[key] = Evidence.model_validate(current)
            for key in [
                k for k, v in self.extracted_candidates.items() if v.outcome_id == outcome_id
            ]:
                del self.extracted_candidates[key]
            self._cascade_decisions()
            for key in [
                k
                for k, v in self.bets.items()
                if v.decision_id not in self.decisions or v.outcome_id not in self.outcomes
            ]:
                del self.bets[key]
            self._drop_links_for_ids({(EntityType.OUTCOME, outcome_id)})
            return True
        return False

    def add_customer_outcome(self, co: CustomerOutcome) -> CustomerOutcome:
        self._append_event()
        self.customer_outcomes[co.id] = co
        return co

    def get_customer_outcome(self, outcome_id: str) -> CustomerOutcome | None:
        return self.customer_outcomes.get(outcome_id)

    def list_customer_outcomes(
        self,
        job_id: str | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[CustomerOutcome]:
        if job_id is None:
            items = list(self.customer_outcomes.values())
        else:
            items = [co for co in self.customer_outcomes.values() if co.job_id == job_id]
        return page(items, limit, offset)

    def update_customer_outcome(self, outcome_id: str, updates: dict) -> CustomerOutcome | None:
        co = self.customer_outcomes.get(outcome_id)
        if not co:
            return None
        # ``exclude_unset`` omits an id that was never passed explicitly, and
        # ``model_validate`` would then mint a fresh one. Pin it from the key.
        current = co.model_dump(exclude_unset=True)
        current.update(updates)
        current["id"] = outcome_id
        new_co = self._validate_update(type(co), current)
        self._append_event()
        self.customer_outcomes[outcome_id] = new_co
        return new_co

    def delete_customer_outcome(self, outcome_id: str) -> bool:
        if outcome_id in self.customer_outcomes:
            self._append_event()
            del self.customer_outcomes[outcome_id]
            return True
        return False

    def add_alternative(self, alternative: Alternative) -> Alternative:
        self.alternatives[alternative.id] = alternative
        return alternative

    def get_alternative(self, alternative_id: str) -> Alternative | None:
        return self.alternatives.get(alternative_id)

    def list_alternatives(
        self, job_id: str | None = None, limit: int | None = None, offset: int = 0
    ) -> list[Alternative]:
        if job_id is None:
            items = list(self.alternatives.values())
        else:
            items = [a for a in self.alternatives.values() if a.job_id == job_id]
        return page(items, limit, offset)

    def delete_alternative(self, alternative_id: str) -> bool:
        if alternative_id not in self.alternatives:
            return False
        del self.alternatives[alternative_id]
        for key in [k for k in self.alternative_links if k[1] == alternative_id]:
            del self.alternative_links[key]
        return True

    def link_alternative(self, link: AlternativeLink) -> AlternativeLink:
        self.alternative_links[(link.outcome_id, link.alternative_id)] = link
        return link

    def get_alternative_link(self, outcome_id: str, alternative_id: str) -> AlternativeLink | None:
        return self.alternative_links.get((outcome_id, alternative_id))

    def list_alternative_links(
        self,
        outcome_id: str | None = None,
        alternative_id: str | None = None,
        job_id: str | None = None,
    ) -> list[AlternativeLink]:
        items = list(self.alternative_links.values())
        if outcome_id is not None:
            items = [link for link in items if link.outcome_id == outcome_id]
        if alternative_id is not None:
            items = [link for link in items if link.alternative_id == alternative_id]
        if job_id is not None:
            # A link carries no job of its own; it belongs to the job its
            # alternative belongs to. Reading a whole job's links in one call is
            # what lets a facet avoid one request per outcome.
            items = [
                link
                for link in items
                if (alternative := self.alternatives.get(link.alternative_id)) is not None
                and alternative.job_id == job_id
            ]
        return items

    def unlink_alternative(self, outcome_id: str, alternative_id: str) -> bool:
        return self.alternative_links.pop((outcome_id, alternative_id), None) is not None

    def _cascade_decisions(self) -> None:
        """Drop decisions whose subject is gone, and their bets and measurements.

        Mirrors SQLite replay: a decision names an outcome as its subject;
        when that outcome is deleted the decision (and everything measured
        against it) is removed with it rather than left dangling.
        """
        orphaned = [
            k for k, d in self.decision_records.items() if d.subject_id not in self.outcomes
        ]
        for decision_id in orphaned:
            del self.decision_records[decision_id]
        for key in [
            k for k, b in self.bet_records.items() if b.decision_id not in self.decision_records
        ]:
            del self.bet_records[key]
        for key in [k for k, m in self.measurements.items() if m.bet_id not in self.bet_records]:
            del self.measurements[key]

    def _validate_update(self, model: type[Any], current: dict[str, Any]) -> Any:
        """Validate a merged update, raising the domain error callers can report."""
        return validate_model_update(model, current)

    def _drop_links_for_ids(self, deleted_endpoints: set[tuple[EntityType, str]]) -> None:
        """Remove every link touching a deleted typed entity endpoint (#1420).

        Matching both ``EntityType`` and ID avoids dropping an unrelated link
        whose entity of a different type happens to share the same caller-chosen ID.
        """
        if not deleted_endpoints:
            return
        for key in [
            k
            for k, link in self.links.items()
            if (link.source_type, link.source_id) in deleted_endpoints
            or (link.target_type, link.target_id) in deleted_endpoints
        ]:
            del self.links[key]

    def _drop_orphan_survey_input_sets(self) -> None:
        """Drop retained inputs whose outcome no longer exists (mirrors replay)."""
        for outcome_id in [k for k in self.survey_input_sets if k not in self.outcomes]:
            del self.survey_input_sets[outcome_id]

    def _drop_orphan_alternative_links(self) -> None:
        """Drop links whose outcome or alternative no longer exists.

        An alternative or outcome deletion must not leave a link that reads as a
        live observation of something that is gone.
        """
        for key in [
            k
            for k in self.alternative_links
            if k[0] not in self.outcomes or k[1] not in self.alternatives
        ]:
            del self.alternative_links[key]

    def add_evidence(self, evidence: Evidence) -> Evidence:
        self._append_event()
        self.evidence[evidence.id] = evidence
        return evidence

    def get_evidence(self, evidence_id: str) -> Evidence | None:
        return self.evidence.get(evidence_id)

    def list_evidence(
        self,
        job_id: str | None = None,
        step_id: str | None = None,
        outcome_id: str | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[Evidence]:
        items = list(self.evidence.values())
        if job_id is not None:
            items = [item for item in items if item.job_id == job_id]
        if step_id is not None:
            items = [item for item in items if item.step_id == step_id]
        if outcome_id is not None:
            items = [item for item in items if item.outcome_id == outcome_id]
        return page(items, limit, offset)

    def delete_evidence(self, evidence_id: str) -> bool:
        if evidence_id in self.evidence:
            self._append_event()
            del self.evidence[evidence_id]
            self._drop_links_for_ids({(EntityType.EVIDENCE, evidence_id)})
            return True
        return False

    def add_decision(self, decision: Decision) -> Decision:
        self.decisions[decision.id] = decision
        return decision

    def get_decision(self, decision_id: str) -> Decision | None:
        return self.decisions.get(decision_id)

    def list_decisions(
        self, job_id: str, limit: int | None = None, offset: int = 0
    ) -> list[Decision]:
        items = [d for d in self.decisions.values() if d.job_id == job_id]
        # Ordered by decision time, then insertion id, so history is stable.
        items.sort(key=lambda d: (parse_iso_timestamp(d.decided_at), d.id))
        return page(items, limit, offset)

    def update_decision(self, decision_id: str, updates: dict) -> Decision | None:
        decision = self.decisions.get(decision_id)
        if not decision:
            return None
        # ``exclude_unset`` omits an id that was never passed explicitly, and
        # ``model_validate`` would then mint a fresh one. Pin it from the key.
        current = decision.model_dump(exclude_unset=True)
        current.update(updates)
        current["id"] = decision_id
        new_decision = self._validate_update(type(decision), current)
        self.decisions[decision_id] = new_decision
        return new_decision

    def add_bet(self, bet: Bet) -> Bet:
        self.bets[bet.id] = bet
        return bet

    def get_bet(self, bet_id: str) -> Bet | None:
        return self.bets.get(bet_id)

    def list_bets(
        self,
        job_id: str | None = None,
        decision_id: str | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[Bet]:
        items = list(self.bets.values())
        if job_id is not None:
            decision_ids = {d.id for d in self.decisions.values() if d.job_id == job_id}
            items = [b for b in items if b.decision_id in decision_ids]
        if decision_id is not None:
            items = [b for b in items if b.decision_id == decision_id]
        # Insertion order, so a bet's history is stable across a reload.
        return page(items, limit, offset)

    def update_bet(self, bet_id: str, updates: dict) -> Bet | None:
        bet = self.bets.get(bet_id)
        if not bet:
            return None
        # ``exclude_unset`` omits an id that was never passed explicitly, and
        # ``model_validate`` would then mint a fresh one. Pin it from the key.
        current = bet.model_dump(exclude_unset=True)
        current.update(updates)
        current["id"] = bet_id
        new_bet = self._validate_update(type(bet), current)
        self.bets[bet_id] = new_bet
        return new_bet

    def delete_segment(self, segment_id: str) -> bool:
        # Deleting a segment never touches an outcome: the segment was a lens on
        # the outcomes, not their owner. Its strategies go with it.
        if segment_id not in self.segments:
            return False
        self._append_event()
        del self.segments[segment_id]
        deleted_strategies = {k for k, v in self.strategies.items() if v.segment_id == segment_id}
        for key in deleted_strategies:
            del self.strategies[key]
        self._drop_links_for_ids(
            {(EntityType.SEGMENT, segment_id)}
            | {(EntityType.STRATEGY, key) for key in deleted_strategies}
        )
        return True

    def add_extracted_candidate(self, candidate: ExtractedCandidate) -> ExtractedCandidate:
        self.extracted_candidates[candidate.id] = candidate
        return candidate

    def get_extracted_candidate(self, candidate_id: str) -> ExtractedCandidate | None:
        return self.extracted_candidates.get(candidate_id)

    def list_extracted_candidates(
        self,
        quote_id: str | None = None,
        job_id: str | None = None,
        status: CandidateStatus | None = None,
        limit: int | None = None,
        offset: int = 0,
        interview_id: str | None = None,
    ) -> list[ExtractedCandidate]:
        items = list(self.extracted_candidates.values())
        if quote_id is not None:
            items = [c for c in items if c.quote_id == quote_id]
        if job_id is not None:
            items = [c for c in items if c.job_id == job_id]
        if interview_id is not None:
            items = [c for c in items if c.interview_id == interview_id]
        if status is not None:
            items = [c for c in items if c.status is status]
        return page(items, limit, offset)

    def update_extracted_candidate(
        self, candidate_id: str, updates: dict
    ) -> ExtractedCandidate | None:
        candidate = self.extracted_candidates.get(candidate_id)
        if not candidate:
            return None
        # A full dump, not ``exclude_unset``: the id is generated by a factory and
        # would otherwise be dropped and regenerated, silently re-keying the
        # candidate out from under the caller that just decided it.
        current = candidate.model_dump()
        current.update(updates)
        current["id"] = candidate_id
        new_candidate = self._validate_update(type(candidate), current)
        self.extracted_candidates[candidate_id] = new_candidate
        return new_candidate

    def update_extracted_candidate_if_status(
        self,
        candidate_id: str,
        expected_status: CandidateStatus,
        updates: dict,
    ) -> ExtractedCandidate | None:
        with self._candidate_decision_lock:
            candidate = self.extracted_candidates.get(candidate_id)
            if candidate is None or candidate.status is not expected_status:
                return None
            # Full dump so the generated id is preserved, never regenerated.
            current = candidate.model_dump()
            current.update(updates)
            current["id"] = candidate_id
            new_candidate = self._validate_update(type(candidate), current)
            self.extracted_candidates[candidate_id] = new_candidate
            return new_candidate

    def add_decision_record(self, decision: DecisionRecord) -> DecisionRecord:
        self.decision_records[decision.id] = decision
        return decision

    def get_decision_record(self, decision_id: str) -> DecisionRecord | None:
        return self.decision_records.get(decision_id)

    def list_decision_records(
        self, subject_id: str | None = None, limit: int | None = None, offset: int = 0
    ) -> list[DecisionRecord]:
        items = list(self.decision_records.values())
        if subject_id is not None:
            items = [d for d in items if d.subject_id == subject_id]
        return page(items, limit, offset)

    def add_bet_record(self, bet: BetRecord) -> BetRecord:
        self.bet_records[bet.id] = bet
        return bet

    def get_bet_record(self, bet_id: str) -> BetRecord | None:
        return self.bet_records.get(bet_id)

    def list_bet_records(
        self, decision_id: str | None = None, limit: int | None = None, offset: int = 0
    ) -> list[BetRecord]:
        items = list(self.bet_records.values())
        if decision_id is not None:
            items = [b for b in items if b.decision_id == decision_id]
        return page(items, limit, offset)

    def add_measurement(self, measurement: MeasurementRecord) -> MeasurementRecord:
        self.measurements[measurement.id] = measurement
        return measurement

    def get_measurement(self, measurement_id: str) -> MeasurementRecord | None:
        return self.measurements.get(measurement_id)

    def list_measurements(
        self, bet_id: str | None = None, limit: int | None = None, offset: int = 0
    ) -> list[MeasurementRecord]:
        items = list(self.measurements.values())
        if bet_id is not None:
            items = [m for m in items if m.bet_id == bet_id]
        return page(items, limit, offset)

    def get_evidence_by_fingerprint(
        self,
        source_kind: str,
        source_name: str,
        name: str,
        content: str,
        url: str | None,
        raw: dict[str, Any] | None,
    ) -> Evidence | None:
        fingerprint = compute_evidence_fingerprint(
            source_kind, source_name, name, content, url, raw
        )
        for existing in self.evidence.values():
            if (
                compute_evidence_fingerprint(
                    existing.source_kind,
                    existing.source_name,
                    existing.name,
                    existing.content,
                    existing.url,
                    existing.raw,
                )
                == fingerprint
            ):
                return existing
        return None

    def update_evidence(self, evidence_id: str, updates: dict[str, Any]) -> Evidence | None:
        evidence = self.evidence.get(evidence_id)
        if not evidence:
            return None
        current = evidence.model_dump(exclude_unset=True)
        current.update(updates)
        current["id"] = evidence_id
        new_evidence = self._validate_update(type(evidence), current)
        self._append_event()
        self.evidence[evidence_id] = new_evidence
        return new_evidence

    def add_signal(self, signal: Signal) -> Signal:
        self._append_derived_event()
        self.signals[signal.id] = signal
        return signal

    def get_signal(self, signal_id: str) -> Signal | None:
        return self.signals.get(signal_id)

    def list_signals(
        self,
        unread_only: bool = False,
        limit: int = 50,
        subject_kind: str | None = None,
        subject_ids: list[str] | None = None,
    ) -> list[Signal]:
        # The subject filter applies before the page, so a subject read is a page
        # of that subject's history and not a page of the feed it might miss.
        items = signals_about(
            list(self.signals.values()),
            subject_kind=subject_kind,
            subject_ids=subject_ids,
        )
        items = unread_signals(items) if unread_only else rank_signals(items)
        return page(items, limit)

    def mark_signal_read(self, signal_id: str) -> Signal | None:
        signal = self.signals.get(signal_id)
        if signal is None:
            return None
        if signal.read_at is None:
            self._append_derived_event()
            signal.read_at = datetime.now(timezone.utc)
        return signal

    def dismiss_signal(self, signal_id: str) -> Signal | None:
        signal = self.signals.get(signal_id)
        if signal is None:
            return None
        if signal.dismissed_at is None:
            self._append_derived_event()
            signal.dismissed_at = datetime.now(timezone.utc)
        return signal

    def count_unread_signals(self) -> int:
        return len(unread_signals(list(self.signals.values())))

    def add_scheduled_work(self, work: ScheduledWork) -> ScheduledWork:
        self._append_non_input_event()
        self.scheduled_work[work.id] = work
        return work

    def get_scheduled_work(self, work_id: str) -> ScheduledWork | None:
        return self.scheduled_work.get(work_id)

    def list_scheduled_work(
        self, job_id: str | None = None, status: str | None = None
    ) -> list[ScheduledWork]:
        items = list(self.scheduled_work.values())
        if job_id is not None:
            items = [item for item in items if item.job_id == job_id]
        if status is not None:
            items = [item for item in items if item.status == status]
        return items

    def update_scheduled_work(self, work_id: str, updates: dict) -> ScheduledWork | None:
        work = self.scheduled_work.get(work_id)
        if not work:
            return None
        current = work.model_dump(exclude_unset=True)
        current.update(updates)
        current["id"] = work_id
        new_work = self._validate_update(type(work), current)
        self._append_non_input_event()
        self.scheduled_work[work_id] = new_work
        return new_work

    def delete_scheduled_work(self, work_id: str) -> bool:
        if work_id in self.scheduled_work:
            self._append_non_input_event()
            del self.scheduled_work[work_id]
            return True
        return False

    def add_briefing(self, briefing: Briefing) -> Briefing:
        #: A briefing is a derived event: it records what a finished run
        #: produced without advancing the store's revision, so persisting it
        #: cannot make existing derived records appear stale.
        self.briefings[briefing.run_id] = briefing
        return briefing

    def get_latest_briefing(self) -> Briefing | None:
        if not self.briefings:
            return None
        return max(self.briefings.values(), key=lambda item: item.created_at)

    def list_briefings(self) -> list[Briefing]:
        return sorted(self.briefings.values(), key=lambda item: item.created_at)

    def add_score_snapshot(self, snapshot: ScoreSnapshot) -> ScoreSnapshot:
        self.score_snapshots.append(snapshot)
        return snapshot

    def list_score_snapshots(self, outcome_id: str | None = None) -> list[ScoreSnapshot]:
        if outcome_id is None:
            return list(self.score_snapshots)
        return [s for s in self.score_snapshots if s.outcome_id == outcome_id]

    def add_survey_input_set(self, input_set: SurveyInputSet) -> SurveyInputSet:
        outcome = self.outcomes.get(input_set.outcome_id)
        if outcome is None:
            raise ValidationError(
                f"cannot retain inputs for unknown outcome {input_set.outcome_id!r}"
            )
        if outcome.job_id != input_set.job_id:
            raise ValidationError(
                "a retained input set must belong to the outcome's own job; "
                f"outcome job {outcome.job_id!r} != input set job {input_set.job_id!r}"
            )
        self.survey_input_sets[input_set.outcome_id] = input_set
        return input_set

    def get_survey_input_set(self, outcome_id: str) -> SurveyInputSet | None:
        return self.survey_input_sets.get(outcome_id)

    def delete_survey_input_set(self, outcome_id: str) -> bool:
        return self.survey_input_sets.pop(outcome_id, None) is not None

    def add_segment(self, segment: Segment) -> Segment:
        self._append_derived_event()
        self.segments[segment.id] = segment
        return segment

    def get_segment(self, segment_id: str) -> Segment | None:
        return self.segments.get(segment_id)

    def list_segments(self, job_id: str | None = None) -> list[Segment]:
        items = list(self.segments.values())
        if job_id is not None:
            items = [segment for segment in items if segment.job_id == job_id]
        return items

    def update_segment(self, segment_id: str, updates: dict) -> Segment | None:
        segment = self.segments.get(segment_id)
        if segment is None:
            return None
        current = segment.model_dump(exclude_unset=True)
        current.update(updates)
        current["id"] = segment_id
        new_segment = self._validate_update(type(segment), current)
        self._append_derived_event()
        self.segments[segment_id] = new_segment
        return new_segment

    def add_conversation(self, conversation: Conversation) -> Conversation:
        self._append_non_input_event()
        self.conversations[conversation.id] = conversation
        return conversation

    def get_conversation(self, conversation_id: str) -> Conversation | None:
        return self.conversations.get(conversation_id)

    def list_conversations(self, limit: int | None = None, offset: int = 0) -> list[Conversation]:
        items = sorted(self.conversations.values(), key=lambda item: item.updated_at, reverse=True)
        return page(items, limit, offset)

    def update_conversation(self, conversation_id: str, updates: dict) -> Conversation | None:
        conversation = self.conversations.get(conversation_id)
        if conversation is None:
            return None
        current = conversation.model_dump()
        current.update(updates)
        current["id"] = conversation_id
        self.conversations[conversation_id] = self._validate_update(Conversation, current)
        self._append_non_input_event()
        return self.conversations[conversation_id]

    def delete_conversation(self, conversation_id: str) -> bool:
        if conversation_id not in self.conversations:
            return False
        self._append_non_input_event()
        del self.conversations[conversation_id]
        for message_id in [
            message.id
            for message in self.messages.values()
            if message.conversation_id == conversation_id
        ]:
            del self.messages[message_id]
        return True

    def add_message(self, message: Message) -> Message:
        self._append_non_input_event()
        self.messages[message.id] = message
        return message

    def list_messages(
        self, conversation_id: str, limit: int | None = None, before: str | None = None
    ) -> list[Message]:
        if limit is not None and limit < 0:
            raise ValueError("limit must be >= 0")
        items = [
            message
            for message in self.messages.values()
            if message.conversation_id == conversation_id
        ]
        if before is not None:
            ids = [message.id for message in items]
            if before not in ids:
                raise ValueError(f"unknown message: {before}")
            items = items[: ids.index(before)]
        if limit is not None:
            items = items[-limit:] if limit else []
        return items

    def save_brief(self, brief: Brief) -> Brief:
        self._append_non_input_event()
        self.brief[BRIEF_ID] = brief
        return brief

    def get_brief(self) -> Brief | None:
        return self.brief.get(BRIEF_ID)

    def add_observation(self, observation: Observation) -> Observation:
        self._append_non_input_event()
        self.observations[observation.id] = observation
        return observation

    def get_observation(self, observation_id: str) -> Observation | None:
        return self.observations.get(observation_id)

    def list_observations(
        self, status: str | None = None, limit: int | None = None, offset: int = 0
    ) -> list[Observation]:
        items = sorted(self.observations.values(), key=lambda item: item.created_at, reverse=True)
        if status is not None:
            items = [item for item in items if item.status == status]
        return page(items, limit, offset)

    def update_observation(self, observation_id: str, updates: dict) -> Observation | None:
        observation = self.observations.get(observation_id)
        if observation is None:
            return None
        current = observation.model_dump()
        current.update(updates)
        current["id"] = observation_id
        self.observations[observation_id] = self._validate_update(Observation, current)
        self._append_non_input_event()
        return self.observations[observation_id]

    def delete_observation(self, observation_id: str) -> bool:
        if observation_id not in self.observations:
            return False
        self._append_non_input_event()
        del self.observations[observation_id]
        return True

    def add_study(self, study: Study) -> Study:
        self._append_event()
        self.studies[study.id] = study
        return study

    def get_study(self, study_id: str) -> Study | None:
        return self.studies.get(study_id)

    def list_studies(self, job_id: str | None = None) -> list[Study]:
        items = list(self.studies.values())
        if job_id is not None:
            items = [study for study in items if study.job_id == job_id]
        return items

    def update_study(self, study_id: str, updates: dict) -> Study | None:
        study = self.studies.get(study_id)
        if study is None:
            return None
        current = study.model_dump(exclude_unset=True)
        current.update(updates)
        current["id"] = study_id
        new_study = self._validate_update(type(study), current)
        self._append_event()
        self.studies[study_id] = new_study
        return new_study

    def add_study_usage(self, usage: StudyUsage) -> StudyUsage:
        self._append_non_input_event()
        self.study_usage[usage.id] = usage
        return usage

    def list_study_usage(self, study_id: str) -> list[StudyUsage]:
        items = [item for item in self.study_usage.values() if item.study_id == study_id]
        return sorted(items, key=lambda item: (item.created_at, item.id))

    def add_link(self, link: Link) -> Link:
        identity = link_identity(link)
        if any(link_identity(existing) == identity for existing in self.links.values()):
            raise ConflictError(
                f"A {link.relationship_type.value} link already connects "
                f"{link.source_type}:{link.source_id} to "
                f"{link.target_type}:{link.target_id}."
            )
        self._append_event()
        self.links[link.id] = link
        return link

    def get_link(self, link_id: str) -> Link | None:
        return self.links.get(link_id)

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
        items = [
            link
            for link in self.links.values()
            if (source_type is None or link.source_type == source_type)
            and (source_id is None or link.source_id == source_id)
            and (target_type is None or link.target_type == target_type)
            and (target_id is None or link.target_id == target_id)
            and (relationship_type is None or link.relationship_type.value == relationship_type)
        ]
        return page(items, limit, offset)

    def remove_link(self, link_id: str) -> bool:
        if link_id not in self.links:
            return False
        self._append_event()
        del self.links[link_id]
        return True

    def add_theme(self, theme: Theme) -> Theme:
        self.themes[theme.id] = theme
        return theme

    def get_theme(self, theme_id: str) -> Theme | None:
        return self.themes.get(theme_id)

    def list_themes(self, job_id: str | None = None) -> list[Theme]:
        items = list(self.themes.values())
        if job_id is not None:
            items = [theme for theme in items if theme.job_id in (job_id, None)]
        return items

    def update_theme(self, theme_id: str, updates: dict) -> Theme | None:
        theme = self.themes.get(theme_id)
        if theme is None:
            return None
        current = theme.model_dump(exclude_unset=True)
        current.update(updates)
        #: exclude_unset drops a default-factory id, so revalidation would mint a
        #: new uuid and orphan the themes/outcomes that reference this one.
        current["id"] = theme_id
        new_theme = self._validate_update(type(theme), current)
        self.themes[theme_id] = new_theme
        return new_theme

    def delete_theme(self, theme_id: str) -> bool:
        theme = self.themes.pop(theme_id, None)
        if theme is None:
            return False
        for child in self.themes.values():
            if child.parent_id == theme_id:
                self.update_theme(child.id, {"parent_id": theme.parent_id})
        for outcome in self.outcomes.values():
            if theme_id in outcome.theme_ids:
                remaining = [t for t in outcome.theme_ids if t != theme_id]
                self.update_outcome(outcome.id, {"theme_ids": remaining})
        return True

    def change_theme_membership(
        self, outcome_id: str, added: list[str], removed: list[str]
    ) -> Outcome | None:
        outcome = self.outcomes.get(outcome_id)
        if outcome is None:
            return None
        current = [t for t in outcome.theme_ids if t not in removed]
        for theme_id in added:
            if theme_id not in current:
                current.append(theme_id)
        return self.update_outcome(outcome_id, {"theme_ids": current})

    def add_strategy(self, strategy: Strategy) -> Strategy:
        self._append_derived_event()
        self.strategies[strategy.id] = strategy
        return strategy

    def get_strategy(self, strategy_id: str) -> Strategy | None:
        return self.strategies.get(strategy_id)

    def list_strategies(self, segment_id: str | None = None) -> list[Strategy]:
        items = list(self.strategies.values())
        if segment_id is not None:
            items = [strategy for strategy in items if strategy.segment_id == segment_id]
        return items

    def update_strategy(self, strategy_id: str, updates: dict) -> Strategy | None:
        strategy = self.strategies.get(strategy_id)
        if strategy is None:
            return None
        current = strategy.model_dump(exclude_unset=True)
        current.update(updates)
        current["id"] = strategy_id
        new_strategy = self._validate_update(type(strategy), current)
        self._append_derived_event()
        self.strategies[strategy_id] = new_strategy
        return new_strategy

    def add_interview(self, interview: Interview) -> Interview:
        self._append_event()
        self.interviews[interview.id] = interview
        return interview

    def get_interview(self, interview_id: str) -> Interview | None:
        return self.interviews.get(interview_id)

    def list_interviews(
        self,
        job_id: str | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[Interview]:
        if job_id is None:
            items = list(self.interviews.values())
        else:
            items = [i for i in self.interviews.values() if i.job_id == job_id]
        return page(items, limit, offset)

    def update_interview(self, interview_id: str, updates: dict) -> Interview | None:
        interview = self.interviews.get(interview_id)
        if not interview:
            return None
        current = interview.model_dump(exclude_unset=True)
        current.update(updates)
        current["id"] = interview_id
        new_interview = self._validate_update(type(interview), current)
        self._append_event()
        self.interviews[interview_id] = new_interview
        return new_interview

    def delete_interview(self, interview_id: str) -> list[str]:
        """Delete an interview and cascade its quotes; return the removed quote ids.

        Evidence written from a quote **survives** the interview: the verbatim
        content and the interview title stay readable, and only the
        ``raw['quote_id']`` pointer is nulled, because the quote it named is
        gone. A decision made from that evidence must outlive the file.
        """
        if interview_id not in self.interviews:
            return []
        self._append_event()
        del self.interviews[interview_id]
        removed = [k for k, v in self.quotes.items() if v.interview_id == interview_id]
        for quote_id in removed:
            del self.quotes[quote_id]
        for candidate_id in [
            c for c, v in self.outcome_candidates.items() if v.interview_id == interview_id
        ]:
            del self.outcome_candidates[candidate_id]

        for evidence in self.evidence.values():
            if evidence.raw.get("interview_id") == interview_id:
                evidence.raw["quote_id"] = None
        return removed

    def add_quote(self, quote: InterviewQuote) -> InterviewQuote:
        self._append_event()
        self.quotes[quote.id] = quote
        return quote

    def get_quote(self, quote_id: str) -> InterviewQuote | None:
        return self.quotes.get(quote_id)

    def list_quotes(self, interview_id: str) -> list[InterviewQuote]:
        items = [q for q in self.quotes.values() if q.interview_id == interview_id]
        return sorted(items, key=lambda q: q.ordinal)

    def add_candidate(self, candidate: CandidateSolution) -> CandidateSolution:
        self._append_non_input_event()
        self.candidates[candidate.id] = candidate
        return candidate

    def get_candidate(self, candidate_id: str) -> CandidateSolution | None:
        return self.candidates.get(candidate_id)

    def list_candidates(self) -> list[CandidateSolution]:
        return list(self.candidates.values())

    def update_candidate(self, candidate_id: str, updates: dict) -> CandidateSolution | None:
        candidate = self.candidates.get(candidate_id)
        if candidate is None:
            return None
        current = candidate.model_dump()
        current.update(updates)
        current["id"] = candidate_id
        new_candidate = self._validate_update(type(candidate), current)
        self._append_non_input_event()
        self.candidates[candidate_id] = new_candidate
        return new_candidate

    def add_v2mom(self, v2mom: V2MOM) -> V2MOM:
        self.v2mom[V2MOM_ID] = v2mom
        return v2mom

    def get_v2mom(self) -> V2MOM | None:
        return next(iter(self.v2mom.values()), None)

    def add_outcome_candidate(self, candidate: OutcomeCandidate) -> OutcomeCandidate:
        self._append_event()
        self.outcome_candidates[candidate.id] = candidate
        return candidate

    def get_outcome_candidate(self, candidate_id: str) -> OutcomeCandidate | None:
        return self.outcome_candidates.get(candidate_id)

    def list_outcome_candidates(
        self,
        interview_id: str | None = None,
        status: CandidateStatus | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[OutcomeCandidate]:
        items = list(self.outcome_candidates.values())
        if interview_id is not None:
            items = [c for c in items if c.interview_id == interview_id]
        if status is not None:
            items = [c for c in items if c.status == status]
        return page(items, limit, offset)

    def update_outcome_candidate(self, candidate_id: str, updates: dict) -> OutcomeCandidate | None:
        candidate = self.outcome_candidates.get(candidate_id)
        if not candidate:
            return None
        current = candidate.model_dump(exclude_unset=True)
        current.update(updates)
        current["id"] = candidate_id
        new_candidate = self._validate_update(type(candidate), current)
        self._append_event()
        self.outcome_candidates[candidate_id] = new_candidate
        return new_candidate

    def delete_outcome_candidate(self, candidate_id: str) -> bool:
        if self.outcome_candidates.pop(candidate_id, None) is None:
            return False
        self._append_event()
        return True

    def clear(self) -> None:
        #: The event-sourced store empties its log and restarts numbering, so the
        #: counter starts over with it. Every state dict declared in __init__
        #: is emptied here, in declaration order -- a field added there
        #: without a clear here resurrects on reload (parity-pinned).
        self._last_event_id = 0
        self._last_input_event_id = 0
        self.jobs.clear()
        self.steps.clear()
        self.outcomes.clear()
        self.proposals.clear()
        self.customer_outcomes.clear()
        self.alternatives.clear()
        self.alternative_links.clear()
        self.evidence.clear()
        self.decisions.clear()
        self.bets.clear()
        self.score_snapshots.clear()
        self.extracted_candidates.clear()
        self.decision_records.clear()
        self.bet_records.clear()
        self.measurements.clear()
        self.signals.clear()
        self.scheduled_work.clear()
        self.survey_input_sets.clear()
        self.briefings.clear()
        self.segments.clear()
        self.strategies.clear()
        self.candidates.clear()
        self.outcome_candidates.clear()
        self.v2mom.clear()
        self.studies.clear()
        self.study_usage.clear()
        self.conversations.clear()
        self.messages.clear()
        self.observations.clear()
        self.brief.clear()
        self.interviews.clear()
        self.quotes.clear()
        self.links.clear()
        self.themes.clear()

    def reload(self) -> None:
        """Reset in-memory state; there is no external store to re-read."""
        self.clear()

    def commit(self) -> None:
        """No-op: an in-memory store has nothing to flush."""

    def checkpoint(self, mode: str = "TRUNCATE") -> None:
        """No-op: an in-memory store has no write-ahead log."""

    @property
    def integrity(self) -> str:
        """An in-memory store is created fresh, so it is always intact."""
        return "ok"

    def close(self) -> None:
        """No-op: an in-memory store holds no resources."""

    def health(self) -> bool:
        """An in-memory store is always reachable while the process is alive."""
        return True

    @contextmanager
    def transaction(self) -> Iterator[None]:
        """Snapshot the in-memory tables and restore them if the block fails.

        Uses a deep snapshot so in-place mutations to stored records (such as
        ``Signal.read_at`` or ``Evidence.raw``) are also rolled back. The
        decision lock serializes snapshot/restore blocks so a concurrent
        acceptance cannot overwrite committed state with an older snapshot.
        """
        with self._candidate_decision_lock:
            snapshot = {
                name: copy.deepcopy(value) if isinstance(value, (dict, list, set)) else value
                for name, value in vars(self).items()
            }
            try:
                yield
            except BaseException as exc:
                log.warning(
                    "in-memory transaction rolled back (%s)",
                    type(exc).__name__,
                )
                vars(self).clear()
                vars(self).update(snapshot)
                raise
