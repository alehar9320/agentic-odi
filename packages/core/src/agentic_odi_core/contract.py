"""Single source of truth for the MCP tool surface.

Adapters must use :class:`ToolName` instead of hard-coded strings, and the
contract test in ``tests/contract`` asserts that the live FastMCP registry
matches :data:`TOOL_SPECS`.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from enum import Enum


class ToolName(str, Enum):
    ADD_JOB = "add_job"
    GET_JOBS = "get_jobs"
    GET_JOB = "get_job"
    UPDATE_JOB = "update_job"
    DELETE_JOB = "delete_job"
    ADD_STEP = "add_step"
    GET_JOB_MAP = "get_job_map"
    GET_STEP = "get_step"
    UPDATE_STEP = "update_step"
    DELETE_STEP = "delete_step"
    ADD_OUTCOME = "add_outcome"
    GET_OUTCOMES = "get_outcomes"
    GET_OUTCOME = "get_outcome"
    UPDATE_OUTCOME = "update_outcome"
    DELETE_OUTCOME = "delete_outcome"
    ADD_CUSTOMER_OUTCOME = "add_customer_outcome"
    GET_CUSTOMER_OUTCOME = "get_customer_outcome"
    LIST_CUSTOMER_OUTCOMES = "list_customer_outcomes"
    UPDATE_CUSTOMER_OUTCOME = "update_customer_outcome"
    DELETE_CUSTOMER_OUTCOME = "delete_customer_outcome"
    ADD_ALTERNATIVE = "add_alternative"
    GET_ALTERNATIVE = "get_alternative"
    LIST_ALTERNATIVES = "list_alternatives"
    DELETE_ALTERNATIVE = "delete_alternative"
    LINK_ALTERNATIVE = "link_alternative"
    UNLINK_ALTERNATIVE = "unlink_alternative"
    GET_OUTCOME_ALTERNATIVES = "get_outcome_alternatives"
    GET_HAS_EXISTING_SOLUTION = "get_has_existing_solution"
    ADD_SOLUTION = "add_solution"
    LIST_SOLUTIONS = "list_solutions"
    UPDATE_SOLUTION = "update_solution"
    LIST_ALTERNATIVE_LINKS = "list_alternative_links"
    ADD_EVIDENCE = "add_evidence"
    GET_EVIDENCE = "get_evidence"
    LIST_EVIDENCE = "list_evidence"
    DELETE_EVIDENCE = "delete_evidence"
    ADD_INTERVIEW = "add_interview"
    GET_INTERVIEW = "get_interview"
    LIST_INTERVIEWS = "list_interviews"
    DELETE_INTERVIEW = "delete_interview"
    ADD_QUOTE = "add_quote"
    LIST_QUOTES = "list_quotes"
    IMPORT_TRANSCRIPT = "import_transcript"
    EXTRACT_CANDIDATES = "extract_candidates"
    LIST_CANDIDATES = "list_candidates"
    GET_CANDIDATE = "get_candidate"
    UPDATE_CANDIDATE = "update_candidate"
    DELETE_CANDIDATE = "delete_candidate"
    PROMOTE_EVIDENCE = "promote_evidence"
    COMPARE_OUTCOMES = "compare_outcomes"
    SET_OUTCOME_VALUE = "set_outcome_value"
    GET_ROADMAP = "get_roadmap"
    RECORD_DECISION = "record_decision"
    GET_DECISION = "get_decision"
    LIST_DECISIONS = "list_decisions"
    REVIEW_DECISION = "review_decision"
    RENDER_MEMO = "render_memo"
    RENDER_STAKEHOLDER_MESSAGE = "render_stakeholder_message"
    GET_OUTCOME_HISTORY = "get_outcome_history"
    GET_OUTCOME_DELTA = "get_outcome_delta"
    GET_OUTCOME_INTERVAL = "get_outcome_interval"
    GET_OUTCOME_INPUTS = "get_outcome_inputs"
    IMPORT_SURVEY = "import_survey"
    GET_SURVEY_IMPORT_PLAN = "get_survey_import_plan"
    COMMIT_SURVEY_IMPORT = "commit_survey_import"
    RANK_OUTCOMES = "rank_outcomes"
    RECORD_BET = "record_bet"
    GET_BET = "get_bet"
    LIST_BETS = "list_bets"
    ADVANCE_BET = "advance_bet"
    ADD_DISPROOF = "add_disproof"
    REMOVE_DISPROOF = "remove_disproof"
    EVALUATE_DISPROOF = "evaluate_disproof"
    ADD_SEGMENT = "add_segment"
    GET_SEGMENT = "get_segment"
    LIST_SEGMENTS = "list_segments"
    DELETE_SEGMENT = "delete_segment"
    SUGGEST_SEGMENTS = "suggest_segments"
    ACCEPT_SEGMENT_CANDIDATE = "accept_segment_candidate"
    GET_SEGMENT_PROFILE = "get_segment_profile"
    CHOOSE_STRATEGY = "choose_strategy"
    GET_STRATEGY = "get_strategy"
    LIST_STRATEGIES = "list_strategies"
    EVALUATE_OUTCOME = "evaluate_outcome"
    GET_ODI_SCHEMA = "get_odi_schema"
    COMPUTE_OPPORTUNITY = "compute_opportunity"
    EXPLAIN_OPPORTUNITY = "explain_opportunity"
    GET_FRAMEWORK_GUIDELINES = "get_odi_framework_guidelines"
    GET_CAPABILITIES = "get_capabilities"
    GET_CAPABILITIES_MANIFEST = "get_capabilities_manifest"
    ACCEPT_CANDIDATE = "accept_candidate"
    REJECT_CANDIDATE = "reject_candidate"
    MERGE_CANDIDATE = "merge_candidate"
    SUGGEST_DUPLICATE_CANDIDATES = "suggest_duplicate_candidates"
    MERGE_CANDIDATES = "merge_candidates"
    SCORE_OUTCOME = "get_outcome_score"
    RENDER_BRIEF = "get_brief"
    TRACK_BET = "track_bet"
    GET_MEASUREMENT = "get_measurement"
    MEASURE_BET = "measure_bet"
    LIST_SIGNALS = "list_signals"
    MARK_SIGNAL_READ = "mark_signal_read"
    DISMISS_SIGNAL = "dismiss_signal"
    GET_HEALTH = "get_health"
    SCHEDULE_WORK = "schedule_work"
    GET_SCHEDULED_WORK = "get_scheduled_work"
    LIST_SCHEDULED_WORK = "list_scheduled_work"
    CANCEL_SCHEDULED_WORK = "cancel_scheduled_work"
    TRIGGER_SCHEDULED_WORK = "trigger_scheduled_work"
    SEGMENT_MARKET = "segment_market"
    GET_SEGMENTS = "get_segments"
    PROPOSE_STRATEGY = "propose_strategy"
    PROPOSE_OUTCOME = "propose_outcome"
    LIST_PROPOSALS = "list_proposals"
    APPROVE_PROPOSAL = "approve_proposal"
    REJECT_PROPOSAL = "reject_proposal"
    LINK_OUTCOME = "link_outcome"
    UNLINK_OUTCOME = "unlink_outcome"
    GET_OUTCOME_ALIGNMENTS = "get_outcome_alignments"
    GET_TRACEABILITY_REPORT = "get_traceability_report"
    OPEN_STUDY = "open_study"
    LIST_STUDIES = "list_studies"
    LIST_STUDY_USAGE = "list_study_usage"
    LINKS_ADD = "links_add"
    LINKS_LIST = "links_list"
    LINKS_REMOVE = "links_remove"
    LINKS_TRAVERSE = "links_traverse"
    LINKS_SUGGEST = "links_suggest"
    ADD_THEME = "add_theme"
    RENAME_THEME = "rename_theme"
    DELETE_THEME = "delete_theme"
    LIST_THEMES = "list_themes"
    GET_THEME_ROLLUP = "get_theme_rollup"
    LIST_THEME_ROLLUPS = "list_theme_rollups"
    ASSIGN_THEME = "assign_theme"
    UNASSIGN_THEME = "unassign_theme"
    SEARCH_OUTCOMES = "search_outcomes"


class ToolEffect(str, Enum):
    READ = "read"
    WRITE = "write"
    DESTRUCTIVE = "destructive"


@dataclass(frozen=True)
class ToolSpec:
    """Metadata for a single MCP tool: its name, human-readable summary,
    effect (read/write/destructive), arguments, required subset, return
    description, and ODI stage."""

    name: str
    summary: str
    effect: ToolEffect
    arguments: tuple[str, ...] = field(default_factory=tuple)
    required: tuple[str, ...] = field(default_factory=tuple)
    returns: str = ""
    stage: str | None = None


def _derive_effect(name: str) -> ToolEffect:
    """Derive a tool's effect from its name.

    get_*/list_*/suggest_*/render_* → READ, delete_* → DESTRUCTIVE, everything else → WRITE.
    A renderer projects what is already recorded and writes nothing, so it is
    read-only by the same rule that governs a getter.
    """
    if name.startswith(("get_", "list_", "suggest_", "render_")):
        return ToolEffect.READ
    if name.startswith("delete_"):
        return ToolEffect.DESTRUCTIVE
    return ToolEffect.WRITE


TOOL_SPECS: dict[str, ToolSpec] = {
    ToolName.ADD_JOB.value: ToolSpec(
        name="add_job",
        summary="Create a new Job-to-be-Done.",
        effect=_derive_effect("add_job"),
        arguments=("name", "description"),
        required=("name",),
        returns="The created Job.",
        stage="1",
    ),
    ToolName.GET_JOBS.value: ToolSpec(
        name="get_jobs",
        summary="List all Jobs.",
        effect=_derive_effect("get_jobs"),
        arguments=("limit", "offset"),
        returns="A list of Jobs.",
        stage="1",
    ),
    ToolName.GET_JOB.value: ToolSpec(
        name="get_job",
        summary="Get a single Job by ID.",
        effect=_derive_effect("get_job"),
        arguments=("job_id",),
        required=("job_id",),
        returns="The Job, or an error string if not found.",
        stage="1",
    ),
    ToolName.UPDATE_JOB.value: ToolSpec(
        name="update_job",
        summary="Update a Job's name or description.",
        effect=_derive_effect("update_job"),
        arguments=("job_id", "name", "description"),
        required=("job_id",),
        returns="The updated Job.",
        stage="1",
    ),
    ToolName.DELETE_JOB.value: ToolSpec(
        name="delete_job",
        summary="Delete a Job and its cascading dependents.",
        effect=_derive_effect("delete_job"),
        arguments=("job_id",),
        required=("job_id",),
        returns="The deleted Job ID.",
        stage="1",
    ),
    ToolName.ADD_STEP.value: ToolSpec(
        name="add_step",
        summary="Add a step to a Job's job map.",
        effect=_derive_effect("add_step"),
        arguments=("job_id", "name", "order", "stage", "allow_empty_job_map"),
        required=("job_id", "name", "order"),
        returns="The created Step.",
        stage="3",
    ),
    ToolName.GET_JOB_MAP.value: ToolSpec(
        name="get_job_map",
        summary="Get the ordered job map for a Job.",
        effect=_derive_effect("get_job_map"),
        arguments=("job_id", "limit", "offset"),
        required=("job_id",),
        returns="A list of Steps ordered by stage.",
        stage="3",
    ),
    ToolName.GET_STEP.value: ToolSpec(
        name="get_step",
        summary="Get a single Step by ID.",
        effect=_derive_effect("get_step"),
        arguments=("step_id",),
        required=("step_id",),
        returns="The Step, or an error string if not found.",
        stage="3",
    ),
    ToolName.UPDATE_STEP.value: ToolSpec(
        name="update_step",
        summary="Update a Step's name or order.",
        effect=_derive_effect("update_step"),
        arguments=("step_id", "name", "order"),
        required=("step_id",),
        returns="The updated Step.",
        stage="3",
    ),
    ToolName.DELETE_STEP.value: ToolSpec(
        name="delete_step",
        summary="Delete a Step and its cascading dependents.",
        effect=_derive_effect("delete_step"),
        arguments=("step_id",),
        required=("step_id",),
        returns="The deleted Step ID.",
        stage="3",
    ),
    ToolName.ADD_OUTCOME.value: ToolSpec(
        name="add_outcome",
        summary=(
            "Add a desired Outcome to a Job; three questions and the person's answers "
            "come before any score, and the score carries them as a claim_check."
        ),
        effect=_derive_effect("add_outcome"),
        arguments=(
            "job_id",
            "statement",
            "importance",
            "satisfaction",
            "step_id",
            "importance_n",
            "satisfaction_n",
            "score_method",
            "note",
            "claim_check",
            "objectives",
        ),
        required=("job_id", "statement"),
        returns="The created Outcome.",
        stage="2",
    ),
    ToolName.GET_OUTCOMES.value: ToolSpec(
        name="get_outcomes",
        summary="List desired Outcomes for a Job.",
        effect=_derive_effect("get_outcomes"),
        arguments=("job_id", "step_id", "limit", "offset", "sort"),
        required=("job_id",),
        returns="A list of Outcomes.",
        stage="2",
    ),
    ToolName.GET_OUTCOME.value: ToolSpec(
        name="get_outcome",
        summary="Get a single Outcome by ID.",
        effect=_derive_effect("get_outcome"),
        arguments=("outcome_id",),
        required=("outcome_id",),
        returns="The Outcome, or an error string if not found.",
        stage="2",
    ),
    ToolName.UPDATE_OUTCOME.value: ToolSpec(
        name="update_outcome",
        summary="Update an Outcome's statement or scores.",
        effect=_derive_effect("update_outcome"),
        arguments=(
            "outcome_id",
            "statement",
            "importance",
            "satisfaction",
            "step_id",
            "importance_n",
            "satisfaction_n",
            "score_method",
            "at",
            "note",
            "objectives",
        ),
        required=("outcome_id",),
        returns="The updated Outcome.",
        stage="2",
    ),
    ToolName.DELETE_OUTCOME.value: ToolSpec(
        name="delete_outcome",
        summary="Delete a desired Outcome.",
        effect=_derive_effect("delete_outcome"),
        arguments=("outcome_id",),
        required=("outcome_id",),
        returns="The deleted Outcome ID.",
        stage="2",
    ),
    ToolName.ADD_CUSTOMER_OUTCOME.value: ToolSpec(
        name="add_customer_outcome",
        summary="Add a Customer Outcome pairing customer and business value.",
        effect=_derive_effect("add_customer_outcome"),
        arguments=(
            "job_id",
            "customer_value",
            "business_value",
            "step_id",
        ),
        required=("job_id", "customer_value", "business_value"),
        returns="The created Customer Outcome.",
    ),
    ToolName.GET_CUSTOMER_OUTCOME.value: ToolSpec(
        name="get_customer_outcome",
        summary="Get a single Customer Outcome by ID.",
        effect=_derive_effect("get_customer_outcome"),
        arguments=("outcome_id",),
        required=("outcome_id",),
        returns="The Customer Outcome, or an error string if not found.",
    ),
    ToolName.LIST_CUSTOMER_OUTCOMES.value: ToolSpec(
        name="list_customer_outcomes",
        summary="List Customer Outcomes for a Job.",
        effect=_derive_effect("list_customer_outcomes"),
        arguments=("job_id", "limit", "offset"),
        returns="A list of Customer Outcomes.",
    ),
    ToolName.UPDATE_CUSTOMER_OUTCOME.value: ToolSpec(
        name="update_customer_outcome",
        summary="Update a Customer Outcome's value metrics.",
        effect=_derive_effect("update_customer_outcome"),
        arguments=(
            "outcome_id",
            "direction",
            "unit_of_measure",
            "object_of_control",
            "contextual_clarifier",
            "statement",
            "importance",
            "satisfaction",
            "category",
            "business_statement",
            "detail",
            "estimated_annual_value",
            "confidence",
            "step_id",
            "value_metrics",
        ),
        required=("outcome_id",),
        returns="The updated Customer Outcome.",
    ),
    ToolName.DELETE_CUSTOMER_OUTCOME.value: ToolSpec(
        name="delete_customer_outcome",
        summary="Delete a Customer Outcome.",
        effect=_derive_effect("delete_customer_outcome"),
        arguments=("outcome_id",),
        required=("outcome_id",),
        returns="The deleted Customer Outcome ID.",
    ),
    ToolName.ADD_ALTERNATIVE.value: ToolSpec(
        name="add_alternative",
        summary="Record what a customer uses today for one Job.",
        effect=_derive_effect("add_alternative"),
        arguments=("job_id", "name", "kind", "notes", "source_kind"),
        required=("job_id", "name", "kind"),
        returns="The created Alternative.",
        stage="2",
    ),
    ToolName.GET_ALTERNATIVE.value: ToolSpec(
        name="get_alternative",
        summary="Get a single Alternative by ID.",
        effect=_derive_effect("get_alternative"),
        arguments=("alternative_id",),
        required=("alternative_id",),
        returns="The Alternative, or an error string if not found.",
        stage="2",
    ),
    ToolName.LIST_ALTERNATIVES.value: ToolSpec(
        name="list_alternatives",
        summary="List the Alternatives recorded for a Job.",
        effect=_derive_effect("list_alternatives"),
        arguments=("job_id", "limit", "offset"),
        returns="A list of Alternatives.",
        stage="2",
    ),
    ToolName.DELETE_ALTERNATIVE.value: ToolSpec(
        name="delete_alternative",
        summary="Delete an Alternative and its links.",
        effect=_derive_effect("delete_alternative"),
        arguments=("alternative_id",),
        required=("alternative_id",),
        returns="The deleted Alternative ID.",
        stage="2",
    ),
    ToolName.LINK_ALTERNATIVE.value: ToolSpec(
        name="link_alternative",
        summary="Rate one Alternative against one Outcome with the customer's adequacy.",
        effect=_derive_effect("link_alternative"),
        arguments=("outcome_id", "alternative_id", "adequacy", "usage_n", "note"),
        required=("outcome_id", "alternative_id", "adequacy"),
        returns="The created Alternative link.",
        stage="2",
    ),
    ToolName.UNLINK_ALTERNATIVE.value: ToolSpec(
        name="unlink_alternative",
        summary="Remove one Alternative-to-Outcome link.",
        effect=_derive_effect("unlink_alternative"),
        arguments=("outcome_id", "alternative_id"),
        required=("outcome_id", "alternative_id"),
        returns="The removed link's identifiers.",
        stage="2",
    ),
    ToolName.GET_OUTCOME_ALTERNATIVES.value: ToolSpec(
        name="get_outcome_alternatives",
        summary="The Alternatives recorded for one Outcome, with each adequacy rating.",
        effect=ToolEffect.READ,
        arguments=("outcome_id",),
        required=("outcome_id",),
        returns="A list of Alternatives paired with their adequacy link.",
        stage="2",
    ),
    ToolName.GET_HAS_EXISTING_SOLUTION.value: ToolSpec(
        name="get_has_existing_solution",
        summary="Whether an existing solution is recorded: yes, nothing linked, or not asked.",
        effect=ToolEffect.READ,
        arguments=("outcome_id",),
        required=("outcome_id",),
        returns="One of yes, no_linked_nothing, no_link_at_all.",
        stage="2",
    ),
    ToolName.ADD_SOLUTION.value: ToolSpec(
        name="add_solution",
        summary="Propose a solution for one or more underserved outcomes (Stage 6).",
        effect=_derive_effect("add_solution"),
        arguments=("title", "hypothesis", "outcome_ids", "evidence_ids", "strategy_path"),
        required=("title", "hypothesis", "outcome_ids"),
        returns="The created CandidateSolution.",
        stage="2",
    ),
    ToolName.LIST_ALTERNATIVE_LINKS.value: ToolSpec(
        name="list_alternative_links",
        summary="Every recorded alternative for one Job, each with its outcome and adequacy.",
        effect=ToolEffect.READ,
        arguments=("job_id",),
        required=("job_id",),
        returns="A list of outcome/alternative/link triples for the whole Job.",
        stage="2",
    ),
    ToolName.ADD_EVIDENCE.value: ToolSpec(
        name="add_evidence",
        summary="Capture an evidence record from a connector with optional impact and confidence ratings.",
        effect=_derive_effect("add_evidence"),
        arguments=(
            "source_name",
            "source_kind",
            "name",
            "content",
            "url",
            "item_type",
            "raw",
            "job_id",
            "step_id",
            "outcome_id",
            "impact",
            "confidence",
        ),
        required=("source_name", "source_kind", "name", "content"),
        returns="The created Evidence record.",
    ),
    ToolName.GET_EVIDENCE.value: ToolSpec(
        name="get_evidence",
        summary="Get a single evidence record by ID.",
        effect=_derive_effect("get_evidence"),
        arguments=("evidence_id",),
        required=("evidence_id",),
        returns="The Evidence record, or an error string if not found.",
    ),
    ToolName.LIST_EVIDENCE.value: ToolSpec(
        name="list_evidence",
        summary="List evidence records, optionally filtered by job/step/outcome.",
        effect=_derive_effect("list_evidence"),
        arguments=("job_id", "step_id", "outcome_id", "limit", "offset"),
        returns="A list of Evidence records.",
    ),
    ToolName.DELETE_EVIDENCE.value: ToolSpec(
        name="delete_evidence",
        summary="Delete an evidence record.",
        effect=_derive_effect("delete_evidence"),
        arguments=("evidence_id",),
        required=("evidence_id",),
        returns="The deleted Evidence ID.",
    ),
    ToolName.ADD_INTERVIEW.value: ToolSpec(
        name="add_interview",
        summary="Record a research interview (who, when, the job it informs).",
        effect=_derive_effect("add_interview"),
        arguments=(
            "title",
            "participant_label",
            "job_id",
            "participant_role",
            "conducted_at",
            "source_kind",
            "notes",
        ),
        required=("title", "participant_label"),
        returns="The created Interview.",
    ),
    ToolName.GET_INTERVIEW.value: ToolSpec(
        name="get_interview",
        summary="Get a single Interview by ID.",
        effect=_derive_effect("get_interview"),
        arguments=("interview_id",),
        required=("interview_id",),
        returns="The Interview, or an error string if not found.",
    ),
    ToolName.LIST_INTERVIEWS.value: ToolSpec(
        name="list_interviews",
        summary="List interviews, optionally filtered by job.",
        effect=_derive_effect("list_interviews"),
        arguments=("job_id", "limit", "offset"),
        returns="A list of Interviews.",
    ),
    ToolName.DELETE_INTERVIEW.value: ToolSpec(
        name="delete_interview",
        summary="Delete an Interview and its cascading quotes.",
        effect=_derive_effect("delete_interview"),
        arguments=("interview_id",),
        required=("interview_id",),
        returns="The deleted Interview ID.",
    ),
    ToolName.ADD_QUOTE.value: ToolSpec(
        name="add_quote",
        summary="Append a verbatim quote to an interview.",
        effect=_derive_effect("add_quote"),
        arguments=("interview_id", "text", "speaker", "start_ms", "end_ms"),
        required=("interview_id", "text"),
        returns="The created InterviewQuote.",
    ),
    ToolName.LIST_QUOTES.value: ToolSpec(
        name="list_quotes",
        summary="List an interview's quotes in ordinal order.",
        effect=_derive_effect("list_quotes"),
        arguments=("interview_id",),
        required=("interview_id",),
        returns="A list of InterviewQuotes ordered by ordinal.",
    ),
    ToolName.IMPORT_TRANSCRIPT.value: ToolSpec(
        name="import_transcript",
        summary="Parse a transcript and persist it as one interview with its quotes.",
        effect=_derive_effect("import_transcript"),
        arguments=(
            "text",
            "title",
            "participant_label",
            "filename",
            "format",
            "job_id",
            "participant_role",
            "conducted_at",
        ),
        required=("text", "title", "participant_label"),
        returns="The created Interview and the number of quotes.",
    ),
    ToolName.EXTRACT_CANDIDATES.value: ToolSpec(
        name="extract_candidates",
        summary="Propose candidates from an interview quote, or raw text with a job.",
        effect=_derive_effect("extract_candidates"),
        arguments=("quote_id", "stage_hint", "quote", "job_id", "job_name"),
        required=("quote_id",),
        returns="The newly stored OutcomeCandidates (valid ones proposed, invalid ones rejected).",
    ),
    ToolName.LIST_CANDIDATES.value: ToolSpec(
        name="list_candidates",
        summary="List candidates, filtered by interview, quote, job or status.",
        effect=_derive_effect("list_candidates"),
        arguments=("interview_id", "status", "limit", "offset", "quote_id", "job_id"),
        returns="A list of OutcomeCandidates.",
    ),
    ToolName.GET_CANDIDATE.value: ToolSpec(
        name="get_candidate",
        summary="Get a single OutcomeCandidate by ID.",
        effect=_derive_effect("get_candidate"),
        arguments=("candidate_id",),
        required=("candidate_id",),
        returns="The OutcomeCandidate, or an error string if not found.",
    ),
    ToolName.UPDATE_CANDIDATE.value: ToolSpec(
        name="update_candidate",
        summary="Update an outcome candidate's review state or statement.",
        effect=_derive_effect("update_candidate"),
        arguments=("candidate_id", "status", "statement", "decision_reason"),
        required=("candidate_id",),
        returns="The updated OutcomeCandidate.",
    ),
    ToolName.DELETE_CANDIDATE.value: ToolSpec(
        name="delete_candidate",
        summary="Delete an OutcomeCandidate.",
        effect=_derive_effect("delete_candidate"),
        arguments=("candidate_id",),
        required=("candidate_id",),
        returns="The deleted candidate ID.",
    ),
    ToolName.LIST_SOLUTIONS.value: ToolSpec(
        name="list_solutions",
        summary="List proposed solutions, filtered by job or status.",
        effect=_derive_effect("list_solutions"),
        arguments=("job_id", "status", "limit", "offset"),
        returns="A list of CandidateSolutions, newest first.",
    ),
    ToolName.UPDATE_SOLUTION.value: ToolSpec(
        name="update_solution",
        summary="Move a proposed solution through its life (proposed, accepted, rejected, parked).",
        effect=_derive_effect("update_solution"),
        arguments=("solution_id", "status"),
        required=("solution_id",),
        returns="The updated CandidateSolution.",
    ),
    ToolName.PROMOTE_EVIDENCE.value: ToolSpec(
        name="promote_evidence",
        summary="Promote evidence to a Job or an Outcome.",
        effect=_derive_effect("promote_evidence"),
        arguments=(
            "evidence_id",
            "target",
            "job_id",
            "statement",
            "name",
            "importance",
            "satisfaction",
            "force",
        ),
        required=("evidence_id", "target"),
        returns="The created Job or Outcome.",
    ),
    ToolName.EVALUATE_OUTCOME.value: ToolSpec(
        name="evaluate_outcome",
        summary="Evaluate an outcome statement against ODI format rules.",
        effect=ToolEffect.READ,
        arguments=("statement", "job_id"),
        required=("statement",),
        returns="A verdict with coded issues and suggestions.",
        stage="2",
    ),
    ToolName.COMPARE_OUTCOMES.value: ToolSpec(
        name="compare_outcomes",
        summary=(
            "Align two or three outcomes on the same axes: one row per metric, "
            "one column per outcome. Never names a winner."
        ),
        effect=_derive_effect("compare_outcomes"),
        arguments=("outcome_ids",),
        required=("outcome_ids",),
        returns=(
            "Aligned rows over the given column order. A metric nobody measured "
            "renders 'not measured'; a real 0 stays 0."
        ),
        stage="6",
    ),
    ToolName.SET_OUTCOME_VALUE.value: ToolSpec(
        name="set_outcome_value",
        summary=(
            "Record what an outcome is worth, with its unit and its basis. A "
            "market or pilot estimate requires a source; a cleared estimate "
            "clears its companions."
        ),
        effect=_derive_effect("set_outcome_value"),
        arguments=("outcome_id", "estimate", "unit", "basis", "n", "source"),
        required=("outcome_id", "estimate"),
        returns=(
            "The updated Outcome. An outcome with no estimate is 'unsized'; "
            "value is never derived from the opportunity score."
        ),
        stage="6",
    ),
    ToolName.GET_ROADMAP.value: ToolSpec(
        name="get_roadmap",
        summary=(
            "Derive a job's outcome roadmap from its recorded decisions: one "
            "entry per chosen outcome, grouped by the quarter its decision was "
            "made. Undecided outcomes are excluded and counted."
        ),
        effect=_derive_effect("get_roadmap"),
        arguments=("job_id", "horizon", "today"),
        required=("job_id",),
        returns=(
            "The roadmap entries in date order plus the excluded count and its "
            "reason. A baseline nobody measured renders 'not measured'."
        ),
        stage="6",
    ),
    ToolName.RECORD_DECISION.value: ToolSpec(
        name="record_decision",
        summary="Record a decision: a job decision with chosen and rejected outcomes, or a subject decision with a choice and rationale.",
        effect=_derive_effect("record_decision"),
        arguments=(
            "subject_id",
            "choice",
            "rationale",
            "job_id",
            "chosen_outcome_ids",
            "decided_by",
            "decided_at",
            "rejected",
            "confidence",
            "supersedes",
        ),
        required=(),
        returns="The recorded decision.",
        stage="6",
    ),
    ToolName.GET_DECISION.value: ToolSpec(
        name="get_decision",
        summary="Get a single recorded decision by ID.",
        effect=_derive_effect("get_decision"),
        arguments=("decision_id",),
        required=("decision_id",),
        returns="The Decision, or an error string if not found.",
        stage="6",
    ),
    ToolName.LIST_DECISIONS.value: ToolSpec(
        name="list_decisions",
        summary="List a job's decision history, oldest first.",
        effect=_derive_effect("list_decisions"),
        arguments=("job_id", "limit", "offset"),
        required=("job_id",),
        returns="An ordered list of Decisions, including superseded ones.",
        stage="6",
    ),
    ToolName.REVIEW_DECISION.value: ToolSpec(
        name="review_decision",
        summary=(
            "Re-examine a past decision against today's numbers. Each chosen "
            "outcome is improved, degraded, no change, no evidence, or orphaned."
        ),
        effect=_derive_effect("review_decision"),
        arguments=("decision_id", "today"),
        required=("decision_id", "today"),
        returns=(
            "The review: days elapsed and, per chosen outcome, its state. A "
            "missing measurement is 'no evidence', never 'no change'."
        ),
        stage="6",
    ),
    ToolName.GET_OUTCOME_INTERVAL.value: ToolSpec(
        name="get_outcome_interval",
        summary="The stored band and its provenance for an Outcome, or a no-band result.",
        effect=_derive_effect("get_outcome_interval"),
        arguments=("outcome_id",),
        required=("outcome_id",),
        returns="The band's bounds, sample, seed, confidence, method, computed-at and staleness.",
        stage="4",
    ),
    ToolName.GET_OUTCOME_INPUTS.value: ToolSpec(
        name="get_outcome_inputs",
        summary="The paired survey inputs a stored band was reproduced from, or a no-inputs result.",
        effect=_derive_effect("get_outcome_inputs"),
        arguments=("outcome_id",),
        required=("outcome_id",),
        returns="The de-identified paired inputs and their versioned input ref, or null.",
        stage="4",
    ),
    ToolName.IMPORT_SURVEY.value: ToolSpec(
        name="import_survey",
        summary="Land a survey's per-outcome means, sample and band on matching Outcomes.",
        effect=_derive_effect("import_survey"),
        arguments=("rows",),
        required=("rows",),
        returns="The updated Outcomes keyed by id.",
        stage="4",
    ),
    ToolName.GET_SURVEY_IMPORT_PLAN.value: ToolSpec(
        name="get_survey_import_plan",
        summary="Plan a survey import without writing: every row's fate and line number.",
        effect=_derive_effect("get_survey_import_plan"),
        arguments=("rows", "confirmed_matches"),
        required=("rows",),
        returns="Per-row accepted/unmatched/ambiguous/invalid reports with line numbers.",
        stage="4",
    ),
    ToolName.COMMIT_SURVEY_IMPORT.value: ToolSpec(
        name="commit_survey_import",
        summary="Write a survey import only when every row resolves; otherwise refuse.",
        effect=ToolEffect.WRITE,
        arguments=("rows", "confirmed_matches"),
        required=("rows",),
        returns="The updated Outcomes keyed by id, or a refusal naming the unresolved rows.",
        stage="4",
    ),
    ToolName.RANK_OUTCOMES.value: ToolSpec(
        name="rank_outcomes",
        summary="Rank a Job's Outcomes by evidence strength into measured/thin/none sections.",
        effect=_derive_effect("rank_outcomes"),
        arguments=("job_id",),
        required=("job_id",),
        returns="The measured/thin/none sections with per-outcome score, band, sample and method.",
        stage="4",
    ),
    ToolName.RENDER_MEMO.value: ToolSpec(
        name="render_memo",
        summary=(
            "Assemble the decision memo from what is already recorded: the "
            "decision, why now, the evidence with citations, the rejected "
            "options, the value, the success criteria and bet, and the holes."
        ),
        effect=ToolEffect.READ,
        arguments=("decision_id",),
        required=("decision_id",),
        returns=(
            "The rendered memo markdown. A missing section is omitted with a "
            "one-line reason; no number is invented and none is rendered as zero."
        ),
        stage="6",
    ),
    ToolName.RENDER_STAKEHOLDER_MESSAGE.value: ToolSpec(
        name="render_stakeholder_message",
        summary=(
            "Cut a decision's memo to a short, pasteable stakeholder message "
            "within a channel's word budget: what we found, what we are doing, "
            "what it is worth, the largest unknown, and a link."
        ),
        effect=ToolEffect.READ,
        arguments=("decision_id", "channel", "link"),
        required=("decision_id",),
        returns=(
            "The message body and word count. The largest unknown is never "
            "dropped; a budget that cannot fit it fails rather than omitting it."
        ),
        stage="6",
    ),
    ToolName.GET_OUTCOME_HISTORY.value: ToolSpec(
        name="get_outcome_history",
        summary="Every recorded score snapshot for an outcome, oldest first.",
        effect=_derive_effect("get_outcome_history"),
        arguments=("outcome_id",),
        required=("outcome_id",),
        returns="The snapshots in chronological order; empty when nothing is recorded.",
        stage="6",
    ),
    ToolName.GET_OUTCOME_DELTA.value: ToolSpec(
        name="get_outcome_delta",
        summary=(
            "The signed change for an outcome between the nearest snapshot at or "
            "before 'since' (or the earliest) and the latest."
        ),
        effect=_derive_effect("get_outcome_delta"),
        arguments=("outcome_id", "since"),
        required=("outcome_id",),
        returns=(
            "Signed importance, satisfaction and opportunity deltas plus a "
            "direction. A metric nobody measured is null, never 0."
        ),
        stage="6",
    ),
    ToolName.RECORD_BET.value: ToolSpec(
        name="record_bet",
        summary=(
            "Record a bet: a hypothesis with a baseline captured at creation, a "
            "target, and a date to look at the number."
        ),
        effect=_derive_effect("record_bet"),
        arguments=(
            "decision_id",
            "outcome_id",
            "hypothesis",
            "target",
            "measure_by",
            "baseline",
        ),
        required=("decision_id", "outcome_id", "hypothesis", "target", "measure_by"),
        returns="The created Bet, with its baseline stored rather than recomputed.",
        stage="6",
    ),
    ToolName.GET_BET.value: ToolSpec(
        name="get_bet",
        summary="Get a single bet by ID.",
        effect=_derive_effect("get_bet"),
        arguments=("bet_id",),
        required=("bet_id",),
        returns="The Bet, or an error string if not found.",
        stage="6",
    ),
    ToolName.LIST_BETS.value: ToolSpec(
        name="list_bets",
        summary="List bets, filtered by job or decision.",
        effect=_derive_effect("list_bets"),
        arguments=("job_id", "decision_id", "limit", "offset"),
        required=(),
        returns="The bets in creation order.",
        stage="6",
    ),
    ToolName.ADVANCE_BET.value: ToolSpec(
        name="advance_bet",
        summary=(
            "Move a bet to a new status. planned -> running -> measured, or "
            "planned -> abandoned. A bet cannot move to running without at least "
            "one committed disproof condition; an illegal transition is refused "
            "and names the legal ones."
        ),
        effect=_derive_effect("advance_bet"),
        arguments=("bet_id", "status", "at"),
        required=("bet_id", "status"),
        returns="The updated Bet.",
        stage="6",
    ),
    ToolName.ADD_DISPROOF.value: ToolSpec(
        name="add_disproof",
        summary="Commit a typed disproof condition before a bet runs.",
        effect=_derive_effect("add_disproof"),
        arguments=("bet_id", "metric", "operator", "threshold", "by_date", "rationale", "index"),
        required=("bet_id", "metric", "operator", "threshold", "by_date", "rationale"),
        returns="The Bet with its committed disproof conditions.",
        stage="6",
    ),
    ToolName.REMOVE_DISPROOF.value: ToolSpec(
        name="remove_disproof",
        summary="Remove a disproof condition from a bet that is not yet measured.",
        effect=_derive_effect("remove_disproof"),
        arguments=("bet_id", "index"),
        required=("bet_id", "index"),
        returns="The Bet with its remaining disproof conditions.",
        stage="6",
    ),
    ToolName.EVALUATE_DISPROOF.value: ToolSpec(
        name="evaluate_disproof",
        summary="Judge each committed disproof condition: disproved, holding or no_data.",
        effect=ToolEffect.READ,
        arguments=("bet_id",),
        required=("bet_id",),
        returns="One verdict per condition; no_data stays distinct from holding.",
        stage="6",
    ),
    ToolName.MEASURE_BET.value: ToolSpec(
        name="measure_bet",
        summary=(
            "Measure a recorded bet against its stored baseline and target, and "
            "include one verdict per committed disproof condition."
        ),
        effect=ToolEffect.READ,
        arguments=("bet_id",),
        required=("bet_id",),
        returns="The measurement result and the per-condition disproof verdicts.",
        stage="6",
    ),
    ToolName.ADD_SEGMENT.value: ToolSpec(
        name="add_segment",
        summary=(
            "Create a segment: a named group of a job's outcomes defined by the "
            "outcomes it cares about. No demographic fields exist, by design."
        ),
        effect=_derive_effect("add_segment"),
        arguments=("job_id", "name", "criterion", "outcome_ids", "notes", "origin"),
        required=("job_id", "name", "criterion", "outcome_ids"),
        returns=(
            "The created Segment. A member that is missing or belongs to another "
            "job is refused before any write."
        ),
        stage="6",
    ),
    ToolName.GET_SEGMENT.value: ToolSpec(
        name="get_segment",
        summary="Get a single segment by ID.",
        effect=_derive_effect("get_segment"),
        arguments=("segment_id",),
        required=("segment_id",),
        returns="The Segment, or an error string if not found.",
        stage="6",
    ),
    ToolName.LIST_SEGMENTS.value: ToolSpec(
        name="list_segments",
        summary="List segments, optionally filtered by job.",
        effect=_derive_effect("list_segments"),
        arguments=("job_id", "limit", "offset"),
        required=(),
        returns="The segments in creation order.",
        stage="6",
    ),
    ToolName.DELETE_SEGMENT.value: ToolSpec(
        name="delete_segment",
        summary=(
            "Delete a segment. Outcomes are never touched — only the lens on them is removed."
        ),
        effect=_derive_effect("delete_segment"),
        arguments=("segment_id",),
        required=("segment_id",),
        returns="Nothing on success; an error string if not found.",
        stage="6",
    ),
    ToolName.SUGGEST_SEGMENTS.value: ToolSpec(
        name="suggest_segments",
        summary=(
            "Propose segment candidates from the scores: deterministic groups over "
            "band and importance decile. Persists nothing."
        ),
        effect=_derive_effect("suggest_segments"),
        arguments=("job_id",),
        required=("job_id",),
        returns=(
            "The candidates with their member outcomes and a stable fingerprint, "
            "or a reason no group clears the bar. Writes nothing."
        ),
        stage="6",
    ),
    ToolName.ACCEPT_SEGMENT_CANDIDATE.value: ToolSpec(
        name="accept_segment_candidate",
        summary=(
            "Accept a suggested candidate into a segment, matched by its stable "
            "fingerprint. A stale fingerprint is refused; a repeat accept is "
            "idempotent."
        ),
        effect=_derive_effect("accept_segment_candidate"),
        arguments=("job_id", "fingerprint", "name", "criterion"),
        required=("job_id", "fingerprint"),
        returns="The created (or already-created) Segment.",
        stage="6",
    ),
    ToolName.GET_SEGMENT_PROFILE.value: ToolSpec(
        name="get_segment_profile",
        summary=(
            "Read a segment's servability: counts and the top underserved and "
            "overserved outcomes, kept separate. A ratio of nothing is null, "
            "never 0."
        ),
        effect=_derive_effect("get_segment_profile"),
        arguments=("segment_id",),
        required=("segment_id",),
        returns="The segment profile, including any missing members as gaps.",
        stage="6",
    ),
    ToolName.CHOOSE_STRATEGY.value: ToolSpec(
        name="choose_strategy",
        summary=(
            "Record a strategy for a segment. Each kind has a guardrail that names "
            "the missing condition; new-market is refused while alternatives "
            "evidence is absent."
        ),
        effect=_derive_effect("choose_strategy"),
        arguments=(
            "segment_id",
            "kind",
            "rationale",
            "expected_effect",
            "chosen_at",
            "rejected",
        ),
        required=("segment_id", "kind", "rationale", "expected_effect"),
        returns="The recorded Strategy, or an error naming the unmet condition.",
        stage="6",
    ),
    ToolName.GET_STRATEGY.value: ToolSpec(
        name="get_strategy",
        summary="Get a single strategy by ID, or the most recently recorded one.",
        effect=_derive_effect("get_strategy"),
        arguments=("strategy_id",),
        required=(),
        returns="The Strategy, or null if none was recorded.",
        stage="6",
    ),
    ToolName.LIST_STRATEGIES.value: ToolSpec(
        name="list_strategies",
        summary="List strategies, optionally filtered by segment.",
        effect=_derive_effect("list_strategies"),
        arguments=("segment_id", "limit", "offset"),
        required=(),
        returns="The strategies in creation order.",
        stage="6",
    ),
    ToolName.GET_ODI_SCHEMA.value: ToolSpec(
        name="get_odi_schema",
        summary="Get the canonical JSON schema for all ODI entities.",
        effect=_derive_effect("get_odi_schema"),
        arguments=(),
        returns="The full JSON schema object.",
    ),
    ToolName.COMPUTE_OPPORTUNITY.value: ToolSpec(
        name="compute_opportunity",
        summary="Compute an ODI opportunity score from importance and satisfaction.",
        effect=ToolEffect.READ,
        arguments=("importance", "satisfaction"),
        required=("importance", "satisfaction"),
        returns="The opportunity score as a float.",
        stage="4",
    ),
    ToolName.EXPLAIN_OPPORTUNITY.value: ToolSpec(
        name="explain_opportunity",
        summary="Explain how an ODI opportunity score is computed.",
        effect=ToolEffect.READ,
        arguments=("importance", "satisfaction"),
        required=("importance", "satisfaction"),
        returns="Explanation dict.",
        stage="4",
    ),
    ToolName.GET_FRAMEWORK_GUIDELINES.value: ToolSpec(
        name="get_odi_framework_guidelines",
        summary="Get the stage-by-stage ODI framework guide.",
        effect=_derive_effect("get_odi_framework_guidelines"),
        arguments=(),
        returns="The guidelines text.",
    ),
    ToolName.GET_CAPABILITIES.value: ToolSpec(
        name="get_capabilities",
        summary="Get a human-readable list of all available tools.",
        effect=_derive_effect("get_capabilities"),
        arguments=(),
        returns="A grouped summary of every tool.",
    ),
    ToolName.GET_CAPABILITIES_MANIFEST.value: ToolSpec(
        name="get_capabilities_manifest",
        summary="Get a machine-readable manifest of all tools.",
        effect=_derive_effect("get_capabilities_manifest"),
        arguments=(),
        returns="The full tool manifest JSON.",
    ),
    ToolName.ACCEPT_CANDIDATE.value: ToolSpec(
        name="accept_candidate",
        summary="Accept a proposed outcome, creating exactly one Outcome.",
        effect=_derive_effect("accept_candidate"),
        arguments=("candidate_id", "statement", "importance", "satisfaction", "step_id"),
        required=("candidate_id", "importance", "satisfaction"),
        returns="The created Outcome.",
        stage="2",
    ),
    ToolName.REJECT_CANDIDATE.value: ToolSpec(
        name="reject_candidate",
        summary="Reject a proposed outcome; a non-empty reason is required and kept.",
        effect=_derive_effect("reject_candidate"),
        arguments=("candidate_id", "reason"),
        required=("candidate_id", "reason"),
        returns="The rejected candidate.",
        stage="2",
    ),
    ToolName.MERGE_CANDIDATE.value: ToolSpec(
        name="merge_candidate",
        summary="Fold a proposed outcome into an existing Outcome; creates none.",
        effect=_derive_effect("merge_candidate"),
        arguments=("candidate_id", "merged_into"),
        required=("candidate_id", "merged_into"),
        returns="The merged candidate.",
        stage="2",
    ),
    ToolName.SUGGEST_DUPLICATE_CANDIDATES.value: ToolSpec(
        name="suggest_duplicate_candidates",
        summary="Suggest groups of proposed candidates that look like the same need. Read-only.",
        effect=_derive_effect("suggest_duplicate_candidates"),
        arguments=("interview_id", "threshold"),
        returns="A JSON object with duplicate candidate id groups.",
        stage="2",
    ),
    ToolName.MERGE_CANDIDATES.value: ToolSpec(
        name="merge_candidates",
        summary="Absorb proposed candidates' quotes as evidence on one accepted outcome.",
        effect=_derive_effect("merge_candidates"),
        arguments=("target_id", "merged_ids"),
        required=("target_id", "merged_ids"),
        returns="The outcome, the new Evidence rows, and the merged candidates.",
        stage="2",
    ),
    ToolName.SCORE_OUTCOME.value: ToolSpec(
        name="get_outcome_score",
        summary="Read an outcome's scores as a sample, with its sample size.",
        effect=ToolEffect.READ,
        arguments=("outcome_id",),
        required=("outcome_id",),
        returns="The score sample for the outcome.",
        stage="4",
    ),
    ToolName.RENDER_BRIEF.value: ToolSpec(
        name="get_brief",
        summary="Render the brief for a subject, each figure carrying its basis.",
        effect=ToolEffect.READ,
        arguments=("subject_id",),
        required=("subject_id",),
        returns="The brief document for the subject.",
        stage=None,
    ),
    ToolName.TRACK_BET.value: ToolSpec(
        name="track_bet",
        summary="Track a bet under a decision, with the metric that would move.",
        effect=_derive_effect("track_bet"),
        arguments=("decision_id", "statement", "metric"),
        required=("decision_id", "statement", "metric"),
        returns="The tracked bet.",
        stage=None,
    ),
    ToolName.GET_MEASUREMENT.value: ToolSpec(
        name="get_measurement",
        summary="Read what a bet measured; an unmeasured bet reports nothing yet.",
        effect=ToolEffect.READ,
        arguments=("bet_id",),
        required=("bet_id",),
        returns="The measurement for the bet.",
        stage=None,
    ),
    ToolName.GET_HEALTH.value: ToolSpec(
        name="get_health",
        summary="Check that the ODI store is reachable.",
        effect=_derive_effect("get_health"),
        arguments=(),
        returns='{"status": "ok", "store": "accessible"} or a degraded status.',
    ),
    ToolName.LIST_SIGNALS.value: ToolSpec(
        name="list_signals",
        summary="List signals the store recorded — real changes worth attention.",
        effect=_derive_effect("list_signals"),
        arguments=("unread_only", "limit", "subject_kind", "subject_ids"),
        returns="A list of Signals, newest first.",
    ),
    ToolName.MARK_SIGNAL_READ.value: ToolSpec(
        name="mark_signal_read",
        summary="Mark a signal as read so it stops counting toward the unread badge.",
        effect=_derive_effect("mark_signal_read"),
        arguments=("signal_id",),
        required=("signal_id",),
        returns="The updated Signal.",
    ),
    ToolName.DISMISS_SIGNAL.value: ToolSpec(
        name="dismiss_signal",
        summary="Dismiss a signal; it stays recorded but leaves the feed.",
        effect=_derive_effect("dismiss_signal"),
        arguments=("signal_id",),
        required=("signal_id",),
        returns="The updated Signal.",
    ),
    ToolName.SCHEDULE_WORK.value: ToolSpec(
        name="schedule_work",
        summary="Schedule agent work with a cron or one-shot expression.",
        effect=_derive_effect("schedule_work"),
        arguments=("name", "schedule_expression", "agent_id", "trigger_type", "payload", "job_id"),
        required=("name", "schedule_expression"),
        returns="The created scheduled work item.",
    ),
    ToolName.GET_SCHEDULED_WORK.value: ToolSpec(
        name="get_scheduled_work",
        summary="Get a scheduled work item by ID.",
        effect=_derive_effect("get_scheduled_work"),
        arguments=("work_id",),
        required=("work_id",),
        returns="The scheduled work item, or an error string if not found.",
    ),
    ToolName.LIST_SCHEDULED_WORK.value: ToolSpec(
        name="list_scheduled_work",
        summary="List scheduled work, optionally filtered by Job or status.",
        effect=_derive_effect("list_scheduled_work"),
        arguments=("job_id", "status"),
        returns="A list of scheduled work items.",
    ),
    ToolName.CANCEL_SCHEDULED_WORK.value: ToolSpec(
        name="cancel_scheduled_work",
        summary="Cancel a scheduled work item.",
        effect=_derive_effect("cancel_scheduled_work"),
        arguments=("work_id",),
        required=("work_id",),
        returns="The cancelled scheduled work item.",
    ),
    ToolName.TRIGGER_SCHEDULED_WORK.value: ToolSpec(
        name="trigger_scheduled_work",
        summary="Dispatch a scheduled work item immediately.",
        effect=_derive_effect("trigger_scheduled_work"),
        arguments=("work_id",),
        required=("work_id",),
        returns="The dispatched scheduled work item.",
    ),
    ToolName.SEGMENT_MARKET.value: ToolSpec(
        name="segment_market",
        summary="Cluster the scored outcomes into outcome-based segments.",
        effect=_derive_effect("segment_market"),
        arguments=("job_id", "people"),
        returns="The segments the outcomes clustered into, with verdict and confidence.",
        stage="5",
    ),
    ToolName.GET_SEGMENTS.value: ToolSpec(
        name="get_segments",
        summary="List the segments the market was divided into.",
        effect=_derive_effect("get_segments"),
        arguments=("job_id",),
        returns="A list of Segments. Empty until segment_market has run.",
        stage="5",
    ),
    ToolName.PROPOSE_STRATEGY.value: ToolSpec(
        name="propose_strategy",
        summary="Recommend the one innovation path the segments support.",
        effect=_derive_effect("propose_strategy"),
        arguments=("job_id",),
        returns="The Strategy, including every path it beat and why.",
        stage="6",
    ),
    ToolName.PROPOSE_OUTCOME.value: ToolSpec(
        name="propose_outcome",
        summary="Propose a desired outcome mined from an evidence record.",
        effect=_derive_effect("propose_outcome"),
        arguments=("evidence_id",),
        required=("evidence_id",),
        returns="An OutcomeProposal ready for human approval.",
        stage="2",
    ),
    ToolName.LIST_PROPOSALS.value: ToolSpec(
        name="list_proposals",
        summary="List outcome proposals, optionally filtered by status.",
        effect=_derive_effect("list_proposals"),
        arguments=("status",),
        returns="A list of OutcomeProposals.",
        stage="2",
    ),
    ToolName.APPROVE_PROPOSAL.value: ToolSpec(
        name="approve_proposal",
        summary="Approve a proposal and write it as an Outcome.",
        effect=_derive_effect("approve_proposal"),
        arguments=("proposal_id", "statement", "importance", "satisfaction"),
        required=("proposal_id",),
        returns="The created Outcome.",
        stage="2",
    ),
    ToolName.REJECT_PROPOSAL.value: ToolSpec(
        name="reject_proposal",
        summary="Reject a proposal; nothing is written to the ODI store.",
        effect=_derive_effect("reject_proposal"),
        arguments=("proposal_id",),
        required=("proposal_id",),
        returns="The rejected OutcomeProposal.",
        stage="2",
    ),
    ToolName.LINK_OUTCOME.value: ToolSpec(
        name="link_outcome",
        summary="Link an Outcome to the V2MOM method or measure it advances.",
        effect=_derive_effect("link_outcome"),
        arguments=("outcome_id", "field", "text"),
        required=("outcome_id", "field", "text"),
        returns="The updated Outcome, or a refusal naming the objectives that do exist.",
        stage="6",
    ),
    ToolName.UNLINK_OUTCOME.value: ToolSpec(
        name="unlink_outcome",
        summary="Remove one V2MOM link from an Outcome.",
        effect=_derive_effect("unlink_outcome"),
        arguments=("outcome_id", "field", "key"),
        required=("outcome_id", "field", "key"),
        returns="The updated Outcome.",
        stage="6",
    ),
    ToolName.GET_OUTCOME_ALIGNMENTS.value: ToolSpec(
        name="get_outcome_alignments",
        summary="List the V2MOM links recorded on Outcomes.",
        effect=_derive_effect("get_outcome_alignments"),
        arguments=("outcome_id",),
        returns="A list of links, each naming the outcome, field, key, and text.",
        stage="6",
    ),
    ToolName.GET_TRACEABILITY_REPORT.value: ToolSpec(
        name="get_traceability_report",
        summary="Report orphans, unfunded objectives, and links the vision dropped.",
        effect=_derive_effect("get_traceability_report"),
        arguments=(),
        returns="The orphans, unfunded, and drift lists, or a note that no objectives exist.",
        stage="6",
    ),
    ToolName.OPEN_STUDY.value: ToolSpec(
        name="open_study",
        summary="Open a named study pass over a Job at a given wave number.",
        effect=_derive_effect("open_study"),
        arguments=("job_id", "name", "wave", "method_notes"),
        required=("job_id", "name", "wave"),
        returns="The created Study, opened as planned.",
    ),
    ToolName.LIST_STUDIES.value: ToolSpec(
        name="list_studies",
        summary="List the studies opened for a Job.",
        effect=_derive_effect("list_studies"),
        arguments=("job_id",),
        returns="A list of Studies. Empty until a study has been opened.",
    ),
    ToolName.LIST_STUDY_USAGE.value: ToolSpec(
        name="list_study_usage",
        summary="List the recorded model runs for one study wave, with their totals.",
        effect=_derive_effect("list_study_usage"),
        arguments=("study_id",),
        required=("study_id",),
        returns=(
            "The wave's recorded runs and their totals. Empty when no run reported "
            "usage; a missing total means not recorded, never zero."
        ),
    ),
    ToolName.LINKS_ADD.value: ToolSpec(
        name="links_add",
        summary="Create a typed link between two agentic-odi entities.",
        effect=_derive_effect("links_add"),
        arguments=(
            "source_type",
            "source_id",
            "target_type",
            "target_id",
            "relationship_type",
            "external_system",
            "external_id",
            "preview",
        ),
        required=("source_type", "source_id", "target_type", "target_id", "relationship_type"),
        returns="The created Link record.",
    ),
    ToolName.LINKS_LIST.value: ToolSpec(
        name="links_list",
        summary="List links, optionally filtered by source/target entity and relationship type.",
        # A ``links_*`` name is not self-describing: the prefix rule would derive
        # WRITE, but listing links is a pure read and must pass the consent gate.
        effect=ToolEffect.READ,
        arguments=(
            "source_type",
            "source_id",
            "target_type",
            "target_id",
            "relationship_type",
            "limit",
            "offset",
        ),
        returns="A list of Link records.",
    ),
    ToolName.LINKS_REMOVE.value: ToolSpec(
        name="links_remove",
        summary="Remove a link by ID.",
        effect=_derive_effect("links_remove"),
        arguments=("link_id",),
        required=("link_id",),
        returns="True if the link was removed, False if not found.",
    ),
    ToolName.LINKS_TRAVERSE.value: ToolSpec(
        name="links_traverse",
        summary=(
            "List the links touching one entity, naming the other endpoint on every row. "
            "One hop, no traversal beyond it."
        ),
        # A ``links_*`` name derives WRITE from the prefix rule, but traversal
        # only reads the graph, so it passes the consent gate like ``links_list``.
        effect=ToolEffect.READ,
        arguments=(
            "source_type",
            "source_id",
            "relationship_type",
            "direction",
            "limit",
        ),
        required=("source_type", "source_id"),
        returns=(
            "A list of rows naming the other endpoint: entity_type, entity_id, "
            "relationship_type, direction (outgoing | incoming), and preview when "
            "the stored link carries one. Newest first, then id."
        ),
    ),
    ToolName.LINKS_SUGGEST.value: ToolSpec(
        name="links_suggest",
        summary=(
            "Propose the most likely typed links for one entity, ranked by a "
            "deterministic lexical score with a human-readable reason. Read-only: "
            "it proposes, it never writes a link."
        ),
        effect=ToolEffect.READ,
        arguments=(
            "source_type",
            "source_id",
            "relationship_type",
            "max_suggestions",
        ),
        required=("source_type", "source_id"),
        returns=(
            "A JSON array of {target_type, target_id, relationship_type, "
            "confidence, reason}. Pairs already linked in either direction are "
            "excluded, and nothing below confidence 0.35 is returned."
        ),
    ),
    ToolName.ADD_THEME.value: ToolSpec(
        name="add_theme",
        summary="Name a group of related desired outcomes, optionally under a parent theme.",
        effect=_derive_effect("add_theme"),
        arguments=("name", "job_id", "parent_id", "description", "ordinal"),
        required=("name",),
        returns="The created Theme.",
        stage="2",
    ),
    ToolName.RENAME_THEME.value: ToolSpec(
        name="rename_theme",
        summary="Rename a theme, edit its description or ordinal, or move it under another parent.",
        effect=_derive_effect("rename_theme"),
        arguments=("theme_id", "name", "description", "ordinal", "parent_id"),
        required=("theme_id",),
        returns="The updated Theme.",
        stage="2",
    ),
    ToolName.DELETE_THEME.value: ToolSpec(
        name="delete_theme",
        summary="Delete a theme; its children move up and outcomes keep their other memberships.",
        effect=_derive_effect("delete_theme"),
        arguments=("theme_id",),
        required=("theme_id",),
        returns="The deleted theme id, its name, and the children it reparented.",
        stage="2",
    ),
    ToolName.LIST_THEMES.value: ToolSpec(
        name="list_themes",
        summary="List themes for a job, plus workspace themes that span jobs.",
        effect=_derive_effect("list_themes"),
        arguments=("job_id",),
        returns="A list of Themes.",
        stage="2",
    ),
    ToolName.GET_THEME_ROLLUP.value: ToolSpec(
        name="get_theme_rollup",
        summary="Count what a theme and the themes filed under it hold, as one set of outcomes.",
        effect=_derive_effect("get_theme_rollup"),
        arguments=("theme_id",),
        required=("theme_id",),
        returns=(
            "The rollup: theme_id, name, parent_id, outcomes, measured, top_opportunity and "
            "top_statement. The two top fields are null when nothing in the branch is scored, "
            "never a zero."
        ),
        stage="2",
    ),
    ToolName.LIST_THEME_ROLLUPS.value: ToolSpec(
        name="list_theme_rollups",
        summary="Roll up every theme in scope, each parent before the themes under it.",
        effect=_derive_effect("list_theme_rollups"),
        arguments=("job_id",),
        returns="A list of rollups in tree order, one per theme, with the same fields as one read.",
        stage="2",
    ),
    ToolName.ASSIGN_THEME.value: ToolSpec(
        name="assign_theme",
        summary="File outcomes under a theme; the whole call is refused if any outcome is unknown.",
        effect=_derive_effect("assign_theme"),
        arguments=("outcome_ids", "theme_id"),
        required=("outcome_ids", "theme_id"),
        returns="The updated Outcomes.",
        stage="2",
    ),
    ToolName.UNASSIGN_THEME.value: ToolSpec(
        name="unassign_theme",
        summary="Remove a theme from outcomes; their other memberships stay.",
        effect=_derive_effect("unassign_theme"),
        arguments=("outcome_ids", "theme_id"),
        required=("outcome_ids", "theme_id"),
        returns="The updated Outcomes.",
        stage="2",
    ),
    ToolName.SEARCH_OUTCOMES.value: ToolSpec(
        name="search_outcomes",
        summary=(
            "Narrow the outcome library by text, stage, theme, confidence, and score band; "
            "include_children widens each selected theme to the themes under it."
        ),
        #: A search writes nothing; the read effect must be stated because no
        #: get_/list_ prefix would infer it, same as evaluate_outcome.
        effect=ToolEffect.READ,
        arguments=(
            "text",
            "stage",
            "theme_ids",
            "confidence",
            "tags",
            "min_score",
            "max_score",
            "job_id",
            "sort",
            "include_children",
            "limit",
            "offset",
        ),
        returns=(
            "Items, the pre-pagination total, and facet counts for the current filters. The "
            "theme facet stays each theme's own counts, so a subtree search and its facet answer "
            "two different questions on purpose."
        ),
        stage="2",
    ),
}

TOOL_NAMES: tuple[str, ...] = tuple(TOOL_SPECS)

_STAGE_NAMES: dict[str | None, str] = {
    "1": "Stage 1: Define Intent (Job-to-be-Done)",
    "2": "Stage 2: Capture Desired Outcomes",
    "3": "Stage 3: Build the Job Map",
    "4": "Stage 4: Calculate Opportunity Scores",
    "5": "Stage 5: Segment by Underserved Outcomes",
    "6": "Stage 6: Formulate the Innovation Strategy",
    None: "Supporting Tools",
}


class ResourceName(str, Enum):
    """Identifiers for the read-only ``odi://`` resource surface."""

    SCHEMA = "schema"
    CAPABILITIES = "capabilities"
    FRAMEWORK = "framework"
    LANDSCAPE = "landscape"
    VISION = "vision"
    JOB = "job"
    JOB_LANDSCAPE = "job_landscape"
    OUTCOME = "outcome"
    EVIDENCE = "evidence"
    EVIDENCE_LIST = "evidence_list"


