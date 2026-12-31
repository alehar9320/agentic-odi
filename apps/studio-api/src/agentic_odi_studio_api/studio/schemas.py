"""Pydantic request/response contracts for the Living Studio sidecar API."""

from __future__ import annotations

from enum import Enum
from typing import TYPE_CHECKING, Annotated, Any, Literal

from agentic_odi_core import BusinessValue, ClaimCheck, CustomerValue
from agentic_odi_core.models import (
    MAX_VALUE_SOURCE,
    BetStatus,
    DecisionConfidence,
    Evidence,
    Interview,
    JobStage,
    ScoreMethod,
    StrategyKind,
    StudyUsage,
    ValueBasis,
    ValueUnit,
)
from agentic_odi_core.models import ObservationCategory as CoreObservationCategory
from agentic_odi_core.models import ObservationStatus as CoreObservationStatus
from agentic_odi_core.settings import missing_env_vars
from pydantic import BaseModel, ConfigDict, Field

if TYPE_CHECKING:
    from agentic_odi_connectors.marketplace import MarketplaceListing


class ChatMessage(BaseModel):
    role: Literal["system", "user", "assistant", "tool"]
    content: str = ""
    #: Stable id for this turn, so a branch survives a reload. Clients that do
    #: not send one are persisted in a linear chain instead.
    id: str | None = None
    parent_id: str | None = None


class McpHealthRequest(BaseModel):
    mcp_url: str


class LlmHealthRequest(BaseModel):
    base_url: str
    api_key: str = ""
    model: str = ""


class LlmHealthResponse(BaseModel):
    healthy: bool
    message: str
    checked_at: str  # ISO 8601 UTC when the probe last ran
    cached: bool  # whether the answer was served from the TTL cache


class SaveConfigRequest(BaseModel):
    """Persist LLM connection settings so the sidecar reads them on restart.

    The same fields the GET /config endpoint returns as ``defaults``.
    """

    base_url: str
    api_key: str = ""
    model_name: str
    mcp_url: str = ""


class ModelListRequest(BaseModel):
    """Which backend to ask for its model ids. The key travels in the body, not
    the query string, so it never lands in a URL or an access log."""

    base_url: str
    api_key: str = ""


class ModelKeyRequest(BaseModel):
    """A model key on its way to the sidecar's write-only store.

    The value travels in the body and is never echoed back: the response to a
    write reports only whether a key is set and when it was set.
    """

    model_config = ConfigDict(extra="forbid")

    value: str = Field(min_length=1)


class ProviderKeyUpdateRequest(BaseModel):
    """Write-only API key update for a named provider."""

    model_config = ConfigDict(extra="forbid")

    value: str = Field(min_length=1)


class ProviderKeyStatusResponse(BaseModel):
    provider_id: str
    configured: bool
    set_at: str | None = None


class CustomProviderConfig(BaseModel):
    base_url: str = ""
    model: str = ""
    label: str = "Custom"


class ModelPreferencesUpdateRequest(BaseModel):
    selection: str | None = None
    provider_priority: list[str] | None = None
    custom_provider: CustomProviderConfig | None = None
    custom_api_key: str | None = None


class CatalogModelItem(BaseModel):
    id: str
    full_id: str
    name: str
    description: str = ""
    is_default: bool = False


class CatalogProviderItem(BaseModel):
    id: str
    label: str
    configured: bool
    key_configured: bool = False
    set_at: str | None = None
    is_local: bool = False
    is_custom: bool = False
    base_url: str = ""
    models: list[CatalogModelItem] = Field(default_factory=list)
    error: str | None = None


class ModelCatalogResponse(BaseModel):
    selection: str
    priority_order: list[str]
    active: dict[str, Any]
    providers: list[CatalogProviderItem]


class AddStepRequest(BaseModel):
    mcp_url: str
    job_id: str
    name: str
    order: int
    stage: JobStage | None = None
    allow_empty_job_map: bool = False


