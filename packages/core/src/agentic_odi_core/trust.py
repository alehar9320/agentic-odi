"""The trust surfaces of Pillar 2, with their provisional conventions.

B1 and B6 are implemented: every score carries its sample and method, and every
accepted score change is written to an append-only history.

The later increments were originally *seams* that refused until a decision was
approved. They are now implemented against a **named provisional convention** so
the product works end to end, while the convention itself stays visible and
swappable in one place. The distinction matters: an unknown must never be turned
into a fact silently, so each convention is documented, cited in a refusal when
its inputs are missing, and pinned by tests.

Provisional conventions (each names the decision it stands in for):

* B2 survey import -- the import policy lives in :mod:`agentic_odi_core.survey`.
* B3 interval -- the percentile-bootstrap convention lives in
  :mod:`agentic_odi_core.stats`; :func:`opportunity_interval` adapts an outcome
  to it and returns a *no-band* placeholder for an estimate.
* B3.1 retention -- the retention/deletion and study-lineage policy is still not
  approved, so :func:`build_survey_input_set` persists the accepted paired inputs
  in the append-only event log behind a **named provisional convention** rather
  than an in-memory stub. It stores no personal identifier (only an opaque
  per-pair token), assigns a versioned :func:`survey_input_ref` so a band can
  name the exact set it came from, and never deletes except when its outcome is
  deleted. Its read side, :func:`retained_survey_inputs`, refuses when nothing
  was retained for an outcome rather than returning an empty list that would read
  as "zero responses".
* B3.2 provenance -- :func:`persisted_interval` reads the stored band and its
  provenance off the outcome, and reports a band stale when the score it was
  computed from has since moved.
* B4.1 confidence -- :func:`classify_confidence` maps evidence to
  measured/thin/none through :data:`MEASURED_SAMPLE_THRESHOLD`.
* B6.1 delta -- :func:`outcome_delta` reads two snapshots and signs the change
  through :data:`DELTA_TOLERANCE`.

A convention is not a measurement: :class:`TrustContractPendingError` still
exists and is raised when the inputs a convention needs are *absent* (no sample,
no baseline), so a caller is told what is missing instead of being handed a
fabricated band, class or direction.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Literal

from agentic_odi_core.errors import OdiError, ValidationError
from agentic_odi_core.models import Outcome, ScoreSnapshot, SurveyInputSet
from agentic_odi_core.stats import (
    DEFAULT_CONFIDENCE_LEVEL,
    DEFAULT_SAMPLES,
    DEFAULT_SEED,
    Interval,
)
from agentic_odi_core.stats import (
    opportunity_interval as _bootstrap_interval,
)
from agentic_odi_core.survey import (
    SurveyAggregate,
    SurveyImportResult,
    SurveyResponse,
)
from agentic_odi_core.survey import (
    aggregate_survey as _aggregate_survey,
)
from agentic_odi_core.survey import (
    parse_survey as _parse_survey,
)

#: The open decisions, named so a refusal can cite one.
ImportPolicy = "import policy (B2)"
RetentionPolicy = "retention policy (B3.1)"
IntervalProvenancePolicy = "interval-provenance decision (B3.2)"
BootstrapConvention = "bootstrap convention (B3)"
ConfidenceTable = "confidence table (B4.1)"
DeltaSemantics = "delta semantics (B6.1)"

DeltaDirection = Literal["up", "down", "flat"]
ConfidenceClass = Literal["measured", "thin", "none"]

#: B4.1 provisional table. A survey or import with a sample at or above the
#: measured threshold is "measured"; a smaller sample is "thin"; an estimate, an
#: unknown count or no score at all is "none". The threshold and the exact
#: bucketing are the B4.1 gate, so they are named here, not inlined at call sites.
MEASURED_SAMPLE_THRESHOLD = 30

#: B6.1 provisional semantics. ``direction`` compares the opportunity score with
#: a small tolerance so floating-point noise is not reported as a change; a
#: missing dimension on either side makes the delta ``None`` for that dimension
#: rather than being treated as zero.
DELTA_TOLERANCE = 1e-9


class TrustContractPendingError(OdiError):
    """A trust surface was reached without the inputs its convention needs.

    Raised instead of returning a fabricated value. ``capability`` is the
    surface that was reached and ``decision`` is the decision whose provisional
    convention could not be applied (usually because its inputs are absent).
    """

    def __init__(self, capability: str, decision: str) -> None:
        self.capability = capability
        self.decision = decision
        super().__init__(f"{capability} is not available until the {decision} decision is approved")


@dataclass(frozen=True)
class OpportunityInterval:
    """A band around an opportunity score, not a point.

    ``estimate`` marks a no-band placeholder (a single estimate), which the UI
    must treat as *no* band rather than a tight one. A zero-width survey band is
    a different state and is never proof of certainty.
    """

    outcome_id: str
    low: float
    high: float
    confidence_level: float
    n: int
    estimate: bool = False


@dataclass(frozen=True)
class OutcomeDelta:
    """The signed change between two accepted score states.

    ``importance``/``satisfaction``/``opportunity`` are the later minus the
    earlier value, or ``None`` when either side is missing that dimension.
    ``direction`` is the opportunity change signed as up/down/flat.
    """

    outcome_id: str
    importance: float | None
    satisfaction: float | None
    opportunity: float | None
    direction: DeltaDirection


@dataclass(frozen=True)
class RetainedSurveyInput:
    """The paired per-respondent inputs an interval is reproduced from (B3.1).

    A de-identified view of one entry in a persisted
    :class:`agentic_odi_core.models.SurveyInputSet`: the numeric pair plus the
    opaque ``respondent_ref`` token, never a name or an email. Kept as a distinct
    read shape so callers that only need the paired numbers do not reach into the
    stored entity.
    """

    outcome_id: str
    respondent_id: str
    importance: float
    satisfaction: float


@dataclass(frozen=True)
class IntervalProvenance:
    """Where a persisted band came from, and whether it is still valid (B3.2)."""

    outcome_id: str
    low: float
    high: float
    confidence_level: float
    n: int
    seed: int | None
    method: str
    computed_at: str
    stale: bool


def _paired_observations(outcome: Outcome) -> tuple[list[float], list[float]]:
    """The paired numeric observations a band is bootstrapped from.

    There is no per-respondent store wired to the outcome yet (B3.1 retention is
    a stub), so a survey outcome contributes its single accepted mean as one
    paired observation, which yields a zero-width band honestly labelled as a
    one-observation sample. A caller with real paired inputs should call
    :func:`agentic_odi_core.stats.opportunity_interval` directly.
    """
    if outcome.importance is None or outcome.satisfaction is None:
        return [], []
    return [outcome.importance], [outcome.satisfaction]


def opportunity_interval(outcome: Outcome) -> OpportunityInterval:
    """The percentile-bootstrap band for an outcome's score (B3).

    An outcome with a real sample gets a bootstrap band; an outcome whose score
    is a bare estimate gets a no-band placeholder (``low == high == score``,
    ``estimate=True``) that no consumer may present as measured precision.
    """
    if outcome.opportunity_score is None:
        raise TrustContractPendingError("opportunity_interval", BootstrapConvention)
    importance, satisfaction = _paired_observations(outcome)
    if not importance:
        raise TrustContractPendingError("opportunity_interval", BootstrapConvention)
    interval: Interval = _bootstrap_interval(
        importance,
        satisfaction,
        samples=DEFAULT_SAMPLES,
        seed=DEFAULT_SEED,
        confidence_level=DEFAULT_CONFIDENCE_LEVEL,
    )
    is_estimate = outcome.score_method == "estimate"
    return OpportunityInterval(
        outcome_id=outcome.id,
        low=interval.low,
        high=interval.high,
        confidence_level=interval.confidence_level,
        n=interval.n,
        estimate=is_estimate,
    )


def classify_confidence(outcome: Outcome) -> ConfidenceClass:
    """Classify how much evidence stands behind a score (B4.1).

    Uses the provisional table: measured at a sample of at least
    :data:`MEASURED_SAMPLE_THRESHOLD` from a survey or import; thin for a
    smaller survey/import sample; none for an estimate, an unknown count or no
    score. A survey method label alone is never treated as sufficient evidence.
    """
    if outcome.opportunity_score is None or outcome.score_method == "estimate":
        return "none"
    # An unknown dimension is weaker than any known count: a pair with one
    # side unrecorded cannot borrow the other side's sample size.
    if outcome.importance_n is None or outcome.satisfaction_n is None:
        return "none"
    # The weakest dimension bounds the class: a mean over 40 importance answers
    # and 2 satisfaction answers is not a measured pair.
    smallest = min(outcome.importance_n, outcome.satisfaction_n)
    return "measured" if smallest >= MEASURED_SAMPLE_THRESHOLD else "thin"


def parse_survey(rows: list[dict[str, object]]) -> list[SurveyResponse]:
    """Parse raw survey rows into responses (B2), per the import policy."""
    return _parse_survey(rows)


def aggregate_survey(
    inputs: list[SurveyResponse],
    *,
    id_by_statement: dict[str, str | None] | None = None,
    known_ids: set[str] | None = None,
) -> SurveyImportResult:
    """Aggregate responses into one mean per outcome (B2), per the import policy."""
    return _aggregate_survey(inputs, id_by_statement=id_by_statement, known_ids=known_ids)


#: B3.1 provisional convention. The retention/deletion and study-lineage policy
#: is not yet approved, so this is the named stand-in the product runs on:
#: retained inputs live in the append-only event log (one set per outcome, the
#: latest accepted import wins), carry a versioned ``input_ref`` derived from
#: their contents, keep only an opaque per-pair token rather than a personal
#: identifier, and are never deleted except when their outcome is deleted.
#: Changing any of those choices changes every stored band's lineage, so they are
#: named here in one place and pinned by tests.
RETAINED_INPUT_REF_VERSION = "survey-inputs-v1"


def survey_input_ref(pairs: list[tuple[float, float]]) -> str:
    """The versioned reference for an exact paired input set (B3.1).

    Derived from the canonical order and the numeric values, so the same set
    always yields the same ref and any change to the set yields a new one. A band
    records this ref to name the inputs it was computed from.
    """
    payload = "|".join(f"{importance!r},{satisfaction!r}" for importance, satisfaction in pairs)
    digest = hashlib.sha256(payload.encode("utf-8")).hexdigest()[:16]
    return f"{RETAINED_INPUT_REF_VERSION}:{digest}"


def build_survey_input_set(
    outcome: Outcome,
    pairs: list[tuple[float, float]],
    *,
    respondent_refs: list[str] | None = None,
    study_id: str | None = None,
    wave: str | None = None,
) -> SurveyInputSet:
    """Build the persisted, de-identified input set for an outcome (B3.1).

    Takes the already-accepted pairs in canonical order and wraps them in a
    :class:`SurveyInputSet` with a versioned ref. It does not decide whether an
    import appends or replaces: the caller passes the exact accepted set, which
    is the input the retention policy must approve. ``job_id`` is copied from the
    outcome so a cross-job reference is detectable on read.
    """
    if not pairs:
        raise ValidationError("a retained input set needs at least one paired observation")
    refs = list(respondent_refs) if respondent_refs else []
    if refs and len(refs) != len(pairs):
        raise ValidationError("respondent_refs must be empty or one token per pair")
    return SurveyInputSet(
        outcome_id=outcome.id,
        job_id=outcome.job_id,
        input_ref=survey_input_ref(pairs),
        pairs=list(pairs),
        respondent_refs=refs,
        study_id=study_id,
        wave=wave,
    )


def retained_survey_inputs(input_set: SurveyInputSet | None) -> list[RetainedSurveyInput]:
    """The paired inputs retained for an outcome, or refuse (B3.1).

    Refuses rather than returning an empty list when nothing was retained for
    the outcome: an empty list reads as "zero responses", which would let a
    caller bootstrap a band from no data instead of being told the input set is
    unavailable. That is exactly the unknown-turned-into-a-fact failure the
    retention decision must settle, so it stays a named refusal until the policy
    is approved.
    """
    if input_set is None or not input_set.pairs:
        raise TrustContractPendingError("retained_survey_inputs", RetentionPolicy)
    refs = input_set.respondent_refs
    return [
        RetainedSurveyInput(
            outcome_id=input_set.outcome_id,
            respondent_id=refs[index] if index < len(refs) else f"pair-{index}",
            importance=importance,
            satisfaction=satisfaction,
        )
        for index, (importance, satisfaction) in enumerate(input_set.pairs)
    ]


def persisted_interval(
    outcome: Outcome, snapshots: list[ScoreSnapshot] | None = None
) -> IntervalProvenance:
    """Read a persisted band and its provenance, or refuse (B3.2).

    Reads ``opportunity_low``/``opportunity_high`` off the outcome. A band is
    stale when the latest accepted snapshot's score differs from the score the
    band was computed against, because an edit after the band was stored
    invalidates it rather than silently redefining it. It is also stale when
    the point score falls outside the band itself -- a band must contain the
    score it bounds -- which catches service writes that append a fresh
    snapshot (making latest == current by construction) under an old band.
    """
    if outcome.opportunity_low is None or outcome.opportunity_high is None:
        raise TrustContractPendingError("persisted_interval", IntervalProvenancePolicy)
    computed_score = outcome.opportunity_score
    stale = False
    history = snapshots if snapshots is not None else []
    if history and computed_score is not None:
        latest = history[-1].opportunity_score
        stale = latest is not None and latest != computed_score
    if computed_score is not None and not (
        outcome.opportunity_low <= computed_score <= outcome.opportunity_high
    ):
        stale = True
    return IntervalProvenance(
        outcome_id=outcome.id,
        low=outcome.opportunity_low,
        high=outcome.opportunity_high,
        confidence_level=outcome.interval_confidence_level or DEFAULT_CONFIDENCE_LEVEL,
        n=outcome.interval_n or 0,
        seed=outcome.interval_seed,
        method=outcome.score_method,
        computed_at=outcome.interval_computed_at or "",
        stale=stale,
    )


def rank_outcomes_honestly(outcomes: list[Outcome]) -> list[Outcome]:
    """Rank outcomes without mixing unknown scores into zeroes (B4).

    Groups by confidence class -- measured first, then thin, then none -- and
    orders within a group by the low end of the band (falling back to the point
    score when no band is stored) descending, then by outcome id for a stable
    tie-break. An unscored outcome stays in the ``none`` group, never sorted as
    a zero.
    """
    order = {"measured": 0, "thin": 1, "none": 2}

    def sort_key(outcome: Outcome) -> tuple[int, float, str]:
        band_low = outcome.opportunity_low
        basis = band_low if band_low is not None else (outcome.opportunity_score or 0.0)
        return (order[classify_confidence(outcome)], -basis, outcome.id)

    return sorted(outcomes, key=sort_key)


def _parse_instant(value: str, *, label: str) -> datetime:
    """Parse an ISO-8601 timestamp to an aware UTC instant.

    A trailing ``Z`` is normalized (callers arrive from JS), and a naive
    value is read as UTC -- stored timestamps are UTC. Anything else fails
    loud instead of being compared as a string.
    """
    text = value[:-1] + "+00:00" if isinstance(value, str) and value.endswith("Z") else value
    try:
        parsed = datetime.fromisoformat(text)
    except (TypeError, ValueError):
        raise ValidationError(f"{label}={value!r} is not a valid ISO-8601 timestamp") from None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def outcome_delta(snapshots: list[ScoreSnapshot], since: str | None = None) -> OutcomeDelta:
    """The signed change from a baseline snapshot to the latest (B6.1).

    Baseline selection (provisional): with ``since`` given, the baseline is the
    last snapshot at or before that ISO-8601 timestamp; a ``since`` before the
    first snapshot is an error, not a zero baseline. With ``since`` omitted, the
    baseline is the earliest snapshot. Timestamps compare as instants --
    offsets and ``Z`` normalize, naive reads as UTC -- and an unparseable
    ``since`` is a validation error, not a lexical guess. A missing dimension
    on either side yields ``None`` for that dimension. An empty history is an
    error.
    """
    if not snapshots:
        raise ValidationError("no score history to compare; there is no baseline")
    timed = [
        (_parse_instant(snapshot.at, label="snapshot timestamp"), snapshot)
        for snapshot in snapshots
    ]
    ordered_pairs = sorted(timed, key=lambda pair: pair[0])
    ordered = [snapshot for _, snapshot in ordered_pairs]
    baseline = ordered[0]
    if since is not None:
        since_instant = _parse_instant(since, label="since")
        candidates = [snapshot for instant, snapshot in ordered_pairs if instant <= since_instant]
        if not candidates:
            raise ValidationError(
                f"since={since!r} is before the first snapshot; there is no baseline"
            )
        baseline = candidates[-1]
    latest = ordered[-1]

    def _diff(after: float | None, before: float | None) -> float | None:
        if after is None or before is None:
            return None
        return after - before

    importance = _diff(latest.importance, baseline.importance)
    satisfaction = _diff(latest.satisfaction, baseline.satisfaction)
    opportunity = _diff(latest.opportunity_score, baseline.opportunity_score)
    if opportunity is None or abs(opportunity) <= DELTA_TOLERANCE:
        direction: DeltaDirection = "flat"
    else:
        direction = "up" if opportunity > 0 else "down"
    return OutcomeDelta(
        outcome_id=latest.outcome_id,
        importance=importance,
        satisfaction=satisfaction,
        opportunity=opportunity,
        direction=direction,
    )


def opportunity_delta_from_scores(
    before: float | None, after: float | None
) -> tuple[float | None, DeltaDirection]:
    """Sign a bare opportunity change with the same tolerance rule (B6.1).

    The existing score function is reused for the *values*; this only decides the
    direction, so the CLI, the API and the store cannot disagree about what
    "up" means.
    """
    if before is None or after is None:
        return None, "flat"
    change = after - before
    if abs(change) <= DELTA_TOLERANCE:
        return change, "flat"
    return change, "up" if change > 0 else "down"


__all__ = [
    "BootstrapConvention",
    "ConfidenceClass",
    "ConfidenceTable",
    "DELTA_TOLERANCE",
    "DeltaDirection",
    "DeltaSemantics",
    "ImportPolicy",
    "IntervalProvenance",
    "IntervalProvenancePolicy",
    "MEASURED_SAMPLE_THRESHOLD",
    "OpportunityInterval",
    "OutcomeDelta",
    "RETAINED_INPUT_REF_VERSION",
    "RetainedSurveyInput",
    "RetentionPolicy",
    "SurveyAggregate",
    "TrustContractPendingError",
    "aggregate_survey",
    "build_survey_input_set",
    "classify_confidence",
    "opportunity_delta_from_scores",
    "opportunity_interval",
    "outcome_delta",
    "parse_survey",
    "persisted_interval",
    "rank_outcomes_honestly",
    "retained_survey_inputs",
    "survey_input_ref",
]