@dataclass(frozen=True)
class ResourceSpec:
    """Metadata for one MCP resource: its URI template, summary, MIME type,
    arguments, required subset, and whether the body is paged."""

    name: str
    uri: str
    summary: str
    mime_type: str
    arguments: tuple[str, ...] = field(default_factory=tuple)
    required: tuple[str, ...] = field(default_factory=tuple)
    paginated: bool = False


RESOURCE_SPECS: dict[str, ResourceSpec] = {
    ResourceName.SCHEMA.value: ResourceSpec(
        name="schema",
        uri="odi://schema",
        summary="The canonical JSON schema for every ODI entity.",
        mime_type="application/schema+json",
    ),
    ResourceName.CAPABILITIES.value: ResourceSpec(
        name="capabilities",
        uri="odi://capabilities",
        summary="The generated manifest of the MCP tool surface.",
        mime_type="application/json",
    ),
    ResourceName.FRAMEWORK.value: ResourceSpec(
        name="framework",
        uri="odi://framework",
        summary="The ODI framework guidelines as Markdown.",
        mime_type="text/markdown",
    ),
    ResourceName.LANDSCAPE.value: ResourceSpec(
        name="landscape",
        uri="odi://landscape",
        summary="Every job and its ranked outcomes, capped at 100 per job, with whole-store counts.",
        mime_type="application/json",
    ),
    ResourceName.VISION.value: ResourceSpec(
        name="vision",
        uri="odi://vision",
        summary="The Studio brief. Not stored on the MCP server yet, so it raises.",
        mime_type="application/json",
    ),
    ResourceName.JOB.value: ResourceSpec(
        name="job",
        uri="odi://jobs/{job_id}",
        summary="One Job-to-be-Done by id.",
        mime_type="application/json",
        arguments=("job_id",),
        required=("job_id",),
    ),
    ResourceName.JOB_LANDSCAPE.value: ResourceSpec(
        name="job_landscape",
        uri="odi://jobs/{job_id}/landscape",
        summary="One job's outcomes, ranked, capped at 100, with whole-store counts.",
        mime_type="application/json",
        arguments=("job_id",),
        required=("job_id",),
    ),
    ResourceName.OUTCOME.value: ResourceSpec(
        name="outcome",
        uri="odi://outcomes/{outcome_id}",
        summary="One desired outcome by id.",
        mime_type="application/json",
        arguments=("outcome_id",),
        required=("outcome_id",),
    ),
    ResourceName.EVIDENCE.value: ResourceSpec(
        name="evidence",
        uri="odi://evidence/{evidence_id}",
        summary="One captured evidence record by id.",
        mime_type="application/json",
        arguments=("evidence_id",),
        required=("evidence_id",),
    ),
    ResourceName.EVIDENCE_LIST.value: ResourceSpec(
        name="evidence_list",
        uri="odi://evidence{?job_id,outcome_id,limit,offset}",
        summary="Evidence records, filtered and paged.",
        mime_type="application/json",
        arguments=("job_id", "outcome_id", "limit", "offset"),
        paginated=True,
    ),
}