class AddOutcomeRequest(BaseModel):
    mcp_url: str
    job_id: str
    statement: str
    importance: float | None = Field(None, ge=1.0, le=10.0)
    satisfaction: float | None = Field(None, ge=1.0, le=10.0)
    importance_n: int | None = Field(None, ge=1)
    satisfaction_n: int | None = Field(None, ge=1)
    score_method: ScoreMethod = "estimate"
    note: str | None = Field(None, max_length=500)
    #: The step the capture names, so a queued capture keeps that association
    #: when it is replayed after the sidecar returns.
    step_id: str | None = None
    claim_check: ClaimCheck | None = None


class RejectedOptionRequest(BaseModel):
    """One option a decision considered and turned down, with its reason."""

    outcome_id: str = Field(min_length=1)
    reason: str = ""


class RecordDecisionRequest(BaseModel):
    """Record a decision, optionally naming the one it supersedes."""

    mcp_url: str = ""
    job_id: str = Field(min_length=1)
    chosen_outcome_ids: list[str] = Field(min_length=1)
    rationale: str = Field(min_length=1)
    decided_by: str = Field(min_length=1)
    decided_at: str | None = None
    rejected: list[RejectedOptionRequest] = Field(default_factory=list)
    confidence: DecisionConfidence = DecisionConfidence.MEDIUM
    supersedes: str | None = None
    importance: float | None = Field(default=None, ge=1.0, le=10.0)
    satisfaction: float | None = Field(default=None, ge=1.0, le=10.0)
    #: The questions behind the score. Required when either score is set; a
    #: score without it is refused by the MCP tool.
    claim_check: ClaimCheck | None = None


class CreateJobRequest(BaseModel):
    """Create a Job by hand, with or without the model."""

    name: str = Field(min_length=1)
    description: str | None = None
    mcp_url: str = ""


class UpdateJobRequest(BaseModel):
    name: str | None = None
    description: str | None = None
    mcp_url: str = ""


class UpdateStepRequest(BaseModel):
    name: str | None = None
    order: int | None = None
    mcp_url: str = ""


class UpdateOutcomeRequest(BaseModel):
    statement: str | None = None
    importance: float | None = None
    satisfaction: float | None = None
    importance_n: int | None = Field(None, ge=1)
    satisfaction_n: int | None = Field(None, ge=1)
    score_method: ScoreMethod | None = None
    at: str | None = None
    note: str | None = None
    mcp_url: str = ""


class SetOutcomeValueRequest(BaseModel):
    """Record what an opportunity is worth, with its unit and its basis.

    ``estimate=None`` clears the value and its companions. A ``market`` or
    ``pilot`` basis requires a ``source`` — enforced by the model, mirrored here.
    """

    estimate: float | None = Field(None, ge=0.0)
    unit: ValueUnit | None = None
    basis: ValueBasis = "estimate"
    n: int | None = Field(None, ge=1)
    source: str | None = Field(None, max_length=MAX_VALUE_SOURCE)
    mcp_url: str = ""


class ReviewDecisionRequest(BaseModel):
    """Re-examine a past decision against today's numbers."""

    decision_id: str = Field(min_length=1)
    today: str | None = None
    mcp_url: str = ""


class RenderMemoRequest(BaseModel):
    """Assemble the decision memo from what is already recorded."""

    decision_id: str = Field(min_length=1)
    format: Literal["md", "html"] = "md"
    generated_at: str | None = None
    mcp_url: str = ""


class RecordBetRequest(BaseModel):
    """Record a bet: a hypothesis with its baseline captured at creation."""

    mcp_url: str = ""
    decision_id: str = Field(min_length=1)
    outcome_id: str = Field(min_length=1)
    hypothesis: str = Field(min_length=1)
    target: float
    measure_by: str = Field(min_length=1)
    baseline: float | None = None


class AdvanceBetRequest(BaseModel):
    """Advance a bet. The bet is named by the path, so it is not in the body."""

    status: BetStatus
    at: str | None = None
    mcp_url: str = ""


class SegmentOrigin(str, Enum):
    """Where a segment came from: typed by hand, or accepted from a suggestion."""

    MANUAL = "manual"
    CANDIDATE = "candidate"


