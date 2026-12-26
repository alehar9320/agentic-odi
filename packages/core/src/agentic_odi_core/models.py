"""Core domain models for Agentic ODI."""

from __future__ import annotations

import math
import uuid
from datetime import date, datetime, timezone
from enum import Enum
from typing import Any, Literal

from pydantic import (
    BaseModel,
    Field,
    ValidationError,
    computed_field,
    field_validator,
    model_validator,
)

from agentic_odi_core.errors import ValidationError as DomainValidationError
from agentic_odi_core.events import DEFAULT_DEVICE, DEFAULT_WORKSPACE


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _require_iso_timestamp(value: str) -> str:
    """Reject a timestamp later reads cannot parse; keep the supplied text."""
    text = value.strip()
    candidate = text[:-1] + "+00:00" if text.endswith("Z") else text
    try:
        datetime.fromisoformat(candidate)
    except ValueError as exc:
        raise ValueError(f"timestamp must be ISO-8601: {value!r}") from exc
    return value


def parse_iso_timestamp(value: str) -> datetime:
    """Parse an ISO-8601 timestamp, treating a missing offset as UTC."""
    text = value.strip()
    candidate = text[:-1] + "+00:00" if text.endswith("Z") else text
    parsed = datetime.fromisoformat(candidate)
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _utcnow_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def utc_now_iso() -> str:
    """Return the current UTC time as an ISO-8601 string.

    One helper so every snapshot timestamp shares a format and timezone.
    """
    return datetime.now(timezone.utc).isoformat()


class Direction(str, Enum):
    MINIMIZE = "minimize"
    MAXIMIZE = "maximize"


class JobStage(str, Enum):
    """Ulwick's Universal Job Map stages, in canonical order."""

    DEFINE = "define"
    LOCATE = "locate"
    PREPARE = "prepare"
    CONFIRM = "confirm"
    EXECUTE = "execute"
    MONITOR = "monitor"
    MODIFY = "modify"
    CONCLUDE = "conclude"


JOB_STAGE_ORDER: list[JobStage] = [
    JobStage.DEFINE,
    JobStage.LOCATE,
    JobStage.PREPARE,
    JobStage.CONFIRM,
    JobStage.EXECUTE,
    JobStage.MONITOR,
    JobStage.MODIFY,
    JobStage.CONCLUDE,
]

JOB_STAGE_INDEX: dict[JobStage, int] = {
    stage: index + 1 for index, stage in enumerate(JOB_STAGE_ORDER)
}

JOB_STAGE_DESCRIPTIONS: dict[JobStage, str] = {
    JobStage.DEFINE: "Determine goals and criteria",
    JobStage.LOCATE: "Gather inputs and resources",
    JobStage.PREPARE: "Set up context and workspace",
    JobStage.CONFIRM: "Verify readiness to execute",
    JobStage.EXECUTE: "Carry out core job work",
    JobStage.MONITOR: "Track performance and errors",
    JobStage.MODIFY: "Adjust inputs or workflows",
    JobStage.CONCLUDE: "Finish and store outputs",
}


def job_stage_catalog() -> list[dict[str, str]]:
    """The eight Universal Job Map stages as display data.

    ``apps/studio/src/domain/jobStages.ts`` is generated from this function
    (``scripts/gen_job_stages.py``); a contract test fails if the two drift.
    """
    return [
        {
            "id": stage.value,
            "name": f"{index}. {stage.value.capitalize()}",
            "desc": JOB_STAGE_DESCRIPTIONS[stage],
        }
        for index, stage in enumerate(JOB_STAGE_ORDER, start=1)
    ]


class BusinessImpactCategory(str, Enum):
    REVENUE_GROWTH = "revenue_growth"
    COST_REDUCTION = "cost_reduction"
    RETENTION = "retention"
    RISK_MITIGATION = "risk_mitigation"
    OPERATIONAL_EFFICIENCY = "operational_efficiency"
    COMPLIANCE = "compliance"
    BRAND_REPUTATION = "brand_reputation"
    OTHER = "other"


def compute_opportunity_score(importance: float, satisfaction: float) -> float:
    """ODI Opportunity Score = importance + max(importance - satisfaction, 0)."""
    return float(importance + max(importance - satisfaction, 0.0))


#: Where a row came from. ``user`` is a row a person entered; ``demo`` is the
#: deliberate sample workspace; ``sample`` is the site sample; ``imported`` is
#: an imported record. One vocabulary serves the demo loader, the site sample
#: and imports, so a sample row is never mistaken for the user's own data.
Origin = Literal["user", "demo", "sample", "imported"]
#: Opportunity scores are compared to one decimal place: a stored score within
#: half of the last digit of the recomputed value is a rounding difference, not
#: drift. Half of that digit (0.05) is the Studio's score-mismatch tolerance;
#: the two sides are pinned by tests/test_score_tolerance_parity.py.
OPPORTUNITY_SCORE_DECIMALS = 1


#: How much an evidence record's inputs count, by whether the person behind it
#: confirmed the quote. A score built on a claimed quote must not outrank one
#: built on verified interviews.
CONFIDENCE_WEIGHTS: dict[str, float] = {"verified": 1.0, "claimed": 0.5}

#: The lower bound both outcome inputs share. Weighting can push a raw value
#: below it, so the weighted inputs are clamped to stay a legal Outcome score.
OUTCOME_INPUT_MIN = 1.0


def confidence_weighted_inputs(
    importance: float, satisfaction: float, confidence: str
) -> tuple[float, float]:
    """Discount evidence-derived inputs by the evidence's confidence weight.

    The ODI formula itself is untouched: callers hand these weighted inputs to
    ``compute_opportunity_score`` exactly as before, so a stored outcome's
    ``opportunity_score`` still equals the formula over its stored inputs.
    Unknown confidences weigh as ``claimed``.
    """
    weight = CONFIDENCE_WEIGHTS.get(confidence, CONFIDENCE_WEIGHTS["claimed"])
    return (
        max(importance * weight, OUTCOME_INPUT_MIN),
        max(satisfaction * weight, OUTCOME_INPUT_MIN),
    )


def explain_opportunity_score(
    importance: float | None, satisfaction: float | None
) -> dict[str, Any]:
    """Explain how an opportunity score is computed.

    Returns the algebra behind the number: the two inputs, the gap between
    them, the score, and the threshold it is measured against. ``None`` for
    either input is reported as an absent input, never as a zero.
    """
    inputs_present = importance is not None and satisfaction is not None
    gap: float | None = None
    score: float | None = None
    if importance is not None and satisfaction is not None:
        gap = round(max(importance - satisfaction, 0.0), 4)
        if importance > satisfaction:
            score = round(2.0 * importance - satisfaction, 4)
        else:
            score = float(importance)
    return {
        "importance": importance,
        "satisfaction": satisfaction,
        "gap": gap,
        "score": score,
        "threshold": 10.0,
        "underserved": bool(score is not None and score > 10.0),
        "min_score": 1.0,
        "max_score": 19.0,
        "inputs_present": inputs_present,
        "method": "importance + max(importance - satisfaction, 0)",
    }


def is_scored(outcome: Outcome) -> bool:
    """Whether an outcome has a score at all: both importance and satisfaction recorded.

    One definition for the whole library — the search's confidence facet, the score band, the
    landscape and a theme's rollup all count *measured* with this, so two numbers that happen to
    agree today cannot stop agreeing tomorrow.
    """
    return outcome.importance is not None and outcome.satisfaction is not None