_EFFECT_ORDER: tuple[ToolEffect, ...] = (
    ToolEffect.READ,
    ToolEffect.WRITE,
    ToolEffect.DESTRUCTIVE,
)

_STAGE_ORDER: tuple[str | None, ...] = ("1", "2", "3", "4", "5", "6", None)


def capability_manifest() -> dict:
    """A complete, generated description of the tool surface.

    Every tool in :data:`TOOL_SPECS` appears exactly once.
    """
    return {
        "tools": [
            {
                "name": spec.name,
                "summary": spec.summary,
                "effect": spec.effect.value,
                "arguments": spec.arguments,
                "required": spec.required,
                "returns": spec.returns,
                "stage": spec.stage,
            }
            for spec in TOOL_SPECS.values()
        ]
    }


def capability_summary() -> str:
    """The human-readable rendering, used by ``get_capabilities``.

    Groups tools by effect, then by ODI stage. Names every tool; generated,
    not hand-written.
    """
    by_effect: dict[ToolEffect, dict[str | None, list[ToolSpec]]] = defaultdict(
        lambda: defaultdict(list)
    )
    for spec in TOOL_SPECS.values():
        by_effect[spec.effect][spec.stage].append(spec)

    lines: list[str] = [
        "Here is what I can help you with as your Agentic ODI assistant:",
        "",
    ]

    for effect in _EFFECT_ORDER:
        lines.append(f"## {effect.value.capitalize()} Tools")
        lines.append("")
        for stage in _STAGE_ORDER:
            tools = sorted(by_effect[effect].get(stage, []), key=lambda s: s.name)
            if not tools:
                continue
            lines.append(f"### {_STAGE_NAMES[stage]}")
            lines.append("")
            for spec in tools:
                lines.append(f"- **`{spec.name}`**: {spec.summary}")
            lines.append("")

    return "\n".join(lines)