class AddSegmentRequest(BaseModel):
    """Create a segment from its member outcomes."""

    mcp_url: str = ""
    job_id: str = Field(min_length=1)
    name: str = Field(min_length=1)
    criterion: str = Field(min_length=1)
    outcome_ids: list[str] = Field(min_length=1)
    notes: str | None = None
    origin: SegmentOrigin = SegmentOrigin.MANUAL


class AcceptSegmentCandidateRequest(BaseModel):
    """Accept a suggested candidate, matched by its stable fingerprint."""

    mcp_url: str = ""
    job_id: str = Field(min_length=1)
    fingerprint: str = Field(min_length=1)
    name: str | None = None
    criterion: str | None = None


class ChooseStrategyRequest(BaseModel):
    """Record a strategy for a segment."""

    mcp_url: str = ""
    kind: StrategyKind
    rationale: str = Field(min_length=1)
    expected_effect: str = Field(min_length=1)
    chosen_at: str | None = None
    rejected: list[dict[str, Any]] = Field(
        default_factory=list,
        description='The paths this one beat: [{"kind": "disruptive", "why": "..."}]',
    )


class SignalActionRequest(BaseModel):
    """Body for the read/dismiss signal routes; only the MCP backend needs it."""

    mcp_url: str = ""


class ProposeStrategyRequest(BaseModel):
    """Body for ``POST /api/strategy/propose``.

    ``job_id`` narrows the bet to one job's segments; omitting it asks across the
    whole workspace.
    """

    job_id: str | None = None
    mcp_url: str = ""


class V2MOM(BaseModel):
    """The domain's V2MOM artifact: Vision, Values, Methods, Obstacles, Measures.

    Only ``vision`` is captured today, by the context conversation; the other
    four fields have no input path yet and arrive empty.
    """

    vision: str = ""
    values: list[str] = Field(default_factory=list)
    methods: list[str] = Field(default_factory=list)
    obstacles: list[str] = Field(default_factory=list)
    measures: list[str] = Field(default_factory=list)


class LinkOutcomeRequest(BaseModel):
    """Link an outcome to one V2MOM method or measure.

    ``text`` must match an entry the vision currently holds; unknown text is
    refused rather than guessed.
    """

    field: Literal["method", "measure"]
    text: str = Field(min_length=1)
    mcp_url: str = ""


class TraceabilityReportResponse(BaseModel):
    """The three failures: orphans, unfunded objectives, and drift."""

    objectives_defined: bool
    message: str | None = None
    orphans: list[str] = Field(default_factory=list)
    unfunded: list[dict[str, str]] = Field(default_factory=list)
    drift: list[dict[str, str]] = Field(default_factory=list)
    counts: dict[str, int] = Field(default_factory=dict)


class AddCustomerOutcomeRequest(BaseModel):
    mcp_url: str = ""
    job_id: str
    customer_value: CustomerValue
    business_value: BusinessValue
    step_id: str | None = None


class UpdateCustomerOutcomeRequest(BaseModel):
    """Both values are replaced wholesale — a partial score would be ambiguous."""

    mcp_url: str = ""
    customer_value: CustomerValue | None = None
    business_value: BusinessValue | None = None
    step_id: str | None = None


class ScoreItem(BaseModel):
    """One outcome's scores in a batch pass.

    ``importance`` and ``satisfaction`` are optional so a truly unscored
    outcome — one whose pair is absent, not zero — can be restored to that
    state. ``None`` means "no score", never a hidden default. ``why`` is the
    optional note the scorer leaves with the number; it is not stored on the
    outcome, but the endpoint echoes it back on the item result so a caller can
    correlate a decision with the row that produced it.
    """

    outcome_id: str
    importance: float | None = None
    satisfaction: float | None = None
    why: str | None = None