JOB_NAME_PATTERN = r"^[A-Za-z0-9 _-]+$"
JOB_NAME_MIN_LENGTH = 3
JOB_NAME_MAX_LENGTH = 64
JOB_DESCRIPTION_MAX_LENGTH = 500


class Job(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    name: str = Field(
        ...,
        min_length=JOB_NAME_MIN_LENGTH,
        max_length=JOB_NAME_MAX_LENGTH,
        pattern=JOB_NAME_PATTERN,
        description="The name of the Job-to-be-Done",
    )
    description: str | None = Field(
        None,
        max_length=JOB_DESCRIPTION_MAX_LENGTH,
        description="Detailed description of the Job",
    )
    origin: Origin = Field("user", description="Where this row came from")


def create_job(name: str, description: str | None = None) -> Job:
    """Build a Job through model validation before it reaches a repository."""
    return Job(name=name, description=description)


class Step(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    job_id: str = Field(..., description="The ID of the Job this step belongs to")
    name: str = Field(..., description="The name of the job step")
    order: int = Field(..., description="The chronological order of this step in the job map")
    stage: JobStage | None = Field(
        None, description="The Universal Job Map stage this step belongs to"
    )
    stage_index: int | None = Field(
        None, ge=1, le=8, description="Position (1-8) in the canonical stage order"
    )
    origin: Origin = Field("user", description="Where this row came from")


ScoreMethod = Literal["estimate", "survey", "import"]

#: What a value estimate counts. The unit is not decoration: ``250000`` currency
#: and ``250000`` hours are different claims, and a reader who cannot see the
#: unit cannot tell which was made.
ValueUnit = Literal["currency", "users", "accounts", "hours"]

#: Where a value estimate came from. ``estimate`` is a judgement; ``market`` and
#: ``pilot`` are the two bases that require a named source (W1/ALH-64), because a
#: number attributed to a market or a pilot has to say which one.
ValueBasis = Literal["estimate", "market", "pilot"]

MAX_VALUE_SOURCE = 200
#: The V2MOM lists an outcome may advance. The vision is a statement, values
#: are principles, and obstacles are risks, so none of them is a target.
ObjectiveField = Literal["method", "measure"]


class OutcomeAlignment(BaseModel):
    """A claim that an Outcome advances one V2MOM objective.

    ``field`` is ``method`` or ``measure``; ``key`` is the content key computed
    from ``field`` and ``text`` when the link was made; ``text`` is the
    canonical objective text then. Storing the key *and* the text means a
    reworded objective shows up as drift carrying the text the outcome was
    linked to, and the key is never re-derived under a later normalization rule.
    """

    field: ObjectiveField = Field(..., description="Which V2MOM list the objective lives in")
    key: str = Field(..., description="Frozen content key for the objective text")
    text: str = Field(..., description="The objective text as it read when the link was made")


class ClaimSkip(BaseModel):
    """One question that went unanswered, and why it was skipped.

    A skip without a reason is not a skip, it is a missing answer, so
    ``reason`` is required and must not be blank.
    """

    question: str = Field(..., description="The question that was not answered")
    reason: str = Field(..., description="Why it was skipped; never blank")


class ClaimCheck(BaseModel):
    """The questions behind a score: what was asked, answered, or skipped.

    Two numbers are not provenance. A score that carries a claim check says
    which questions produced it — ``asked`` — and what came back: the
    ``answers`` the person gave and the ``skips`` with a recorded reason.

    ``verified`` is derived, never typed in: a check is verified when at least
    one question was answered by the person. A check of only skips is
    unverified, so an outcome built on an assumption says so instead of
    borrowing the confidence of a number.
    """

    asked: list[str] = Field(default_factory=list, description="The questions put to the person")
    answers: list[str] = Field(
        default_factory=list, description="The answers the person gave, in order"
    )
    skips: list[ClaimSkip] = Field(
        default_factory=list, description="Questions skipped, each with a reason"
    )

    @computed_field
    @property
    def verified(self) -> bool:
        return any(answer.strip() for answer in self.answers)


class Outcome(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    job_id: str = Field(..., description="The ID of the Job this outcome relates to")
    step_id: str | None = Field(None, description="The ID of the specific Step, if applicable")
    statement: str = Field(
        ..., description="The desired outcome statement (e.g., 'Minimize the time it takes to...')"
    )
    importance: float | None = Field(
        default=None, ge=1.0, le=10.0, description="Importance score (1-10)"
    )
    satisfaction: float | None = Field(
        default=None, ge=1.0, le=10.0, description="Current satisfaction score (1-10)"
    )
    opportunity_score: float | None = Field(
        None, description="Opportunity score (Importance + max(Importance - Satisfaction, 0))"
    )
    origin: Origin = Field("user", description="Where this row came from")
    trace: list[OutcomeAlignment] = Field(
        default_factory=list,
        description=(
            "The V2MOM methods and measures this outcome advances. Empty means "
            "the outcome is unlinked, which the traceability report calls an orphan."
        ),
    )
    # Sample size and method (B1/ALH-24). ``None`` is honest: nobody recorded a
    # count. An estimate may not claim a sample, so a count above one requires a
    # non-estimate method — asserted below rather than defaulted to 1.
    importance_n: int | None = Field(None, ge=1, description="People behind the importance score")
    satisfaction_n: int | None = Field(
        None, ge=1, description="People behind the satisfaction score"
    )
    score_method: ScoreMethod = Field(
        "estimate", description="How the scores were obtained: estimate, survey, or import"
    )
    opportunity_low: float | None = Field(
        None, description="Low end of the score band, when a band was computed (B3)"
    )
    opportunity_high: float | None = Field(
        None, description="High end of the score band, when a band was computed (B3)"
    )
    interval_n: int | None = Field(
        None, ge=1, description="Observations the band was computed from (B3)"
    )
    interval_seed: int | None = Field(None, description="Seed that reproduces the band (B3)")
    interval_confidence_level: float | None = Field(
        None, description="Confidence level of the band, e.g. 0.95 (B3)"
    )
    interval_computed_at: str | None = Field(
        None, description="When the band was computed, for staleness (B3.2)"
    )
    # A recorded judgement with its basis (W1/ALH-64). ``None`` means nobody
    # estimated a value — rendered as ``unsized``, never as a zero. The estimate
    # never derives from the opportunity score and is never summed across
    # outcomes: overlapping estimates would double-count and nobody would notice.
    value_estimate: float | None = Field(
        None, ge=0.0, description="A defensible value estimate, never derived from the score"
    )
    value_unit: ValueUnit | None = Field(
        None, description="What the estimate counts: currency, users, accounts, or hours"
    )
    value_basis: ValueBasis = Field(
        "estimate", description="Where the estimate came from: estimate, market, or pilot"
    )
    value_n: int | None = Field(None, ge=1, description="People behind the value estimate")
    value_source: str | None = Field(
        None, max_length=MAX_VALUE_SOURCE, description="Where a market/pilot estimate came from"
    )

    @model_validator(mode="after")
    def _sample_requires_a_method(self) -> Outcome:
        counts = [n for n in (self.importance_n, self.satisfaction_n) if n is not None]
        if any(n > 1 for n in counts) and self.score_method == "estimate":
            raise ValueError(
                "A sample size above one requires a non-estimate score_method "
                "(survey or import); an estimate cannot have asked anyone."
            )
        if (self.opportunity_low is None) != (self.opportunity_high is None):
            raise ValueError("a band needs both opportunity_low and opportunity_high")
        if (
            self.opportunity_low is not None
            and self.opportunity_high is not None
            and self.opportunity_low > self.opportunity_high
        ):
            raise ValueError("opportunity_low cannot exceed opportunity_high")
        # Provenance describes a band. With no band there is nothing to describe,
        # so drop it rather than letting a cleared band keep a stale seed/level.
        if self.opportunity_low is None:
            self.interval_n = None
            self.interval_seed = None
            self.interval_confidence_level = None
            self.interval_computed_at = None
        return self

    @model_validator(mode="after")
    def _sourced_basis_requires_a_source(self) -> Outcome:
        """A market or pilot estimate must name its source.

        An estimate with no basis is the most common way an ODI readout gets
        discredited in a room; a *sourced* basis with no source is worse, because
        the number looks attributable when it is not.
        """
        if self.value_basis in ("market", "pilot"):
            source = (self.value_source or "").strip()
            if not source:
                raise ValueError(
                    f"A value_basis of {self.value_basis!r} requires a value_source "
                    "naming where the estimate came from."
                )
        return self

    claim_check: ClaimCheck | None = Field(
        None, description="The questions that produced the score, and what came back"
    )
    study_id: str | None = Field(
        None,
        description="The Study wave this outcome was measured in, or None for a row that predates studies",
    )
    theme_ids: list[str] = Field(
        default_factory=list,
        description="The themes this outcome is filed under; empty until one is assigned",
    )


class SurveyInputSet(BaseModel):
    """The accepted paired survey inputs a band can be reproduced from (B3.1).

    Persisted in the append-only event log so a stored band is reproducible
    after a reload, not only for the process that imported it. Each entry is the
    paired ``(importance, satisfaction)`` a respondent gave, in the canonical
    order the import accepted them, plus a de-identified ``respondent_ref``.

    No personal identifier is stored: ``respondent_ref`` is a caller-supplied
    opaque token (the import's respondent id or a row label), never a name or an
    email, and it is kept only so a repeated respondent stays one person under
    the retention policy. It is not a public aggregate payload.

    ``input_ref`` is the versioned reference the interval slice records: it is
    derived from the inputs so a band can name the exact set it came from, and it
    changes when the set changes. ``study_id``/``wave`` are the lineage links the
    retention decision must define; both are optional here because the policy is
    not yet approved, so a missing link stays ``None`` rather than a guessed
    study.
    """

    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    outcome_id: str = Field(..., description="The outcome these paired inputs belong to")
    job_id: str = Field(..., description="The owning job, so a cross-job link is detectable")
    input_ref: str = Field(..., description="Versioned reference to this exact input set (B3.1)")
    pairs: list[tuple[float, float]] = Field(
        default_factory=list,
        description="Accepted (importance, satisfaction) pairs in canonical import order",
    )
    respondent_refs: list[str] = Field(
        default_factory=list,
        description="De-identified per-pair respondent tokens, kept only to de-duplicate",
    )
    study_id: str | None = Field(None, description="Study lineage, when the policy defines it")
    wave: str | None = Field(None, description="Study wave lineage, when the policy defines it")
    method: str = Field("survey", description="How the inputs were obtained")

    @model_validator(mode="after")
    def _refs_match_pairs(self) -> SurveyInputSet:
        # A respondent token per pair, or none at all: a partial list would let a
        # caller pair the wrong token with the wrong answers.
        if self.respondent_refs and len(self.respondent_refs) != len(self.pairs):
            raise ValueError("respondent_refs must be empty or one token per pair")
        return self


class ValueMetric(BaseModel):
    name: str
    direction: Direction
    unit_of_measure: str
    importance: float = Field(ge=1.0, le=10.0)
    satisfaction: float = Field(ge=1.0, le=10.0)

    @computed_field
    @property
    def opportunity_score(self) -> float:
        return compute_opportunity_score(self.importance, self.satisfaction)


class CustomerValue(BaseModel):
    direction: Direction
    unit_of_measure: str
    object_of_control: str
    contextual_clarifier: str | None = None
    statement: str
    importance: float = Field(ge=1.0, le=10.0)
    satisfaction: float = Field(ge=1.0, le=10.0)
    value_metrics: list[ValueMetric] = Field(default_factory=list)

    @computed_field
    @property
    def opportunity_score(self) -> float:
        return compute_opportunity_score(self.importance, self.satisfaction)


class BusinessValue(BaseModel):
    category: BusinessImpactCategory
    statement: str
    detail: str | None = None
    estimated_annual_value: float | None = Field(default=None, ge=0.0)
    confidence: float | None = Field(default=None, ge=0.0, le=1.0)


EvidenceItemType = Literal["catalog", "resource", "tool_result", "manual", "note"]


#: ``Evidence.source_kind`` of a fixture record (#78): stored like any other
#: row, but it records nothing anybody said. It never counts as research.
DEMO_EVIDENCE_SOURCE_KIND = "demo"


class Evidence(BaseModel):
    """A captured research record linked (optionally) to ODI artifacts."""

    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    source_name: str = Field(..., description="Connector or person that produced the record")
    source_kind: str = Field(
        ..., description="Connector kind, e.g. mcp, rest, webhook, manual — or demo for a fixture"
    )
    item_type: EvidenceItemType = Field(
        "manual", description="Normalized record kind produced by the connector"
    )
    name: str = Field(..., description="Short human-readable label for the record")
    content: str = Field(..., description="Normalized text content of the record")
    url: str | None = Field(
        None, description="External URL/link to the signal/evidence in the source system"
    )
    raw: dict[str, Any] = Field(default_factory=dict, description="Original record payload")
    job_id: str | None = Field(None, description="Job this evidence supports")
    step_id: str | None = Field(None, description="Job-map Step this evidence supports")
    outcome_id: str | None = Field(None, description="Desired Outcome this evidence supports")
    origin: Origin = Field("user", description="Where this row came from")
    impact: Literal["high", "medium", "low"] = Field(
        "medium",
        description=(
            "How much this evidence moves the outcome score; mirrors JPD's insights impact rating"
        ),
    )
    confidence: Literal["verified", "claimed"] = Field(
        "claimed",
        description=(
            "Whether the record was confirmed by the person (verified) or "
            "asserted without confirmation (claimed)"
        ),
    )


class Interview(BaseModel):
    """A research conversation: who took part, when, and the job it informs.

    ``participant_label`` is a free-text label, never a real name, email, or
    company. The quote rows are the unit of work; there is no raw-transcript
    field, because a filesystem/BLOB store would be a second record of truth.
    """

    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    job_id: str | None = Field(None, description="The Job this interview informs")
    title: str = Field(..., description="Short human-readable title for the interview")
    participant_label: str = Field(
        ..., description="Free-text label such as 'Ana' or 'Participant 3', never a real name"
    )
    participant_role: str | None = Field(None, description="The participant's role, if known")
    conducted_at: str | None = Field(
        None, description="ISO-8601 date/time the interview was conducted"
    )
    source_kind: str = Field("manual", description="Where the transcript came from, e.g. manual")
    notes: str | None = Field(None, description="Researcher notes about the interview")


class InterviewQuote(BaseModel):
    """One verbatim sentence from an interview, in service-assigned order."""

    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    interview_id: str = Field(..., description="The Interview this quote belongs to")
    speaker: str | None = Field(None, description="Who said it, if the transcript names them")
    text: str = Field(..., description="The verbatim quote text")
    ordinal: int = Field(..., ge=0, description="Service-assigned order within the interview")
    start_ms: int | None = Field(None, ge=0, description="Start offset in milliseconds")
    end_ms: int | None = Field(None, ge=0, description="End offset in milliseconds")


class CandidateStatus(str, Enum):
    """Where a candidate is in its life: proposed, accepted, rejected, or parked."""

    PROPOSED = "proposed"
    ACCEPTED = "accepted"
    REJECTED = "rejected"
    MERGED = "merged"
    PARKED = "parked"


class OutcomeCandidate(BaseModel):
    """A desired-outcome statement proposed from one interview quote.

    A candidate is not an :class:`Outcome`; it carries the evidence and the
    decision until a person accepts it. ``status`` is the whole state machine,
    and ``outcome_id`` records what acceptance produced so a retry cannot make
    a second outcome.
    """

    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    interview_id: str = Field(..., description="The Interview the quote belongs to")
    quote_id: str = Field(..., description="The verbatim quote this candidate came from")
    statement: str = Field(..., description="The proposed desired-outcome statement")
    rationale: str = Field(
        "", description="Why the extractor proposed it, or why a validator refused it"
    )
    confidence: float = Field(..., ge=0.0, le=1.0, description="Extractor confidence, 0 to 1")
    status: CandidateStatus = Field(CandidateStatus.PROPOSED, description="Review state")
    merged_into: str | None = Field(
        None, description="The candidate or outcome this was merged into, once merged"
    )
    outcome_id: str | None = Field(
        None, description="The Outcome acceptance produced, once accepted"
    )
    decision_reason: str | None = Field(
        None, description="The reviewer's reason, required when rejected"
    )


class ExtractedCandidate(BaseModel):
    """A candidate the spine extractor proposed from a raw quote.

    Distinct from :class:`OutcomeCandidate`, which belongs to an Interview quote
    in the store: the spine's demo and tests hand over a quote string directly,
    so this record carries the job and step it would attach to instead of a
    required interview link.
    """

    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    quote_id: str = Field(..., description="The source quote this candidate came from")
    statement: str = Field(..., description="The proposed ODI desired-outcome statement")
    rationale: str = Field(
        "", description="Why the extractor proposed it, or the validator's reason when rejected"
    )
    confidence: float | None = Field(
        default=None, ge=0.0, le=1.0, description="Extractor confidence, displayed not thresholded"
    )
    status: CandidateStatus = Field(
        CandidateStatus.PROPOSED, description="Where this candidate sits in review"
    )
    quote_text: str | None = Field(
        None,
        description=(
            "The verbatim quote this candidate came from; acceptance writes it as evidence"
        ),
    )
    interview_id: str | None = Field(None, description="The interview record, if known")
    job_id: str | None = Field(
        None, description="The Job this candidate would become an outcome of"
    )
    step_id: str | None = Field(None, description="The Step this candidate would attach to")
    outcome_id: str | None = Field(
        None, description="The Outcome an acceptance created, or a merge folded into"
    )
    merged_into: str | None = Field(
        None, description="The existing Outcome a merge folded this candidate into"
    )
    rejection_reason: str | None = Field(
        None, description="Why a person rejected this candidate; required to reject"
    )


class CustomerOutcome(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    job_id: str = Field(..., description="The ID of the Job this outcome relates to")
    step_id: str | None = Field(
        default=None, description="The ID of the specific Step, if applicable"
    )
    quote_id: str | None = Field(
        default=None, description="The Evidence record this outcome was promoted from"
    )
    customer_value: CustomerValue
    business_value: BusinessValue

    @computed_field
    @property
    def opportunity_score(self) -> float:
        return self.customer_value.opportunity_score


class DecisionConfidence(str, Enum):
    LOW = "low"
    MEDIUM = "medium"
    HIGH = "high"


MessageRole = Literal["user", "assistant", "tool", "system"]
ObservationCategory = Literal[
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
]
ObservationStatus = Literal["proposed", "confirmed", "dismissed"]

BRIEF_ID = "brief"


class Conversation(BaseModel):
    """One durable thread between a person and an agent.

    The thread is the product's primary artifact, so it lives in the same
    event-sourced store as jobs and outcomes rather than in one browser.
    """

    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    title: str | None = Field(None, description="Derived from the first user turn")
    created_at: datetime = Field(default_factory=_utcnow)
    updated_at: datetime = Field(default_factory=_utcnow)
    workspace_id: str = Field(DEFAULT_WORKSPACE, description="Workspace that owns this thread")
    device_id: str = Field(DEFAULT_DEVICE, description="Device that started this thread")
    archived: bool = Field(False, description="Archived threads stay readable but leave the rail")
    head_id: str | None = Field(None, description="Message id of the branch currently on screen")


class Message(BaseModel):
    """One turn of a conversation.

    ``parts`` is the ordered list the client renders — prose, UI specs, tool
    events — stored raw so a reloaded thread shows the cards it showed live.
    """

    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    conversation_id: str = Field(..., description="Owning conversation")
    parent_id: str | None = Field(
        None, description="Message this turn answers; siblings share a parent to branch"
    )
    role: MessageRole
    content: str = Field("", description="Plain-text content of the turn")
    parts: list[dict[str, Any]] = Field(
        default_factory=list, description="Ordered render parts: prose, ui specs, tool events"
    )
    claims: list[dict[str, Any]] = Field(
        default_factory=list,
        description="Evidence claims for this turn, each citing the outcome evidence behind it",
    )
    tool_calls: list[dict[str, Any]] = Field(
        default_factory=list, description="Tool calls issued during this turn"
    )
    created_at: datetime = Field(default_factory=_utcnow)
    model: str | None = Field(None, description="Model that produced an assistant turn")
    tokens_in: int | None = Field(None, description="Input tokens for this turn")
    tokens_out: int | None = Field(None, description="Output tokens for this turn")
    workspace_id: str = Field(DEFAULT_WORKSPACE, description="Workspace that owns this turn")


class Observation(BaseModel):
    """A short, attributable fact the agent believes about the person.

    Proposed observations carry no weight: only a person can move one to
    ``confirmed``, and a ``dismissed`` one is never injected into a prompt again.
    """

    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    conversation_id: str | None = Field(None, description="Thread that produced this fact")
    text: str = Field(..., max_length=300, description="The fact, in the person's words")
    category: ObservationCategory = "other"
    status: ObservationStatus = "proposed"
    data: dict[str, Any] = Field(
        default_factory=dict, description="Structured detail behind the text"
    )
    confidence: float = Field(0.5, description="How sure the agent claims to be, 0 to 1")
    source_message_id: str | None = Field(None, description="Turn the fact came from")
    created_at: datetime = Field(default_factory=_utcnow)
    updated_at: datetime = Field(default_factory=_utcnow)
    workspace_id: str = Field(DEFAULT_WORKSPACE, description="Workspace that owns this fact")


#: B-provisional convention (M2-07). The *allowed values* of ``source_kind`` and
#: their meaning are not yet approved, so the product runs on this named set:
#: ``manual`` (a person typed it), ``interview`` (recorded from a research
#: conversation), ``import`` (landed from a file), ``customer`` (the customer
#: supplied it directly). The field is a plain string so an unapproved value is
#: never silently dropped; the set is named here in one place and swappable.
ALTERNATIVE_SOURCE_KINDS = ("manual", "interview", "import", "customer")

#: M2-07 provisional convention. The alternative *kinds* a customer can be using
#: today. ``nothing`` is a real, informative row: it is the evidence for a
#: new-market bet, not an absent one.
AlternativeKind = Literal["product", "service", "workaround", "manual", "nothing"]


class Rejection(BaseModel):
    """An option a decision considered and rejected, with its reason.

    The reason is required and non-empty: a rejection without a reason cannot be
    steelmanned later, and keeping the rejected options is the point.
    """

    outcome_id: str = Field(..., description="The rejected Outcome's ID")
    reason: str = Field(..., min_length=1, description="Why this option was not chosen")


class Decision(BaseModel):
    """A recorded choice: what was chosen, what was rejected, and why.

    A newer decision supersedes an older one rather than overwriting it, so the
    argument that was lost stays readable. ``superseded_at``/``superseded_by``
    are set on the predecessor when a successor is recorded.
    """

    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    job_id: str = Field(..., description="The Job this decision belongs to")
    chosen_outcome_ids: list[str] = Field(
        ..., min_length=1, description="Outcome IDs the decision chose"
    )
    rejected: list[Rejection] = Field(default_factory=list)
    rationale: str = Field(..., min_length=1, description="Why this choice was made")
    decided_by: str = Field(
        ..., min_length=1, description="Who recorded the decision (attribution, not authentication)"
    )
    decided_at: str = Field(..., description="ISO-8601 timestamp, supplied at write time")
    confidence: DecisionConfidence = Field(DecisionConfidence.MEDIUM)
    superseded_at: str | None = Field(None, description="When a later decision replaced this one")
    superseded_by: str | None = Field(
        None, description="The ID of the decision that replaced this one"
    )

    @field_validator("decided_at", "superseded_at")
    @classmethod
    def _check_decided_at(cls, value: str | None) -> str | None:
        if value is None:
            return value
        return _require_iso_timestamp(value)


MAX_SNAPSHOT_NOTE = 500
#: Main renamed this constant; both names must resolve while both callers live.
SCORE_SNAPSHOT_NOTE_MAX = MAX_SNAPSHOT_NOTE


class ScoreSnapshot(BaseModel):
    """An append-only record of an outcome's accepted score state (B6/ALH-29).

    Written by one helper on every score-mutating path, so "did it move?" is a
    subtraction rather than a memory test. The snapshot stores the score *and*
    its sample/method companions: a history of bare numbers cannot answer
    whether the evidence changed or the estimate did.
    """

    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    outcome_id: str = Field(..., description="The Outcome this snapshot records")
    at: str = Field(
        default_factory=_utcnow_iso, description="ISO-8601 timestamp, supplied at write time"
    )
    importance: float | None = Field(None, description="Importance score at this moment")
    satisfaction: float | None = Field(None, description="Satisfaction score at this moment")
    opportunity_score: float | None = Field(None, description="Derived opportunity score")
    importance_n: int | None = Field(None, description="Sample size behind importance")
    satisfaction_n: int | None = Field(None, description="Sample size behind satisfaction")
    score_method: ScoreMethod = Field("estimate", description="How the scores were obtained")
    note: str | None = Field(
        None,
        max_length=MAX_SNAPSHOT_NOTE,
        description="Optional reason for the change, at most 500 characters",
    )

    @field_validator("at")
    @classmethod
    def _check_at(cls, value: str) -> str:
        return _require_iso_timestamp(value)

    @field_validator("importance_n", "satisfaction_n")
    @classmethod
    def _positive_counts(cls, value: int | None) -> int | None:
        if value is not None and value <= 0:
            raise ValueError("sample counts must be positive when recorded")
        return value

    @model_validator(mode="before")
    @classmethod
    def _accept_method_alias(cls, data):
        if isinstance(data, dict) and "method" in data and "score_method" not in data:
            data = {**data, "score_method": data.pop("method")}
        return data

    @property
    def method(self) -> ScoreMethod:
        return self.score_method

    @method.setter
    def method(self, value: ScoreMethod) -> None:
        self.score_method = value


class BetStatus(str, Enum):
    """A bet's lifecycle. ``measured`` and ``abandoned`` are terminal."""

    PLANNED = "planned"
    RUNNING = "running"
    MEASURED = "measured"
    ABANDONED = "abandoned"


#: Legal transitions. ``planned`` starts a bet; ``running`` is it underway;
#: ``measured`` is it answered; ``abandoned`` is it dropped. A terminal state
#: has no successors, so an illegal transition can name the legal ones.
BET_TRANSITIONS: dict[BetStatus, tuple[BetStatus, ...]] = {
    BetStatus.PLANNED: (BetStatus.RUNNING, BetStatus.ABANDONED),
    BetStatus.RUNNING: (BetStatus.MEASURED,),
    BetStatus.MEASURED: (),
    BetStatus.ABANDONED: (),
}

#: Terminal states, derived so they cannot drift from ``BET_TRANSITIONS``.
TERMINAL_BET_STATUSES: frozenset[BetStatus] = frozenset(
    status for status, successors in BET_TRANSITIONS.items() if not successors
)


#: The metrics a disproof condition may observe. These are the proven numbers
#: a bet's own outcome already carries, so a condition never invents a scale.
DISPROOF_METRICS: tuple[str, ...] = (
    "opportunity",
    "importance",
    "satisfaction",
)


class DisproofOperator(str, Enum):
    """How an observed value is compared against a condition's threshold."""

    BELOW = "below"
    ABOVE = "above"
    AT_OR_BELOW = "at_or_below"
    AT_OR_ABOVE = "at_or_above"


class DisproofCondition(BaseModel):
    """A falsification condition committed before a bet runs.

    A condition names the metric, the comparison and the value that would
    prove the bet wrong, plus the day by which it must be judged. Storing it as
    typed fields (not prose) is what lets ``evaluate_disproof`` return a verdict
    instead of an opinion.
    """

    metric: str = Field(..., description="opportunity, importance or satisfaction")
    operator: DisproofOperator = Field(..., description="How the metric is compared")
    threshold: float = Field(..., description="The value the metric is compared against")
    by_date: date = Field(..., description="The day by which this must be judged")
    rationale: str = Field(..., min_length=1, description="Why this would disprove the bet")

    @model_validator(mode="after")
    def _validate(self) -> DisproofCondition:
        if self.metric not in DISPROOF_METRICS:
            allowed = ", ".join(DISPROOF_METRICS)
            raise ValueError(
                f"unsupported disproof metric '{self.metric}'; choose one of {allowed}"
            )
        if not math.isfinite(self.threshold):
            raise ValueError("disproof threshold must be a finite number")
        if not self.rationale.strip():
            raise ValueError("disproof condition needs a rationale")
        return self


class Bet(BaseModel):
    """A recorded expectation: a hypothesis with a baseline that cannot drift.

    ``baseline`` is captured at creation and stored, never recomputed, because
    the whole point of a bet is that its starting point does not move with the
    score. ``measure_by`` is a date, not a datetime: a bet is looked at on a day.

    ``disproof`` holds the conditions committed before the bet runs. A bet may
    be created ``planned`` with none, but it cannot move to ``running`` without
    at least one — a bet that can run without a falsifier is a wish.
    """

    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    decision_id: str = Field(..., description="The Decision this bet follows from")
    outcome_id: str = Field(..., description="The Outcome this bet targets")
    hypothesis: str = Field(..., min_length=1, description="What we expect to happen")
    baseline: float = Field(..., description="The score captured at creation, never recomputed")
    target: float = Field(..., description="The score we expect to reach")
    measure_by: str = Field(..., description="ISO-8601 date we will look at the number")
    status: BetStatus = Field(BetStatus.PLANNED)
    measured_at: str | None = Field(None, description="ISO-8601 timestamp when measured")
    disproof: list[DisproofCondition] = Field(
        default_factory=list,
        description="Conditions committed before the bet runs; required to start it",
    )

    def next_statuses(self) -> tuple[BetStatus, ...]:
        """The legal successors of the current status, or ``()`` when terminal."""
        return BET_TRANSITIONS[self.status]

    def is_terminal(self) -> bool:
        return self.status in TERMINAL_BET_STATUSES


class Alternative(BaseModel):
    """What a customer uses today for one Job (M2-07).

    A competitor, a spreadsheet, a workaround, or nothing. Recorded so
    "underserved" has something to be underserved relative to. An alternative is
    never inferred from a score or created by an import: it is customer-provided.
    """

    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    job_id: str = Field(..., description="The ID of the Job this alternative serves")
    name: str = Field(..., min_length=1, description="Short human-readable label")
    kind: AlternativeKind = Field(..., description="What kind of alternative this is")
    notes: str | None = Field(None, description="Customer-provided source notes, kept as text")
    source_kind: str = Field(
        "manual",
        description="Where the record came from; see ALTERNATIVE_SOURCE_KINDS (provisional)",
    )


#: M2-07.2 provisional convention. The one sentence every surface renders for
#: the solution state of an outcome. ``no_linked_nothing`` and ``no_link_at_all``
#: must never be worded the same way: "we asked and the customer uses nothing" is
#: evidence for a new-market bet, "we have not asked" is an unknown. The exact
#: wording is the M2-07.2 gate, so it is named here rather than inlined per
#: surface (the brief, the CLI and the Studio row all read this map).
EXISTING_SOLUTION_LABELS: dict[str, str] = {
    "yes": "Existing solution: yes — a solution is recorded.",
    "no_linked_nothing": "Existing solution: no — the customer uses nothing today.",
    "no_link_at_all": "Existing solution: not yet inventoried — we have not asked.",
}


class AlternativeLink(BaseModel):
    """A customer's adequacy rating for one alternative against one outcome (M2-07).

    Adequacy belongs to the link, not the alternative: the same competitor is
    adequate for one need and useless for another. The rating is the customer's
    own, never derived from the opportunity score.
    """

    outcome_id: str = Field(..., description="The outcome this link rates")
    alternative_id: str = Field(..., description="The alternative this link rates")
    adequacy: float = Field(
        ..., ge=1.0, le=10.0, description="How adequate the alternative is for the outcome (1-10)"
    )
    usage_n: int | None = Field(
        None, ge=1, description="People behind the rating, when known; unknown stays None"
    )
    note: str | None = Field(None, description="Customer-provided note, kept as text")


class DecisionRecord(BaseModel):
    """A recorded decision about a subject (typically an accepted outcome).

    Persisted so the loop can be replayed: a decision names what was chosen and
    why, and is the parent of the :class:`BetRecord` that tests it.
    """

    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    subject_id: str = Field(..., description="The Outcome this decision is about")
    choice: str = Field(..., description="What was chosen")
    rationale: str = Field(..., description="Why it was chosen")
    decided_at: str = Field(..., description="ISO-8601 timestamp of the decision")


class BetRecord(BaseModel):
    """A bet: a decision's claim, plus the metric that would move if it is right.

    ``baseline`` is ``None`` when the metric has not been measured yet — an
    unknown baseline, not a measured zero.
    """

    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    decision_id: str = Field(..., description="The Decision this bet tests")
    statement: str = Field(..., description="The claim being bet on")
    metric: str = Field(..., description="The metric that would move")
    baseline: float | None = Field(
        default=None, description="The metric's value before the bet, if known"
    )


class MeasurementRecord(BaseModel):
    """What a bet measured, against its baseline.

    ``value`` may be ``None``: a measurement that has not been taken is
    representable without inventing a number.
    """

    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    bet_id: str = Field(..., description="The Bet this measurement belongs to")
    metric: str = Field(..., description="The metric that was measured")
    value: float | None = Field(default=None, description="The measured value, if taken")
    observed_at: str = Field(..., description="ISO-8601 timestamp of the observation")


class StudyStatus(str, Enum):
    """Where a study is in its own life: opened, collecting, or closed."""

    PLANNED = "planned"
    FIELDING = "fielding"
    CLOSED = "closed"


class Study(BaseModel):
    """One named pass over a Job, and the wave number of that pass.

    A study is a container, not a measurement: it names a slice of research so a
    later wave can be compared with an earlier one. ``wave`` is unique per
    ``(job_id, name)`` within the store — that guarantee needs to see the other
    rows, so it lives in the service, while the model owns the invariants it can
    check alone: a wave is a positive pass number, and ``closed_at`` appears if
    and only if the study is closed.
    """

    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    job_id: str = Field(..., description="The Job this study takes one pass over")
    name: str = Field(..., description="Human label for the study, e.g. 'reconciliation sweep'")
    wave: int = Field(..., ge=1, description="1-based pass number within (job_id, name)")
    status: StudyStatus = Field(StudyStatus.PLANNED, description="Where the study is in its life")
    opened_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    closed_at: datetime | None = Field(None, description="Set once, when the study closes")
    method_notes: str | None = Field(
        None, description="How this pass was run, so a later wave is comparable"
    )

    @model_validator(mode="after")
    def _closure_matches_status(self) -> Study:
        if self.status is StudyStatus.CLOSED and self.closed_at is None:
            raise ValueError("A closed study must carry a closed_at")
        if self.status is not StudyStatus.CLOSED and self.closed_at is not None:
            raise ValueError("Only a closed study may carry a closed_at")
        return self


class StudyUsage(BaseModel):
    """One completed model run recorded against a study wave.

    Every field the provider did not report stays ``None`` and renders as
    "Not recorded": nothing is inferred and no cost is computed. Usage is
    append-only, and a turn carries one record per ``turn_id`` so a retry of
    the same stream cannot double-count it.
    """

    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    study_id: str = Field(..., description="The wave this run measured")
    model: str = Field(..., description="The model identifier the provider reported")
    provider: str = Field(
        default="unknown",
        description="The endpoint family the run used; never guessed from a key",
    )
    input_tokens: int | None = Field(
        None, ge=0, description="Prompt tokens the provider reported, if any"
    )
    output_tokens: int | None = Field(
        None, ge=0, description="Completion tokens the provider reported, if any"
    )
    duration_ms: int | None = Field(
        None, ge=0, description="Measured wall-clock time for the run, in milliseconds"
    )
    turn_id: str | None = Field(
        None,
        description="The assistant turn this run belongs to; one record per turn",
    )
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(timezone.utc),
        description="When the record was written",
    )


class SegmentVerdict(str, Enum):
    """Stage 5's verdict on a group of people, computed from their outcomes."""

    UNDERSERVED = "underserved"
    OVERSERVED = "overserved"
    APPROPRIATELY_SERVED = "appropriately_served"


class SegmentBasis(str, Enum):
    """What a segment rests on (#475): a shared job step, or linked evidence.

    ``job_step_inference`` means outcomes were grouped by the step they
    attach to — a hypothesis to investigate, not an observed market.
    ``research_evidence`` means every outcome in the group is supported
    by a stored Evidence row and the people were supplied, not derived.
    """

    JOB_STEP_INFERENCE = "job_step_inference"
    RESEARCH_EVIDENCE = "research_evidence"


class StrategyKind(str, Enum):
    """Stage 6's three strategic paths."""

    DIFFERENTIATED = "differentiated"
    DISRUPTIVE = "disruptive"
    NEW_MARKET = "new_market"


class Segment(BaseModel):
    """A group of people plus the functional job they are trying to do.

    The unit of analysis is the outcome: ``outcome_ids`` is the evidence, and
    ``verdict`` is derived from it, never typed in. ``verdict`` is ``None`` when
    an outcome in the group has no score, because a segment cannot be classified
    from partial evidence. No demographic attribute appears here by design.
    """

    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    job_id: str | None = Field(None, description="The Job this segment is scoped to")
    name: str = Field(..., description='Human label, e.g. "Platform engineers, secrets rotation"')
    people: str = Field(..., description="The group, in the person's words when they are recorded")
    people_inferred: bool = Field(
        False,
        description="True when `people` was derived from the outcomes, not supplied",
    )
    job_statement: str = Field(..., description="The functional job in their words")
    outcome_ids: list[str] = Field(
        default_factory=list, description="The evidence for this segment"
    )
    verdict: SegmentVerdict | None = Field(
        None, description="Derived from the outcomes; None means not enough signal"
    )
    basis: SegmentBasis = Field(
        SegmentBasis.JOB_STEP_INFERENCE,
        description=(
            "What the group rests on (#475): evidence-linked outcomes, or a "
            "job-step pattern that is a hypothesis until researched"
        ),
    )
    rationale: str = Field(..., description="Why this verdict, naming the outcomes behind it")
    confidence: float = Field(..., ge=0.0, le=1.0, description="How much evidence supports this")
    computed_at_event_id: int | None = Field(
        None,
        description=(
            "The store revision this segment was derived from. None when it was "
            "derived before the field existed, which reads as unknown, not fresh."
        ),
    )
    stale: bool | None = Field(
        None,
        description=(
            "Computed at read time, never stored: whether the store has moved on "
            "since computed_at_event_id. None when no read has labelled it yet."
        ),
    )
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class Strategy(BaseModel):
    """One recommended innovation path, with the paths it beat recorded.

    A strategy without its rejections is a conclusion, not a recommendation, so
    ``rejected`` carries one entry for every kind that was not chosen.
    """

    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    kind: StrategyKind
    segment_id: str | None = Field(None, description="The segment this bet is aimed at")
    basis: SegmentBasis = Field(
        SegmentBasis.JOB_STEP_INFERENCE,
        description=("The chosen segment's basis (#475); inference for an orphan-driven bet"),
    )
    thesis: str = Field(..., description="One paragraph: why this path, from the evidence")
    bets: list[str] = Field(default_factory=list, description="The proposed moves")
    rejected: list[dict[str, Any]] = Field(
        default_factory=list, description='[{"kind": "disruptive", "why": "..."}]'
    )
    computed_at_event_id: int | None = Field(
        None,
        description=(
            "The store revision this strategy was derived from. None when it was "
            "derived before the field existed, which reads as unknown, not fresh."
        ),
    )
    stale: bool | None = Field(
        None,
        description=(
            "Computed at read time, never stored: whether the store has moved on "
            "since computed_at_event_id. None when no read has labelled it yet."
        ),
    )
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class CandidateSolution(BaseModel):
    """A proposed solution linked to the underserved outcomes it would serve.

    A candidate is the bridge from research to a bet: it names a hypothesis and
    the outcomes that justify it. The model records the claim; the rule that a
    candidate must serve at least one underserved outcome lives at the tool
    layer, where the opportunity scores are available.
    """

    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    title: str = Field(..., description="Short human label for the proposed solution")
    hypothesis: str = Field(..., description="Why this solution would serve the linked outcomes")
    outcome_ids: list[str] = Field(
        default_factory=list, description="The underserved outcomes this candidate serves"
    )
    status: CandidateStatus = Field(
        CandidateStatus.PROPOSED, description="Where the candidate is in its life"
    )
    strategy_path: StrategyKind | None = Field(
        None, description="The Stage 6 path this candidate bets on, when chosen"
    )
    evidence_ids: list[str] = Field(
        default_factory=list, description="Evidence that supports the hypothesis"
    )
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


THEME_DEPTH = 2
"""How many levels a theme tree may hold: a parent and the themes filed under it.

One number for both directions through the tree. The service refuses a third level with it, and
the rollup stops its walk at it, so the write that forbids deep nesting and the read that counts
a branch cannot drift apart."""


class Theme(BaseModel):
    """A named branch of the outcome library — one level of a shallow tree.

    A theme groups outcomes by what they are about, so a library of 150 stays
    navigable. The tree is two levels at most: a theme either stands alone or
    hangs under one parent, and a child of a child is refused. The parent
    itself lives in the store, so "same scope, one level deep" is the service's
    check; the model owns the one cycle it can see from inside a single row — a
    theme cannot be its own parent.
    """

    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    job_id: str | None = Field(
        None,
        description=(
            "The Job this theme organizes, or None for a workspace-wide theme that outcomes "
            "of any job may join"
        ),
    )
    parent_id: str | None = Field(None, description="The theme one level above this one, if any")
    name: str = Field(..., min_length=1, description="Short human label for the theme")
    description: str | None = Field(
        None, description="What belongs under this theme, in the researcher's words"
    )
    ordinal: int = Field(0, ge=0, description="Display order among its siblings")

    @model_validator(mode="after")
    def _is_not_its_own_parent(self) -> Theme:
        if self.parent_id is not None and self.parent_id == self.id:
            raise ValueError("A theme cannot be its own parent")
        return self


class SignalKind(str, Enum):
    """The facts a signal may report. Every kind here has a real producer."""

    OUTCOME_SCORED = "outcome_scored"
    OPPORTUNITY_CROSSED = "opportunity_crossed"
    EVIDENCE_INGESTED = "evidence_ingested"
    EVIDENCE_PROMOTED = "evidence_promoted"
    JOB_ADDED = "job_added"
    JOB_MAP_COMPLETED = "job_map_completed"
    SEGMENT_IDENTIFIED = "segment_identified"
    STRATEGY_PROPOSED = "strategy_proposed"


SignalSeverity = Literal["info", "notice", "urgent"]


class Signal(BaseModel):
    """One fact that happened in the store, surfaced in the Catch Up feed."""

    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    kind: SignalKind
    title: str = Field(..., max_length=120, description="One line, at most 120 characters")
    detail: str | None = None
    subject_kind: (
        Literal[
            "job", "step", "outcome", "evidence", "connector", "agent_work", "segment", "strategy"
        ]
        | None
    ) = None
    subject_id: str | None = None
    severity: SignalSeverity = "info"
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    read_at: datetime | None = None
    dismissed_at: datetime | None = None
    #: True when the attention budget withheld this signal from the feed.
    suppressed: bool = False
    fingerprint: str = Field(
        ...,
        description="sha256 of kind|subject_kind|subject_id|discriminator, plus source event id",
    )


class V2MOM(BaseModel):
    """The domain's V2MOM artifact: Vision, Values, Methods, Obstacles, Measures.

    Only ``vision`` has an input path today, in the Studio's context
    conversation. Nothing extracts the other four from a conversation and no
    surface captures them, so a V2MOM in practice is its vision and four empty
    lists.
    """

    vision: str = Field("", description="What you want to achieve or create")
    values: list[str] = Field(
        default_factory=list, description="Principles and beliefs that guide decisions"
    )
    methods: list[str] = Field(
        default_factory=list, description="Actions and strategies to achieve the vision"
    )
    obstacles: list[str] = Field(
        default_factory=list, description="Challenges and risks that stand in the way"
    )
    measures: list[str] = Field(
        default_factory=list, description="Metrics and key results that measure success"
    )


class Brief(BaseModel):
    """The standing context block: what the person is building and for whom.

    One per workspace, with a stable id, so the CLI, the MCP server, and the
    Studio all read the same brief instead of each keeping its own copy.
    """

    id: str = Field(BRIEF_ID, description="Stable id — one brief per workspace")
    product_name: str = ""
    product_url: str = ""
    target_user: str = ""
    job_statement: str = ""
    core_problem: str = ""
    v2mom: V2MOM | None = Field(None, description="The vision this brief is aiming at")
    updated_at: datetime = Field(default_factory=_utcnow)
    workspace_id: str = Field(DEFAULT_WORKSPACE, description="Workspace that owns this brief")


class ScheduledWorkStatus(str, Enum):
    PENDING = "pending"
    SCHEDULED = "scheduled"
    RUNNING = "running"
    COMPLETED = "completed"
    FAILED = "failed"
    CANCELLED = "cancelled"


class ScheduledWorkTriggerType(str, Enum):
    ONESHOT = "oneshot"
    CRON = "cron"
    INTERVAL = "interval"


class ScheduledWork(BaseModel):
    """A scheduled task or agent run in the cloud."""

    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    name: str = Field(..., description="Name or title of the scheduled work task")
    agent_id: str = Field(
        "default-agent", description="ID/alias of the agent assigned to run the work"
    )
    trigger_type: ScheduledWorkTriggerType = Field(
        ScheduledWorkTriggerType.ONESHOT, description="Trigger mechanism (oneshot, cron, interval)"
    )
    schedule_expression: str = Field(
        ...,
        description="ISO timestamp, relative delay, or cron expression (e.g. '0 * * * *' or '+1h')",
    )
    payload: dict[str, Any] = Field(
        default_factory=dict, description="Parameters or prompt for the cloud task"
    )
    status: ScheduledWorkStatus = Field(
        ScheduledWorkStatus.SCHEDULED, description="Current status of the task"
    )
    job_id: str | None = Field(None, description="Associated ODI Job ID, if any")
    created_at: str = Field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    last_run_at: str | None = Field(None, description="ISO timestamp of last execution")
    next_run_at: str | None = Field(None, description="ISO timestamp of next scheduled execution")
    result_summary: str | None = Field(None, description="Execution outcome or error summary")
    last_status: Literal["ok", "failed", "skipped"] | None = Field(
        None, description="Outcome of the most recent run: ok, failed, or skipped"
    )
    attempts: int = Field(0, description="Consecutive failed attempts since the last success")
    last_error: str | None = Field(
        None, description="Type and message of the most recent run failure"
    )


class EntityType(str, Enum):
    """The kinds of ODI entity a link can point at.

    Closed on purpose: an open string lets one writer say ``serves`` and
    another ``implements`` for the same meaning, and the graph stops being
    queryable. There is no ``candidate`` member — no such model exists.
    """

    JOB = "job"
    STEP = "step"
    OUTCOME = "outcome"
    EVIDENCE = "evidence"
    SEGMENT = "segment"
    STRATEGY = "strategy"


class RelationshipType(str, Enum):
    """The closed vocabulary of typed edges between two ODI entities.

    Five values, no more. An external target (a Jira ticket, a Linear issue)
    is ``relates_to`` plus ``external_system`` and ``external_id``, not a
    relationship value of its own.
    """

    EVIDENCE_FOR = "evidence_for"
    OUTCOME_OF = "outcome_of"
    BLOCKED_BY = "blocked_by"
    DUPLICATES = "duplicates"
    RELATES_TO = "relates_to"


class ExternalSystem(str, Enum):
    """A system outside Agentic ODI that a link can point at."""

    JIRA = "jira"
    LINEAR = "linear"
    JPD = "jpd"
    GITHUB = "github"
    NOTION = "notion"


_ANY_ENTITY: frozenset[EntityType] = frozenset(EntityType)

# The single source of truth for which (source, target) entity pairs each
# relationship permits. ``LINK_SAME_TYPE_RELATIONSHIPS`` refines the entries
# whose target must be the source's own type rather than any entity.
LINK_PAIR_RULES: dict[RelationshipType, tuple[frozenset[EntityType], frozenset[EntityType]]] = {
    RelationshipType.EVIDENCE_FOR: (
        frozenset({EntityType.EVIDENCE}),
        frozenset({EntityType.OUTCOME, EntityType.STEP, EntityType.JOB}),
    ),
    RelationshipType.OUTCOME_OF: (
        frozenset({EntityType.OUTCOME}),
        frozenset({EntityType.STEP, EntityType.JOB}),
    ),
    RelationshipType.BLOCKED_BY: (_ANY_ENTITY, _ANY_ENTITY),
    RelationshipType.DUPLICATES: (_ANY_ENTITY, _ANY_ENTITY),
    RelationshipType.RELATES_TO: (_ANY_ENTITY, _ANY_ENTITY),
}

LINK_SAME_TYPE_RELATIONSHIPS: frozenset[RelationshipType] = frozenset({RelationshipType.DUPLICATES})


def _unwrap_domain_validation_error(exc: ValidationError) -> DomainValidationError | None:
    """Recover the domain error Pydantic wrapped, or ``None`` if it did not.

    Pydantic folds any ``ValueError`` raised in a validator into its own
    ``ValidationError``. The domain error is a ``ValueError`` subclass, so its
    identity is carried in ``ctx['error']`` and has to be pulled back out.
    """
    for error in exc.errors():
        inner = error.get("ctx", {}).get("error")
        if isinstance(inner, DomainValidationError):
            return inner
    return None


#: The full set of relationship kinds, as plain strings, for consumers that do
#: not want to import the enum (e.g. JSON-deserializing a row back into a link).
LINK_RELATIONSHIP_TYPES: list[str] = [member.value for member in RelationshipType]


class Link(BaseModel):
    """A first-class typed edge between two ODI entities.

    A link says "this evidence supports that outcome" or "this outcome is a
    step of that job" as structured data a query can answer, instead of prose
    a reader has to interpret. A human approves each link before it is
    written; this model owns only the invariants it can check alone.
    """

    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    source_type: EntityType = Field(..., description="The type of the source entity")
    source_id: str = Field(..., description="The ID of the source entity")
    target_type: EntityType = Field(..., description="The type of the target entity")
    target_id: str = Field(..., description="The ID of the target entity")
    relationship_type: RelationshipType = Field(..., description="The type of relationship")
    external_system: ExternalSystem | None = Field(
        None, description="External system the target lives in, if any"
    )
    external_id: str | None = Field(None, description="Target ID inside that external system")
    preview: dict[str, Any] | None = Field(None, description="Cached preview of the target entity")
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(timezone.utc),
        description="When the link was created",
    )

    def __init__(self, **data: Any) -> None:
        try:
            super().__init__(**data)
        except ValidationError as exc:
            domain_error = _unwrap_domain_validation_error(exc)
            if domain_error is None:
                raise
            raise domain_error from None

    @model_validator(mode="after")
    def _link_is_closed_and_honest(self) -> Link:
        if self.source_type is self.target_type and self.source_id == self.target_id:
            raise DomainValidationError(
                f"A link cannot point at itself: {self.source_type.value} {self.source_id}"
            )

        allowed_sources, allowed_targets = LINK_PAIR_RULES[self.relationship_type]
        if self.source_type not in allowed_sources or self.target_type not in allowed_targets:
            targets = ", ".join(sorted(t.value for t in allowed_targets))
            raise DomainValidationError(
                f"{self.relationship_type.value} cannot link "
                f"{self.source_type.value} to {self.target_type.value}; "
                f"allowed targets are: {targets}"
            )

        if self.relationship_type in LINK_SAME_TYPE_RELATIONSHIPS and (
            self.target_type is not self.source_type
        ):
            raise DomainValidationError(
                f"{self.relationship_type.value} requires both ends to be the same "
                f"entity type; got {self.source_type.value} and {self.target_type.value}"
            )

        if (self.external_system is None) != (self.external_id is None):
            raise DomainValidationError(
                "external_system and external_id must be set together or both omitted"
            )
        return self