class ImportInterviewRequest(BaseModel):
    """One transcript handed to the shared importer from the thread.

    The composer already holds the attachment's text, so the route takes text
    plus metadata rather than a multipart upload — a second upload path would
    double the refusal surface. ``filename`` and ``format`` are the metadata the
    shared importer already accepts: the filename drives extension detection and
    names the refusal, and ``format`` overrides detection for an extensionless
    file. ``participant`` and ``role`` map onto the importer's
    ``participant_label`` and ``participant_role``.
    """

    text: str
    title: str = Field(min_length=1)
    participant: str = Field(default="Participant", min_length=1)
    role: str | None = None
    job_id: str | None = None
    filename: str | None = None
    format: str | None = None
    conducted_at: str | None = None
    mcp_url: str = ""


class ImportInterviewResponse(BaseModel):
    """The interview the shared importer created, and its quote count."""

    interview: Interview
    quote_count: int


class DecideCandidateRequest(BaseModel):
    """One reviewer decision on a candidate.

    ``status`` is ``accepted``, ``rejected`` or ``merged``. Accepting requires
    the importance and satisfaction the outcome contract needs; rejecting
    requires a nonblank ``reason``; merging requires the accepted outcome id in
    ``merged_into``. Omitting ``status`` edits the statement only.
    """

    status: Literal["accepted", "rejected", "merged"] | None = None
    statement: str | None = None
    reason: str | None = None
    importance: float | None = Field(default=None, ge=1.0, le=10.0)
    satisfaction: float | None = Field(default=None, ge=1.0, le=10.0)
    step_id: str | None = None
    merged_into: str | None = None
    mcp_url: str = ""


class AddAlternativeRequest(BaseModel):
    mcp_url: str = ""
    job_id: str
    name: str
    kind: str
    notes: str | None = None
    source_kind: str = "manual"


class LinkAlternativeRequest(BaseModel):
    mcp_url: str = ""
    alternative_id: str
    adequacy: float
    usage_n: int | None = None
    note: str | None = None


class StudioBrief(BaseModel):
    """The user's context, captured during first-run onboarding."""

    product_name: str = ""
    product_url: str = ""
    target_user: str = ""
    job_statement: str = ""
    core_problem: str = ""
    v2mom: V2MOM | None = None


class UiCatalogRequest(BaseModel):
    """What the calling client can render. Omitted by non-visual clients."""

    version: int = 1
    components: list[dict[str, Any]] = Field(default_factory=list)


class AttachmentRef(BaseModel):
    """One file the user attached to a turn.

    Nothing is stored server-side: an attachment is part of the message. Text is
    extracted by the client because only the client has the file; images arrive
    as data URLs for backends that accept them.
    """

    name: str = Field(min_length=1, max_length=255)
    content_type: str = "application/octet-stream"
    size: int = Field(default=0, ge=0)
    text: str | None = Field(default=None, max_length=80_000)
    data_url: str | None = Field(default=None, max_length=8_000_000)


class FocusRef(BaseModel):
    """Which record the person is looking at, as a pointer and nothing more.

    The client names the id; only the store has the words. Extra keys are
    rejected so a browser cannot slip its own label into the prompt.
    """

    model_config = ConfigDict(extra="forbid")

    kind: Literal["job", "step", "outcome", "evidence"]
    id: str = Field(min_length=1, max_length=64)


#: Attachments are context, not a corpus: five files, mirroring the slice
#: the chat loop enforces - now bounded at parse time instead of after it.
MAX_ATTACHMENTS = 5

#: A client resends its whole history per turn; bound the parse, not just
#: the use. Generous vs any real conversation, finite vs unbounded input.
MAX_CHAT_MESSAGES = 1000


class ChatRequest(BaseModel):
    base_url: str
    api_key: str = ""
    model: str
    mcp_url: str
    routing_mode: str = "auto"
    model_selection: str | None = None
    messages: list[ChatMessage] = Field(default_factory=list, max_length=MAX_CHAT_MESSAGES)
    brief: StudioBrief | None = None
    ui_catalog: UiCatalogRequest | None = None
    conversation_id: str | None = None
    attachments: list[AttachmentRef] = Field(default_factory=list, max_length=MAX_ATTACHMENTS)
    #: Ask before a tool writes. Off by default so the CLI and older clients keep
    #: their current, unprompted behaviour.
    approvals: bool = False
    #: The id the client is streaming this reply under, so the persisted branch
    #: tree matches the one on screen.
    assistant_id: str | None = None
    #: The record the person has selected on screen, if any.
    focus: FocusRef | None = None
    #: The wave this turn works on, when the person started it from a study.
    #: Its usage is recorded against that wave; an omitted turn is attributed
    #: to none.
    study_id: str | None = None


class ApprovalDecisionRequest(BaseModel):
    approved: bool
    reason: str = Field(default="", max_length=500)


class ApprovalDecisionResponse(BaseModel):
    ok: bool
    id: str


class ChatStreamCancelResponse(BaseModel):
    ok: bool = True
    assistant_id: str
    cancelled: bool


class AddConnectorRequest(BaseModel):
    name: str | None = None
    preset: str | None = None
    url: str | None = None
    # A marketplace listing id (`official:…` / `preset:…`) instead of a preset.
    marketplace_id: str | None = None


class ConnectorListItem(BaseModel):
    name: str
    kind: str
    enabled: bool = True


class MarketplaceListingOut(BaseModel):
    id: str
    name: str
    title: str | None = None
    summary: str = ""
    version: str = ""
    url: str | None = None
    source: str = "official"
    area: str | None = None
    repository: str | None = None
    docs: str | None = None
    env_vars: list[str] = Field(default_factory=list)
    #: Env vars from `env_vars` that are not set in the sidecar process
    #: environment, so the studio never offers an action that cannot connect.
    missing_env_vars: list[str] = Field(default_factory=list)
    headers: dict[str, str] = Field(default_factory=dict)
    auth: str = "none"
    installable: bool = False
    verified: bool = False
    pull_count: int = 0
    is_recommended: bool = False
    unavailable_reason: str | None = None
    # The registry name an install produces, so the shelf can match a listing
    # against the installed list without re-deriving the slug itself.
    connector_name: str = ""

    @classmethod
    def from_listing(cls, listing: MarketplaceListing) -> MarketplaceListingOut:
        missing = missing_env_vars(listing.env_vars)
        return cls(
            **listing.model_dump(),
            connector_name=listing.connector_name,
            missing_env_vars=missing,
        )


class MarketplaceSearchResponse(BaseModel):
    listings: list[MarketplaceListingOut] = Field(default_factory=list)
    areas: dict[str, str] = Field(default_factory=dict)
    cached: bool = False
    # Connection types the page can offer, with the ones not yet supported
    # listed so the UI can show them as "coming soon".
    types: list[dict[str, object]] = Field(default_factory=list)


class SearchHitOut(BaseModel):
    kind: str
    id: str
    label: str
    snippet: str
    score: int


class SearchGroupOut(BaseModel):
    kind: str
    label: str
    hits: list[SearchHitOut] = Field(default_factory=list)


class SearchResponseOut(BaseModel):
    query: str
    groups: list[SearchGroupOut] = Field(default_factory=list)
    total: int = 0
    truncated: bool = False


class ConnectorOperationResponse(BaseModel):
    ok: bool
    name: str


ObservationKind = Literal[
    "career",
    "opportunity",
    "business",
    "stakeholder",
    "constraint",
    "evidence",
    "preference",
]
ObservationStatus = Literal["suggested", "confirmed", "dismissed"]
ObservationSubjectType = Literal["job", "step", "outcome", "evidence"]


class ObservationModel(BaseModel):
    id: str
    kind: str
    text: str
    data: dict[str, Any] = Field(default_factory=dict)
    status: str
    confidence: float
    source_turn: int | None = None
    subject_type: str | None = None
    subject_id: str | None = None
    created_at: str
    updated_at: str


class ObservationListResponse(BaseModel):
    observations: list[ObservationModel]


class ObservationResponse(BaseModel):
    observation: ObservationModel


class ObservationCreateRequest(BaseModel):
    kind: ObservationKind | None = None
    category: str | None = None
    text: str = Field(min_length=1, max_length=2000)
    data: dict[str, Any] | None = None
    confidence: float = Field(default=0.6, ge=0, le=1)
    confirmed: bool = False
    subject_type: ObservationSubjectType | None = None
    subject_id: str | None = Field(default=None, min_length=1, max_length=200)


class ObservationUpdateRequest(BaseModel):
    text: str | None = Field(default=None, min_length=1, max_length=2000)
    status: ObservationStatus | None = None
    data: dict[str, Any] | None = None
    confidence: float | None = Field(default=None, ge=0, le=1)


class ConversationModel(BaseModel):
    id: str
    title: str
    created_at: str
    updated_at: str
    head_id: str | None = None


class ConversationSummaryModel(ConversationModel):
    """A conversation in the history list: its metadata plus how much is in it."""

    turn_count: int = 0


class ConversationListResponse(BaseModel):
    conversations: list[ConversationSummaryModel] = Field(default_factory=list)


class ConversationResponse(BaseModel):
    conversation: ConversationModel


class ConversationPreferenceUpdate(BaseModel):
    conversation_id: str | None = None


class ConversationPreferenceResponse(BaseModel):
    conversation_id: str | None = None


class ClaimCitationOut(BaseModel):
    """The record label a claim carries, snapshotted when the turn was stored."""

    id: str
    name: str = ""
    source_name: str = ""


class ClaimOut(BaseModel):
    """One declarative sentence and what stands behind it."""

    index: int
    text: str
    status: str
    evidence: list[ClaimCitationOut] = Field(default_factory=list)
    reason: str | None = None


class TurnModel(BaseModel):
    id: int
    conversation_id: str
    role: str
    content: str
    created_at: str
    message_id: str | None = None
    parent_id: str | None = None
    claims: list[ClaimOut] = Field(default_factory=list)


class LatestConversationResponse(BaseModel):
    conversation: ConversationModel | None = None
    turns: list[TurnModel] = Field(default_factory=list)


class TurnNode(BaseModel):
    """One turn in the branch tree, as the thread runtime needs it."""

    id: str
    parent_id: str | None = None
    role: str
    content: str
    created_at: str
    claims: list[ClaimOut] = Field(default_factory=list)


class ConversationTreeResponse(BaseModel):
    conversation: ConversationModel
    messages: list[TurnNode] = Field(default_factory=list)
    head_id: str | None = None


class UpdateConversationRequest(BaseModel):
    head_id: str | None = None
    title: str | None = Field(default=None, max_length=200)


class ScorePlanModel(BaseModel):
    """A score's open questions, or the basis of a resolved one.

    ``status`` is ``open`` until the person answers or skips; the proposed
    ``importance`` and ``satisfaction`` travel with the plan but are not recorded
    while it is open.
    """

    id: str
    conversation_id: str
    statement: str
    job_id: str | None = None
    importance: float | None = None
    satisfaction: float | None = None
    questions: list[str] = Field(default_factory=list)
    status: str = "open"
    answers: list[str] = Field(default_factory=list)
    skips: list[dict[str, Any]] = Field(default_factory=list)
    skip_reason: str | None = None
    created_at: str = ""
    updated_at: str = ""
    expires_at: str = ""


class ResolveScorePlanRequest(BaseModel):
    """The person's answer to an open plan: answers, or a skip with a reason."""

    answers: list[str] = Field(default_factory=list)
    skip_reason: str | None = None


class ScorePlanResponse(BaseModel):
    plan: ScorePlanModel


class LlmProxyMessage(BaseModel):
    role: Literal["system", "user", "assistant", "tool"]
    content: str = ""


class LlmProxyRequest(BaseModel):
    base_url: str
    api_key: str = ""
    model: str
    messages: list[LlmProxyMessage] = Field(default_factory=list)
    tools: list[dict[str, Any]] | None = None
    stream: bool = True


class CapabilityItem(BaseModel):
    id: str
    label: str
    description: str
    available: bool
    reason: str | None = None


class CapabilitiesResponse(BaseModel):
    capabilities: list[CapabilityItem]


class ScheduleWorkRequest(BaseModel):
    mcp_url: str = ""
    name: str
    schedule_expression: str
    agent_id: str = "default-agent"
    trigger_type: str = "oneshot"
    payload: dict[str, Any] = Field(default_factory=dict)
    job_id: str | None = None


class AddEvidenceRequest(BaseModel):
    """A research record delegated from an external tool, or captured by hand."""

    source_name: str
    source_kind: str = "manual"
    name: str
    content: str
    url: str | None = None
    item_type: Literal["catalog", "resource", "tool_result", "manual", "note"] = "manual"
    job_id: str | None = None
    step_id: str | None = None
    outcome_id: str | None = None
    mcp_url: str = ""


class UpdateEvidenceRequest(BaseModel):
    """Update an evidence record's links (e.g. outcome_id after offline promotion)."""

    job_id: str | None = None
    step_id: str | None = None
    outcome_id: str | None = None
    mcp_url: str = ""


class EvidenceUpdateResponse(BaseModel):
    """Typed response for ``PATCH /api/evidence/{evidence_id}``."""

    ok: bool = True
    result: Evidence


class PromoteEvidenceRequest(BaseModel):
    """Turn a captured record into a Job or a Desired Outcome."""

    target: Literal["job", "outcome"]
    job_id: str | None = None
    statement: str | None = None
    name: str | None = None
    importance: float | None = None
    satisfaction: float | None = None
    force: bool = False
    mcp_url: str = ""


class V2MOMRequest(BaseModel):
    """The four lists and the statement, bounded like every other stored text.

    ``MAX_TEXT`` in ``studio/memory.py`` is the bound the sidecar applies to
    free text; an unbounded body is a body-size bug, so the contract names it.
    """

    vision: str = Field(default="", max_length=2_000)
    values: list[Annotated[str, Field(max_length=2_000)]] = Field(default_factory=list)
    methods: list[Annotated[str, Field(max_length=2_000)]] = Field(default_factory=list)
    obstacles: list[Annotated[str, Field(max_length=2_000)]] = Field(default_factory=list)
    measures: list[Annotated[str, Field(max_length=2_000)]] = Field(default_factory=list)


class ThesisRequest(BaseModel):
    """A bet on one outcome.

    The job and the scores come from the outcome the server looks up, so a
    number in this body is ignored: a browser cannot claim a score the store does
    not hold. ``created_at`` is the idempotency key used when a thesis that lived
    in a browser is posted again.
    """

    outcome_id: str
    statement: str = Field(min_length=1, max_length=2_000)
    rationale: str = Field(default="", max_length=2_000)
    created_at: str | None = None


class ThesisResponse(BaseModel):
    id: str
    outcome_id: str
    job_id: str
    statement: str
    rationale: str
    importance: float
    satisfaction: float
    opportunity_score: float
    created_at: str
    updated_at: str


class V2MOMResponse(BaseModel):
    vision: str
    values: list[str]
    methods: list[str]
    obstacles: list[str]
    measures: list[str]


class VisionEnvelope(BaseModel):
    """One vision, or ``None`` before anyone has named it."""

    ok: bool = True
    result: V2MOMResponse | None = None


class ThesisListEnvelope(BaseModel):
    """The bets saved against outcomes, newest first."""

    ok: bool = True
    result: list[ThesisResponse] = Field(default_factory=list)


class ThesisEnvelope(BaseModel):
    """One saved bet; ``None`` when the backend has no sidecar to write to."""

    ok: bool = True
    result: ThesisResponse | None = None


class ProposeOutcomeRequest(BaseModel):
    """Propose a desired outcome from an evidence record."""

    evidence_id: str
    mcp_url: str = ""


class ApproveProposalRequest(BaseModel):
    """Approve a proposal, optionally with edits."""

    statement: str | None = None
    importance: float | None = None
    satisfaction: float | None = None
    mcp_url: str = ""


class RejectProposalRequest(BaseModel):
    """Reject a proposal."""

    mcp_url: str = ""


class ProposalOut(BaseModel):
    """Serialized OutcomeProposal for the API."""

    id: str
    evidence_id: str
    job_id: str | None = None
    step_id: str | None = None
    statement: str
    direction: str
    unit_of_measure: str | None = None
    object_of_control: str | None = None
    contextual_clarifier: str | None = None
    importance: float | None = None
    satisfaction: float | None = None
    confidence: float
    rationale: str
    quote: str | None = None
    source_name: str
    status: str
    created_at: str


class MintShareRequest(BaseModel):
    """Mint one scoped, expiring, read-only link for one artifact."""

    artifact_kind: Literal["outcome", "segment", "strategy"]
    artifact_id: str = Field(min_length=1)
    #: Days until the link expires. Omitted means 7; the range is 1–30.
    ttl_days: int | None = Field(default=None, ge=1, le=30)


class ShareMintResponse(BaseModel):
    """The one time the raw token is shown. Only its hash is stored."""

    id: str
    token: str
    url: str
    expires_at: str
    shareable: bool


class SharedArtifactResponse(BaseModel):
    """Exactly the named artifact and its own evidence. Nothing else."""

    artifact_kind: str
    artifact: dict[str, Any]
    evidence: list[dict[str, Any]] = Field(default_factory=list)


class BriefingItemOut(BaseModel):
    """One briefing line and the coordinates of the record behind it."""

    kind: Literal["added", "changed", "failed"]
    text: str
    record_id: str
    record_kind: str


class BriefingResponse(BaseModel):
    """The latest run's briefing. An empty ``items`` list is a real briefing."""

    run_id: str
    created_at: str
    items: list[BriefingItemOut] = Field(default_factory=list)


class SettingsUpdateRequest(BaseModel):
    """A partial edit of the sidecar's own settings; an omitted key is kept."""

    base_url: str | None = None
    model: str | None = None
    mcp_url: str | None = None
    api_key: str | None = None


class SettingsResponse(BaseModel):
    """The sidecar's non-secret settings, plus whether a key is set."""

    base_url: str = ""
    model: str = ""
    mcp_url: str = ""
    has_api_key: bool = False
    masked: str = ""
    model_key: dict[str, Any] = Field(default_factory=dict)


class BriefResponse(BaseModel):
    """The standing brief, or null before anything was saved."""

    brief: dict[str, Any] | None = None


class StoreObservationListResponse(BaseModel):
    observations: list[dict[str, Any]]


class StoreObservationResponse(BaseModel):
    observation: dict[str, Any]


class OkResponse(BaseModel):
    ok: bool = True


class OutcomeEvidenceResponse(BaseModel):
    ok: bool = True
    result: list[dict[str, Any]]


class StoreObservationCreateRequest(BaseModel):
    """A fact the studio proposes about the person, in the store's vocabulary."""

    category: CoreObservationCategory = "other"
    text: str = Field(min_length=1, max_length=300)
    confidence: float = Field(default=0.5, ge=0, le=1)
    confirmed: bool = False
    conversation_id: str | None = None
    source_message_id: str | None = None
    data: dict[str, Any] | None = None


class StoreObservationUpdateRequest(BaseModel):
    text: str | None = None
    status: CoreObservationStatus | None = None
    data: dict[str, Any] | None = None
    confidence: float | None = Field(default=None, ge=0, le=1)


class FeedbackRequest(BaseModel):
    """One verdict on one reply. `message_id` is the reply's stable client id."""

    conversation_id: str = Field(min_length=1)
    message_id: str = Field(min_length=1)
    type: Literal["positive", "negative"]
    comment: str | None = Field(default=None, max_length=500)


class FeedbackResponse(BaseModel):
    feedback: dict[str, Any]


class FeedbackListResponse(BaseModel):
    feedback: list[dict[str, Any]] = Field(default_factory=list)


class FeedbackSummaryResponse(BaseModel):
    """Counts by verdict, computed from stored rows for the current month."""

    positive: int = 0
    negative: int = 0


class StudyUsageTotalsResponse(BaseModel):
    """Totals across a wave's runs.

    ``None`` for a token half means not recorded, never zero: a total is only
    reported when every recorded run carries that half.
    """

    runs: int
    input_tokens: int | None = None
    output_tokens: int | None = None
    complete: bool


class StudyUsageReportResponse(BaseModel):
    """A wave's recorded model runs, and the totals over them."""

    records: list[StudyUsage]
    totals: StudyUsageTotalsResponse
