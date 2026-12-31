"""FastAPI router exposing the Living Studio sidecar API under ``/api``."""

from __future__ import annotations

import asyncio
import json
import logging
import shutil
import sys
import tempfile
from collections.abc import Callable
from datetime import date, datetime, timezone
from importlib.metadata import PackageNotFoundError
from importlib.metadata import version as package_version
from pathlib import Path
from typing import Annotated, Any, NoReturn
from urllib.parse import urlparse

import httpx
from agentic_odi_connectors.catalog import UnknownPresetError
from agentic_odi_connectors.marketplace import DEFAULT_LIMIT, MAX_LIMIT
from agentic_odi_connectors.models import HealthStatus
from agentic_odi_connectors.registry import (
    ConnectorNotFoundError,
    DuplicateConnectorError,
)
from agentic_odi_core import (
    BUILTIN_PROVIDERS,
    SCHEMA_VERSION,
    V2MOM,
    CandidateNotFoundError,
    CandidateStatus,
    ClaimCheck,
    DecisionNotFoundError,
    EvidenceNotFoundError,
    ImportAbortedError,
    ImportRow,
    ImportTarget,
    InvalidOutcomeStatementError,
    JobNotFoundError,
    ModelRouter,
    NoStrategyEvidenceError,
    OdiError,
    ODIService,
    OutcomeNotFoundError,
    OutcomeProposal,
    OutcomeStatementError,
    ProposalStatus,
    QuoteNotFoundError,
    Rejection,
    RoutingMode,
    SegmentNotFoundError,
    ServiceImportTarget,
    Step,
    StepNotFoundError,
    StoreCorrupt,
    StudyNotFoundError,
    Theme,
    ToolName,
    ValueOutOfRangeError,
    compute_opportunity_score,
    error_status,
    filter_chat_local_models,
    format_for_name,
    import_outcomes,
    invalid_strategy_request,
    manual_claim_check,
    parse_outcome_table,
    render_memo_html,
    render_memo_markdown,
)
from agentic_odi_core.errors import ValidationError as CoreValidationError
from agentic_odi_core.funnel import count_reset, read_counts
from agentic_odi_core.models import V2MOM as CoreV2MOM
from agentic_odi_core.recovery import snapshot_database
from agentic_odi_core.remote import StudioError, StudioErrorCode, error_envelope
from agentic_odi_core.services import ObservationNotFoundError as CoreObservationNotFound
from agentic_odi_core.similarity import DUPLICATE_THRESHOLD
from fastapi import APIRouter, File, Form, HTTPException, Query, Request, Response, UploadFile
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from pydantic import ValidationError
from starlette.background import BackgroundTask

from agentic_odi_studio_api.studio.approvals import (
    ApprovalDecision,
    ApprovalNotFoundError,
    ApprovalRegistry,
)
from agentic_odi_studio_api.studio.changelog import get_changelog
from agentic_odi_studio_api.studio.chat import (
    cancel_turn_stream,
    drain_turn,
    get_turn_stream,
    not_resumable_frame,
    parse_last_event_seq,
    start_turn_stream,
    stream_chat,
)
from agentic_odi_studio_api.studio.connectors import ConnectorService
from agentic_odi_studio_api.studio.errors import (
    StudioHTTPError,
    code_for_status,
    request_id_for,
)
from agentic_odi_studio_api.studio.marketplace import StudioMarketplace
from agentic_odi_studio_api.studio.mcp_data import call_mcp_tool, fetch_canvas, fetch_local_canvas
from agentic_odi_studio_api.studio.memory import (
    ConversationNotFoundError,
    MemoryError,
    ObservationNotFoundError,
    ScorePlanNotFoundError,
    StudioMemory,
)
from agentic_odi_studio_api.studio.memory import (
    MemoryError as StudioMemoryError,
)
from agentic_odi_studio_api.studio.probes import (
    DEFAULT_BASE_URL,
    defaults,
    invalidate_probe_cache,
    is_endpoint_reachable,
    list_models,
    probe_llm_health,
    save_profile,
)
from agentic_odi_studio_api.studio.schemas import (
    AcceptSegmentCandidateRequest,
    AddAlternativeRequest,
    AddConnectorRequest,
    AddCustomerOutcomeRequest,
    AddEvidenceRequest,
    AddOutcomeRequest,
    AddSegmentRequest,
    AddStepRequest,
    AdvanceBetRequest,
    ApprovalDecisionRequest,
    ApprovalDecisionResponse,
    ApproveProposalRequest,
    BriefingResponse,
    BriefResponse,
    CapabilitiesResponse,
    CapabilityItem,
    CatalogModelItem,
    CatalogProviderItem,
    ChatRequest,
    ChatStreamCancelResponse,
    ChooseStrategyRequest,
    ClaimOut,
    ConnectorListItem,
    ConnectorOperationResponse,
    ConversationListResponse,
    ConversationPreferenceResponse,
    ConversationPreferenceUpdate,
    ConversationResponse,
    ConversationTreeResponse,
    CreateJobRequest,
    DecideCandidateRequest,
    EvidenceUpdateResponse,
    FeedbackListResponse,
    FeedbackRequest,
    FeedbackResponse,
    FeedbackSummaryResponse,
    ImportInterviewRequest,
    ImportInterviewResponse,
    LatestConversationResponse,
    LinkAlternativeRequest,
    LinkOutcomeRequest,
    LlmHealthRequest,
    LlmHealthResponse,
    LlmProxyRequest,
    MarketplaceListingOut,
    MarketplaceSearchResponse,
    McpHealthRequest,
    MintShareRequest,
    ModelCatalogResponse,
    ModelKeyRequest,
    ModelListRequest,
    ModelPreferencesUpdateRequest,
    ObservationCreateRequest,
    ObservationListResponse,
    ObservationResponse,
    ObservationUpdateRequest,
    OkResponse,
    OutcomeEvidenceResponse,
    PromoteEvidenceRequest,
    ProposalOut,
    ProposeOutcomeRequest,
    ProposeStrategyRequest,
    ProviderKeyStatusResponse,
    ProviderKeyUpdateRequest,
    RecordBetRequest,
    RecordDecisionRequest,
    RejectProposalRequest,
    RenderMemoRequest,
    ResolveScorePlanRequest,
    ReviewDecisionRequest,
    SaveConfigRequest,
    ScheduleWorkRequest,
    ScoreItem,
    ScorePlanResponse,
    SearchResponseOut,
    SetOutcomeValueRequest,
    SettingsResponse,
    SettingsUpdateRequest,
    SharedArtifactResponse,
    ShareMintResponse,
    SignalActionRequest,
    StoreObservationCreateRequest,
    StoreObservationListResponse,
    StoreObservationResponse,
    StoreObservationUpdateRequest,
    StudioBrief,
    StudyUsageReportResponse,
    ThesisEnvelope,
    ThesisListEnvelope,
    ThesisRequest,
    TraceabilityReportResponse,
    TurnNode,
    UpdateConversationRequest,
    UpdateCustomerOutcomeRequest,
    UpdateEvidenceRequest,
    UpdateJobRequest,
    UpdateOutcomeRequest,
    UpdateStepRequest,
    V2MOMRequest,
    VisionEnvelope,
)
from agentic_odi_studio_api.studio.secrets import (
    SecretStoreError,
    delete_provider_key,
    load_custom_provider_entry,
    load_model_key,
    load_provider_key,
    model_key_status,
    provider_keys_status,
    set_model_key,
    set_provider_key,
)
from agentic_odi_studio_api.studio.settings import StudioSettings
from agentic_odi_studio_api.studio.sharing import (
    ShareError,
    ShareNotFoundError,
    ShareService,
    UnknownArtifactError,
)

router = APIRouter(prefix="/api")


def _service(request: Request) -> ODIService:
    return request.app.state.service


def _uses_mcp(request: Request) -> bool:
    return request.app.state.backend == "mcp"


def _evidence_resolver(request: Request) -> Callable[[str], object | None] | None:
    """Re-check citations against the live store, on a local backend only.

    With the MCP backend the evidence lives on a remote server this process
    cannot read, so citations keep their stored status rather than being
    guessed at.
    """
    if _uses_mcp(request):
        return None
    return _service(request).get_evidence


def _require_mcp_url(mcp_url: str) -> str:
    if not mcp_url:
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.VALIDATION,
                message="mcp_url is required for the mcp backend",
                suggestion="Set the MCP server URL in Settings.",
            ),
            status_code=400,
        )
    return mcp_url


def _json_or_raw(value: str) -> Any:
    """MCP answers in text; a JSON payload is returned as the object it encodes."""
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return value


def _first_validation_error(exc: ValidationError) -> str:
    """One line naming the first field a model rejected."""
    errors = exc.errors()
    if not errors:
        return str(exc)
    first = errors[0]
    location = ".".join(str(part) for part in first.get("loc", ()))
    message = str(first.get("msg", exc))
    return f"{location}: {message}" if location else message


#: A capture key is the queued record's id (a UUID), never user text; the cap
#: is only there so a stray header cannot grow the store without bound.
MAX_IDEMPOTENCY_KEY_LENGTH = 200


def _outcome_field(message: str) -> str | None:
    """Return ``importance`` or ``satisfaction`` when a rating error names one."""
    first = message.split(maxsplit=1)[0] if message.strip() else ""
    return first if first in {"importance", "satisfaction"} else None


def _as_http_error(exc: Exception) -> StudioHTTPError:
    """Translate domain errors into typed HTTP responses without leaking 500s."""
    if isinstance(exc, StoreCorrupt):
        envelope = error_envelope(exc)
        return StudioHTTPError(
            StudioError(
                code=StudioErrorCode.STORE_CORRUPT,
                message=envelope["message"],
                suggestion=envelope["suggestion"],
            )
        )
    if isinstance(exc, ValidationError):
        return StudioHTTPError(
            StudioError(code=StudioErrorCode.VALIDATION, message=_first_validation_error(exc)),
            status_code=422,
        )
    if isinstance(exc, OutcomeStatementError):
        return StudioHTTPError(
            StudioError(code=StudioErrorCode.VALIDATION, message=str(exc), field="statement"),
            status_code=422,
        )
    if isinstance(
        exc,
        (
            JobNotFoundError,
            StepNotFoundError,
            OutcomeNotFoundError,
            DecisionNotFoundError,
            EvidenceNotFoundError,
            EvidenceNotFoundError,
            SegmentNotFoundError,
        ),
    ):
        return StudioHTTPError(StudioError(code=StudioErrorCode.NOT_FOUND, message=str(exc)))
    if isinstance(exc, (CandidateNotFoundError, QuoteNotFoundError)):
        return StudioHTTPError(StudioError(code=StudioErrorCode.NOT_FOUND, message=str(exc)))
    if isinstance(exc, NoStrategyEvidenceError):
        # Stage 6 refusing to invent a bet is a problem with the request, and the
        # MCP backend reports it with this same spelling, so both say it alike.
        return StudioHTTPError(
            StudioError(
                code=StudioErrorCode.VALIDATION,
                message=invalid_strategy_request(str(exc)),
            ),
            status_code=422,
        )
    if isinstance(exc, ValueOutOfRangeError):
        return StudioHTTPError(
            StudioError(
                code=StudioErrorCode.OUT_OF_RANGE,
                message=str(exc),
                field=_outcome_field(str(exc)),
            ),
            status_code=422,
        )
    if isinstance(exc, OdiError):
        status = error_status(exc)
        return StudioHTTPError(
            StudioError(code=code_for_status(status), message=str(exc)),
            status_code=status,
        )
    return StudioHTTPError(StudioError(code=StudioErrorCode.INTERNAL, message=str(exc)))


def _as_import_error(exc: Exception, display: str) -> StudioHTTPError:
    """Name the file and the parser's reason for a refused transcript.

    A malformed transcript is the user's input, not a server fault, so it maps
    to a 422 the thread can render verbatim. Every refusal carries the supplied
    filename (or ``stdin``) so the message points at the thing that failed.
    """
    from agentic_odi_core.transcript import TranscriptFormatError

    if isinstance(exc, TranscriptFormatError):
        return StudioHTTPError(
            StudioError(
                code=StudioErrorCode.VALIDATION,
                message=f"{display}: {exc}",
                suggestion="Check the transcript's format, then attach it again.",
            ),
            status_code=422,
        )
    return _as_http_error(exc)


def _payload_from_text(text: str) -> dict[str, Any]:
    """Return the JSON payload in an MCP tool result, or the text itself."""
    start = min((i for i in (text.find("{"), text.find("[")) if i != -1), default=-1)
    if start == -1:
        return {"result": text}
    try:
        payload = json.loads(text[start:])
    except json.JSONDecodeError:
        return {"result": text}
    if isinstance(payload, dict):
        return payload
    return {"result": text}


def _score_result(
    item: ScoreItem,
    *,
    ok: bool,
    outcome: Any = None,
    error: str | None = None,
) -> dict[str, Any]:
    """One item's outcome from a batch, correlated back to its input.

    ``why`` is echoed so a caller can pair a decision with the row that made
    it. Both keys the caller sent are echoed, so a client never has to guess
    which score a result belongs to.
    """
    result: dict[str, Any] = {
        "outcome_id": item.outcome_id,
        "importance": item.importance,
        "satisfaction": item.satisfaction,
        "ok": ok,
    }
    if item.why is not None:
        result["why"] = item.why
    if ok:
        result["outcome"] = outcome
    else:
        result["error"] = error
    return result


def _connectors(request: Request) -> ConnectorService:
    return request.app.state.connectors


def _memory(request: Request) -> StudioMemory:
    return request.app.state.memory


def _settings(request: Request) -> StudioSettings:
    return request.app.state.settings


def _approvals(request: Request) -> ApprovalRegistry:
    return request.app.state.approvals


@router.get("/config")
def get_config() -> dict:
    """Defaults for the client. The model key is reported as a state, never a value."""
    try:
        key_status = model_key_status()
    except SecretStoreError:
        key_status = {"configured": False, "set_at": None}
    # The key is deliberately absent from the body: this route is read by any
    # script in the page, so it may report only whether one is set.
    safe_defaults = {**defaults(), "api_key": ""}
    return {"defaults": safe_defaults, "model_key": key_status}


@router.get("/settings/model-key")
def get_model_key() -> dict:
    """Whether a model key is set, and when -- the value is never returned."""
    try:
        return model_key_status()
    except SecretStoreError:
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.INTERNAL,
                message="The secret store could not be read.",
                suggestion="Check that your profile directory is readable, then try again.",
            )
        ) from None


@router.put("/settings/model-key")
def put_model_key(body: ModelKeyRequest) -> dict:
    """Store a model key once. The response reports its state, not its value."""
    value = body.value.strip()
    if not value:
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.VALIDATION,
                message="A model key cannot be empty.",
                suggestion="Type a key, or use the replace action to overwrite the stored one.",
            )
        )
    try:
        set_at = set_model_key(value)
    except SecretStoreError:
        # Fail closed: the key was not stored, so do not pretend it was.
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.INTERNAL,
                message="The secret store is not writable, so the key was not saved.",
                suggestion="Check permissions on your profile directory, then try again.",
            )
        ) from None
    return {"configured": True, "set_at": set_at}


@router.post("/config")
def save_config(body: SaveConfigRequest) -> dict:
    """Persist LLM connection settings and invalidate the probe cache.

    The probe cache is keyed on (endpoint, model, key_hash), so a credential
    rotation naturally misses the cache. This endpoint additionally clears the
    cache for base_url or model_name changes, which do not include the key.
    """
    merged = save_profile(
        {
            "base_url": body.base_url,
            "api_key": body.api_key,
            "model": body.model_name,
            "mcp_url": body.mcp_url,
        }
    )

    # Invalidate the probe cache so subsequent probes see the new settings
    invalidate_probe_cache()

    # The merged profile may carry a pre-existing or just-supplied key; like
    # GET /config, the response reports the saved settings with the key
    # blanked — the value lives only in the profile file the CLI reads.
    return {"ok": True, "saved": {**merged, "api_key": ""}}


@router.get("/diagnostics")
async def get_diagnostics(request: Request) -> dict[str, Any]:
    """Return diagnostic metadata only; never return database paths or records."""
    service = _service(request)
    repository = service.repo
    connection = getattr(getattr(repository, "store", None), "conn", None)
    db_name = "odi.db"
    size_bytes = 0
    if connection is not None:
        try:
            database = next(
                (row for row in connection.execute("PRAGMA database_list") if row[1] == "main"),
                None,
            )
            filename = str(database[2]) if database else ""
            if filename:
                db_name = Path(filename).name
                try:
                    size_bytes = Path(filename).stat().st_size
                except OSError:
                    size_bytes = 0
            else:
                db_name = ":memory:"
        except Exception:  # noqa: BLE001
            # A missing/closed local store must not make diagnostics unavailable.
            db_name = "odi.db"

    try:
        studio_version = package_version("agentic-odi-studio-api")
    except PackageNotFoundError:
        studio_version = "unknown"

    counts = {
        "jobs": len(getattr(repository, "jobs", {})),
        "outcomes": len(getattr(repository, "outcomes", {})),
        "evidence": len(getattr(repository, "evidence", {})),
        "observations": len(_memory(request).list_observations(include_dismissed=True)),
    }
    capabilities = get_capabilities(request).capabilities
    state = await _resolve_model_state(_settings(request))
    resolution = state["resolution"]
    configured_map = state["configured_map"]
    return {
        "version": studio_version,
        "python": sys.version.split()[0],
        "db": {
            "name": db_name,
            "size_bytes": size_bytes,
            "integrity": getattr(request.app.state, "db_integrity", "unknown"),
            "counts": counts,
        },
        "model_routing": {
            "mode": resolution.mode,
            "tier": resolution.tier.value,
            "provider_id": resolution.provider_id,
            "model": resolution.model,
            "is_local": resolution.is_local,
            "reason": resolution.reason,
            "priority_order": resolution.priority_order,
            "configured_providers": [pid for pid, ok in configured_map.items() if ok],
        },
        "migrations": {"events": "current"},
        "capabilities": [capability.model_dump(mode="json") for capability in capabilities],
    }


@router.get("/data/status")
def get_data_status(request: Request) -> dict[str, Any]:
    """Report the resolved paths and sizes of the sidecar's two SQLite stores.

    Metadata only: no entity rows, no credentials, no record counts. A store
    whose file does not yet exist reports its resolved configuration path with
    unavailable size and modification time rather than inventing values.
    """
    service = _service(request)
    memory = _memory(request)

    def store_status(path) -> dict[str, Any]:
        p = Path(path) if path is not None else None
        if p is None:
            return {"path": ":memory:", "bytes": None, "lastModified": None}
        try:
            info = p.stat()
            return {
                "path": str(p),
                "bytes": info.st_size,
                "lastModified": datetime.fromtimestamp(info.st_mtime, tz=timezone.utc).isoformat(),
            }
        except OSError:
            return {"path": str(p), "bytes": None, "lastModified": None}

    return {
        "stores": [
            {"id": "odi", **store_status(getattr(service.repo, "db_path", None))},
            {"id": "studio", **store_status(memory.db_path)},
        ]
    }


#: The media type an exported store is served under. SQLite's snapshot is a
#: database file, not JSON, so the browser downloads it rather than rendering it.
SQLITE_MEDIA_TYPE = "application/vnd.sqlite3"


@router.get(
    "/data/export",
    response_class=FileResponse,
    responses={
        200: {
            "content": {
                SQLITE_MEDIA_TYPE: {
                    "schema": {"type": "string", "format": "binary"},
                }
            },
            "description": "Consistent SQLite snapshot download.",
        }
    },
)
def export_data(
    request: Request,
    store: str = Query(..., description="Which sidecar store to snapshot: odi or studio."),
) -> FileResponse:
    """Stream a consistent SQLite snapshot of one sidecar store.

    The copy is taken through SQLite's online backup API, so the live database
    stays usable while it is written. The download is a real SQLite file named
    ``<store>.db``. An unknown store or a missing database is a concise error
    and leaves no partial file behind.
    """
    if store not in ("odi", "studio"):
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.VALIDATION,
                message=f"unknown store: {store}",
                suggestion="Use 'odi' or 'studio'.",
            ),
            status_code=400,
        )
    if store == "odi":
        db_path = getattr(_service(request).repo, "db_path", None)
    else:
        db_path = _memory(request).db_path
    if not db_path:
        raise StudioHTTPError(
            StudioError(code=StudioErrorCode.NOT_FOUND, message="no database to export"),
            status_code=404,
        )
    tmp_dir = Path(tempfile.mkdtemp(prefix=f"odi-{store}-export-"))
    destination = tmp_dir / f"{store}.db"
    try:
        snapshot_database(db_path, destination)
    except FileNotFoundError as exc:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise StudioHTTPError(
            StudioError(code=StudioErrorCode.NOT_FOUND, message=str(exc)),
            status_code=404,
        ) from exc
    except Exception:
        logging.exception("export snapshot failed for store %r", store)
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise
    return FileResponse(
        destination,
        media_type=SQLITE_MEDIA_TYPE,
        filename=f"{store}.db",
        background=BackgroundTask(shutil.rmtree, tmp_dir, ignore_errors=True),
    )


@router.get("/stats")
def get_stats(request: Request) -> dict[str, Any]:
    """The onboarding funnel, counted from this machine's own event log.

    Every counter is always named, and one that has not happened answers with a
    zero and no timestamps rather than an invented history. Nothing leaves the
    machine: these numbers come from the same store the records do.
    """
    return read_counts(_service(request))


@router.post("/stats/reset")
def reset_stats(request: Request) -> dict[str, Any]:
    """Start the measurement over and return the counters as they now stand.

    A reset appends a marker; the events it supersedes stay in the log. The
    asking happens in whatever surface calls this — a click that erases a
    measurement should not be the kind that fires straight away.
    """
    count_reset(_service(request))
    return read_counts(_service(request))


@router.get("/changelog")
def get_changelog_route() -> dict:
    return get_changelog()


@router.post("/health/mcp")
def post_mcp_health(body: McpHealthRequest) -> dict:
    return {"reachable": is_endpoint_reachable(body.mcp_url)}


def _origin(base_url: str) -> str:
    """Scheme + host of a base URL, used to compare provider origins."""
    parsed = urlparse(base_url)
    return f"{parsed.scheme}://{parsed.netloc}"


def _configured_provider_origin() -> str:
    """Origin of the provider the sidecar is configured to talk to.

    The stored key is a credential the sidecar holds, so it is only ever sent
    back to the origin it was configured for. A custom or foreign provider URL
    receives only a key the request itself supplies.
    """
    return _origin(defaults().get("base_url", DEFAULT_BASE_URL))


def _with_stored_key(value: str, base_url: str) -> str:
    """Fall back to the stored key only for the configured provider origin.

    The browser no longer holds the key, so a request that carries an empty one
    is answered with the key the sidecar holds: first the write-only store, then
    the profile default an operator configured. The stored key is attached only
    when the resolved ``base_url`` origin matches the configured provider
    origin; otherwise only a key supplied in the request is used, so a caller
    cannot harvest the stored key by pointing ``base_url`` at a server it
    controls.

    The literal ``"local"`` is the shipped placeholder a browser may still
    send after a reload; it means "no key here", so it takes the fill path
    like an empty value instead of short-circuiting it. On a foreign origin
    it is returned exactly as supplied — nothing filled, nothing leaked.
    """
    if value and value != "local":
        return value
    # Both credentials the sidecar holds -- the key the browser wrote to the
    # write-only store and the key an operator configured -- obey one rule, so
    # neither can be harvested by pointing ``base_url`` at a server the caller
    # controls. A custom or foreign origin gets only what the request supplies.
    if _origin(base_url) != _configured_provider_origin():
        return value
    try:
        stored = load_model_key()
    except SecretStoreError:
        stored = None
    return stored or defaults().get("api_key", "")


@router.post("/health/llm", response_model=LlmHealthResponse)
async def post_llm_health(body: LlmHealthRequest, fresh: bool = Query(False)) -> dict:
    """Probe the configured LLM endpoint, cached per (endpoint, model).

    Concurrent tabs within the TTL cause a single upstream probe. ``?fresh=true``
    bypasses the cache so a user-initiated "check now" is never stale.
    """
    result = await probe_llm_health(
        body.base_url, _with_stored_key(body.api_key, body.base_url), body.model, fresh=fresh
    )
    return {
        "healthy": result["healthy"],
        "message": result["message"],
        "checked_at": result["checked_at"],
        "cached": result["cached"],
    }


@router.post("/models")
async def post_models(body: ModelListRequest) -> dict:
    """The model ids this backend serves, for the composer's model picker."""
    models, error = await list_models(body.base_url, _with_stored_key(body.api_key, body.base_url))
    return {"models": models, "error": error}


_MANAGED_PROVIDER_IDS = frozenset({p.id for p in BUILTIN_PROVIDERS} | {"custom"})


def _validate_provider_id(provider_id: str) -> str:
    if provider_id not in _MANAGED_PROVIDER_IDS:
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.VALIDATION,
                message=f"Unknown provider '{provider_id}'.",
                suggestion="Choose one of the supported providers or 'custom'.",
            ),
            status_code=422,
        )
    return provider_id


async def _resolve_model_state(
    settings_store: StudioSettings,
    *,
    selection_override: str | None = None,
) -> dict[str, Any]:
    prefs = settings_store.get_model_preferences()
    all_ids = [p.id for p in BUILTIN_PROVIDERS] + ["custom"]
    try:
        key_statuses = provider_keys_status(all_ids)
    except SecretStoreError:
        key_statuses = {pid: {"configured": False, "set_at": None} for pid in all_ids}

    configured_map = {pid: bool(st.get("configured")) for pid, st in key_statuses.items()}
    local_base = defaults().get("base_url") or DEFAULT_BASE_URL
    local_default = defaults().get("model_name") or "local-tools-model"
    local_models, local_error = await list_models(local_base, defaults().get("api_key", "local"))
    local_available = len(local_models) > 0 or is_endpoint_reachable(local_base, timeout=0.2)

    resolution = ModelRouter(mode=RoutingMode.AUTO).resolve_model(
        selection=selection_override if selection_override is not None else prefs["selection"],
        configured_providers=configured_map,
        priority_order=prefs["provider_priority"],
        local_models=local_models,
        local_base_url=local_base,
        local_default_model=local_default,
        local_available=local_available,
        custom_provider=prefs["custom_provider"],
    )
    return {
        "prefs": prefs,
        "key_statuses": key_statuses,
        "configured_map": configured_map,
        "local_base": local_base,
        "local_models": local_models,
        "local_error": local_error,
        "local_available": local_available,
        "resolution": resolution,
    }


async def _build_model_catalog(settings_store: StudioSettings) -> ModelCatalogResponse:
    state = await _resolve_model_state(settings_store)
    prefs = state["prefs"]
    key_statuses = state["key_statuses"]
    local_base = state["local_base"]
    local_models = state["local_models"]
    local_error = state["local_error"]
    local_available = state["local_available"]
    resolution = state["resolution"]

    providers: list[CatalogProviderItem] = []
    for spec in BUILTIN_PROVIDERS:
        st = key_statuses.get(spec.id, {"configured": False, "set_at": None})
        configured = bool(st.get("configured"))
        providers.append(
            CatalogProviderItem(
                id=spec.id,
                label=spec.label,
                configured=configured,
                key_configured=configured,
                set_at=st.get("set_at"),
                is_local=False,
                is_custom=False,
                base_url=spec.base_url,
                models=[
                    CatalogModelItem(
                        id=m.id,
                        full_id=f"{spec.id}:{m.id}",
                        name=m.name,
                        description=m.description,
                        is_default=m.is_default,
                    )
                    for m in spec.models
                ],
            )
        )

    custom_cfg = prefs["custom_provider"]
    custom_st = key_statuses.get("custom", {"configured": False, "set_at": None})
    custom_ready = bool(custom_cfg.get("base_url") and custom_cfg.get("model"))
    providers.append(
        CatalogProviderItem(
            id="custom",
            label=custom_cfg.get("label") or "Custom",
            configured=custom_ready,
            key_configured=bool(custom_st.get("configured")),
            set_at=custom_st.get("set_at"),
            is_local=False,
            is_custom=True,
            base_url=custom_cfg.get("base_url") or "",
            models=(
                [
                    CatalogModelItem(
                        id=custom_cfg["model"],
                        full_id=f"custom:{custom_cfg['model']}",
                        name=custom_cfg["model"],
                        description="Custom OpenAI-compatible endpoint",
                        is_default=True,
                    )
                ]
                if custom_ready
                else []
            ),
        )
    )

    chat_local_models = filter_chat_local_models(local_models)
    local_configured = local_available and (len(chat_local_models) > 0 or len(local_models) == 0)
    providers.append(
        CatalogProviderItem(
            id="local",
            label="Local",
            configured=local_configured,
            key_configured=False,
            set_at=None,
            is_local=True,
            is_custom=False,
            base_url=local_base,
            models=[
                CatalogModelItem(
                    id=m,
                    full_id=f"local:{m}",
                    name=m,
                    description="Local OpenAI-compatible model",
                    is_default=(m == resolution.model and resolution.is_local),
                )
                for m in chat_local_models
            ],
            error=local_error,
        )
    )

    return ModelCatalogResponse(
        selection=prefs["selection"],
        priority_order=resolution.priority_order,
        active=resolution.model_dump(),
        providers=providers,
    )


@router.get("/models/catalog", response_model=ModelCatalogResponse)
async def get_models_catalog(request: Request) -> ModelCatalogResponse:
    """Return curated providers, local availability, and the active Auto/manual resolution."""
    return await _build_model_catalog(_settings(request))


@router.put("/models/preferences", response_model=ModelCatalogResponse)
async def put_models_preferences(
    body: ModelPreferencesUpdateRequest, request: Request
) -> ModelCatalogResponse:
    """Update model selection, provider priority order, or custom endpoint atomically with optional key."""
    settings_store = _settings(request)
    cleaned_custom_key: str | None = None
    if body.custom_api_key is not None:
        cleaned_custom_key = body.custom_api_key.strip()
        if not cleaned_custom_key:
            raise StudioHTTPError(
                StudioError(
                    code=StudioErrorCode.VALIDATION,
                    message="An API key cannot be empty.",
                    suggestion="Paste a valid API key, or omit it to keep no key.",
                ),
                status_code=422,
            )

    custom_payload: dict[str, str] | None = None
    if body.custom_provider is not None:
        base_url = body.custom_provider.base_url.strip()
        model = body.custom_provider.model.strip()
        label = (body.custom_provider.label or "Custom").strip() or "Custom"
        if base_url:
            parsed = urlparse(base_url)
            if parsed.scheme not in {"http", "https"} or not parsed.netloc:
                raise StudioHTTPError(
                    StudioError(
                        code=StudioErrorCode.VALIDATION,
                        message="Custom provider Base URL must be an http(s) URL with a host.",
                        suggestion="Enter a URL starting with https:// or http://.",
                    ),
                    status_code=422,
                )
            if not model:
                raise StudioHTTPError(
                    StudioError(
                        code=StudioErrorCode.VALIDATION,
                        message="Custom provider requires both a Base URL and a Model name.",
                    ),
                    status_code=422,
                )
        elif model:
            raise StudioHTTPError(
                StudioError(
                    code=StudioErrorCode.VALIDATION,
                    message="Custom provider requires both a Base URL and a Model name.",
                ),
                status_code=422,
            )
        custom_payload = {"base_url": base_url, "model": model, "label": label}

        old_custom = settings_store.get_model_preferences()["custom_provider"]
        old_origin = _origin(old_custom.get("base_url", "")) if old_custom.get("base_url") else ""
        new_origin = _origin(base_url) if base_url else ""

        prev_val, prev_origin = load_custom_provider_entry()
        secret_changed = False
        try:
            if cleaned_custom_key is not None:
                set_provider_key("custom", cleaned_custom_key, origin=new_origin)
                secret_changed = True
            elif new_origin != old_origin:
                if delete_provider_key("custom"):
                    secret_changed = True
        except SecretStoreError:
            raise StudioHTTPError(
                StudioError(
                    code=StudioErrorCode.INTERNAL,
                    message="The secret store is not writable, so the custom provider was not saved.",
                    suggestion="Check permissions on your profile directory, then try again.",
                )
            ) from None

        try:
            settings_store.update_model_preferences(
                selection=body.selection,
                provider_priority=body.provider_priority,
                custom_provider=custom_payload,
            )
        except Exception:
            if secret_changed:
                try:
                    if prev_val is not None:
                        set_provider_key("custom", prev_val, origin=prev_origin)
                    else:
                        delete_provider_key("custom")
                except SecretStoreError:
                    logging.warning(
                        "Failed to roll back custom provider key after settings write error"
                    )
            raise
    else:
        if cleaned_custom_key is not None:
            cur_base = settings_store.get_model_preferences()["custom_provider"].get("base_url", "")
            origin = _origin(cur_base) if cur_base else ""
            try:
                set_provider_key("custom", cleaned_custom_key, origin=origin)
            except SecretStoreError:
                raise StudioHTTPError(
                    StudioError(
                        code=StudioErrorCode.INTERNAL,
                        message="The secret store is not writable, so the key was not saved.",
                        suggestion="Check permissions on your profile directory, then try again.",
                    )
                ) from None
        settings_store.update_model_preferences(
            selection=body.selection,
            provider_priority=body.provider_priority,
        )

    invalidate_probe_cache()
    return await _build_model_catalog(settings_store)


@router.put("/providers/{provider_id}/key", response_model=ProviderKeyStatusResponse)
def put_provider_key(
    provider_id: str, body: ProviderKeyUpdateRequest, request: Request
) -> ProviderKeyStatusResponse:
    """Store a write-only API key for a named provider."""
    pid = _validate_provider_id(provider_id)
    value = body.value.strip()
    if not value:
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.VALIDATION,
                message="An API key cannot be empty.",
                suggestion="Paste a valid API key.",
            ),
            status_code=422,
        )
    origin: str | None = None
    if pid == "custom":
        cur_base = _settings(request).get_model_preferences()["custom_provider"].get("base_url", "")
        origin = _origin(cur_base) if cur_base else ""
    try:
        set_at = set_provider_key(pid, value, origin=origin)
    except SecretStoreError:
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.INTERNAL,
                message="The secret store is not writable, so the key was not saved.",
                suggestion="Check permissions on your profile directory, then try again.",
            )
        ) from None
    invalidate_probe_cache()
    return ProviderKeyStatusResponse(provider_id=pid, configured=True, set_at=set_at)


@router.delete("/providers/{provider_id}/key", response_model=ProviderKeyStatusResponse)
def delete_provider_key_route(provider_id: str, request: Request) -> ProviderKeyStatusResponse:
    """Remove a stored API key and revert active selection to Auto if it targeted this provider."""
    pid = _validate_provider_id(provider_id)
    try:
        delete_provider_key(pid)
        effective = provider_keys_status([pid])[pid]
    except SecretStoreError:
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.INTERNAL,
                message="The secret store is not writable, so the key was not removed.",
            )
        ) from None
    settings_store = _settings(request)
    prefs = settings_store.get_model_preferences()
    if prefs["selection"].startswith(f"{pid}:"):
        settings_store.update_model_preferences(selection="auto")
    invalidate_probe_cache()
    return ProviderKeyStatusResponse(
        provider_id=pid,
        configured=bool(effective.get("configured")),
        set_at=effective.get("set_at"),
    )


@router.get("/connectors/catalog")
def get_connectors_catalog(request: Request) -> list[dict[str, Any]]:
    return _connectors(request).catalog()


#: Connection types the Customize page offers. A2A is listed but not
#: implemented: the UI shows it disabled so the roadmap is visible.
CONNECTION_TYPES: list[dict[str, object]] = [
    {"id": "mcp", "label": "MCP servers", "available": True},
    {"id": "a2a", "label": "A2A agents", "available": False, "note": "Coming soon"},
]


def _marketplace(request: Request) -> StudioMarketplace:
    return request.app.state.marketplace


@router.get("/marketplace/servers", response_model=MarketplaceSearchResponse)
async def search_marketplace(
    request: Request,
    q: str = Query("", description="Substring to match against name, title, or summary."),
    area: str | None = Query(None, description="Capability area filter."),
    limit: int = Query(DEFAULT_LIMIT, ge=1, le=MAX_LIMIT),
) -> MarketplaceSearchResponse:
    listings, cached = await _marketplace(request).search(q, area, limit)
    return MarketplaceSearchResponse(
        listings=[MarketplaceListingOut.from_listing(item) for item in listings],
        areas=_marketplace(request).catalog_areas(),
        cached=cached,
        types=CONNECTION_TYPES,
    )


@router.get("/marketplace/featured", response_model=MarketplaceSearchResponse)
async def featured_marketplace(
    request: Request,
    limit: int = Query(6, ge=1, le=MAX_LIMIT),
) -> MarketplaceSearchResponse:
    listings = await _marketplace(request).featured(limit)
    return MarketplaceSearchResponse(
        listings=[MarketplaceListingOut.from_listing(item) for item in listings],
        areas=_marketplace(request).catalog_areas(),
        cached=False,
        types=CONNECTION_TYPES,
    )


@router.get("/search", response_model=SearchResponseOut)
def search_artifacts(
    request: Request,
    q: str = Query(
        description="Case-insensitive substring to match against every stored artifact."
    ),
) -> SearchResponseOut:
    # The local store only: there is no MCP search tool in the contract, and
    # #538 scopes this route to ODIService.search (#539 owns the UI).
    if not q.strip():
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.VALIDATION,
                message="q must not be empty",
                suggestion="Pass a non-empty q, e.g. /api/search?q=secret.",
            ),
            status_code=400,
        )
    return SearchResponseOut(**_service(request).search(q))


@router.get("/connectors")
def list_connectors(request: Request) -> list[ConnectorListItem]:
    service = _connectors(request)
    return [
        ConnectorListItem(name=config.name, kind=config.kind, enabled=config.enabled)
        for config in service.list()
    ]


@router.post("/connectors")
async def add_connector(body: AddConnectorRequest, request: Request) -> ConnectorOperationResponse:
    try:
        config = await _connectors(request).add(
            name=body.name,
            preset_id=body.preset,
            url=body.url,
            marketplace_id=body.marketplace_id,
        )
    except DuplicateConnectorError as exc:
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.CONFLICT,
                message=str(exc),
                suggestion="Pick a different name, or remove the existing connector first.",
            )
        ) from exc
    except (ValueError, UnknownPresetError) as exc:
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.VALIDATION,
                message=str(exc),
                suggestion="Choose a preset, or supply a name and a URL.",
            ),
            status_code=400,
        ) from exc
    return ConnectorOperationResponse(ok=True, name=config.name)


@router.delete("/connectors/{name}")
def delete_connector(name: str, request: Request) -> ConnectorOperationResponse:
    try:
        _connectors(request).delete(name)
    except ConnectorNotFoundError as exc:
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.NOT_FOUND,
                message=str(exc),
                suggestion="Check the connector name in Settings.",
            )
        ) from exc
    return ConnectorOperationResponse(ok=True, name=name)


@router.post("/connectors/{name}/health")
def health_connector(name: str, request: Request) -> HealthStatus:
    try:
        return _connectors(request).health(name)
    except ConnectorNotFoundError as exc:
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.NOT_FOUND,
                message=str(exc),
                suggestion="Check the connector name in Settings.",
            )
        ) from exc


@router.get("/canvas")
async def get_canvas(request: Request, mcp_url: str | None = Query(None)) -> dict:
    if _uses_mcp(request):
        if not mcp_url:
            raise StudioHTTPError(
                StudioError(
                    code=StudioErrorCode.VALIDATION,
                    message="mcp_url is required for the mcp backend",
                    suggestion="Set the MCP server URL in Settings.",
                ),
                status_code=400,
            )
        return await fetch_canvas(mcp_url)
    return fetch_local_canvas(_service(request))


@router.get("/jobs")
async def get_jobs(request: Request, mcp_url: str | None = Query(None)) -> dict:
    if _uses_mcp(request):
        result = await call_mcp_tool(_require_mcp_url(mcp_url or ""), ToolName.GET_JOBS.value, {})
        return {"ok": True, "result": _json_or_raw(result)}
    return {
        "ok": True,
        "result": [job.model_dump(mode="json") for job in _service(request).get_jobs()],
    }


@router.get("/jobs/{job_id}")
async def get_job(job_id: str, request: Request, mcp_url: str | None = Query(None)) -> dict:
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""), ToolName.GET_JOB.value, {"job_id": job_id}
        )
        return {"ok": True, "result": _json_or_raw(result)}
    job = _service(request).get_job(job_id)
    if job is None:
        raise _as_http_error(JobNotFoundError(job_id))
    return {"ok": True, "result": job.model_dump(mode="json")}


@router.get("/steps")
async def get_steps(
    request: Request,
    job_id: str | None = Query(None),
    mcp_url: str | None = Query(None),
) -> dict:
    service = _service(request)
    if _uses_mcp(request):
        target = _require_mcp_url(mcp_url or "")
        if job_id:
            result = await call_mcp_tool(target, ToolName.GET_JOB_MAP.value, {"job_id": job_id})
            return {"ok": True, "result": _json_or_raw(result)}
        jobs = _json_or_raw(await call_mcp_tool(target, ToolName.GET_JOBS.value, {}))
        job_list = jobs if isinstance(jobs, list) else []
        # One session per job via call_mcp_tool, fetched concurrently (#1421);
        # gather preserves job order in the merged steps.
        fetched = await asyncio.gather(
            *(
                call_mcp_tool(target, ToolName.GET_JOB_MAP.value, {"job_id": job["id"]})
                for job in job_list
                if isinstance(job, dict) and job.get("id")
            )
        )
        steps: list[Any] = []
        for raw_steps in fetched:
            job_steps = _json_or_raw(raw_steps)
            if isinstance(job_steps, list):
                steps.extend(job_steps)
        return {"ok": True, "result": steps}
    if job_id:
        return {
            "ok": True,
            "result": [step.model_dump(mode="json") for step in service.get_job_map(job_id)],
        }
    return {
        "ok": True,
        "result": [
            step.model_dump(mode="json")
            for job in service.get_jobs()
            for step in service.get_job_map(job.id)
        ],
    }


@router.get("/outcomes")
async def get_outcomes(
    request: Request,
    job_id: str | None = Query(None),
    step_id: str | None = Query(None),
    mcp_url: str | None = Query(None),
) -> dict:
    if _uses_mcp(request):
        target = _require_mcp_url(mcp_url or "")
        if not job_id:
            raise StudioHTTPError(
                StudioError(
                    code=StudioErrorCode.VALIDATION,
                    message="job_id is required for the mcp backend",
                    suggestion="Pass job_id, or use the local backend to list every outcome.",
                ),
                status_code=400,
            )
        arguments: dict[str, Any] = {"job_id": job_id}
        if step_id:
            arguments["step_id"] = step_id
        result = await call_mcp_tool(target, ToolName.GET_OUTCOMES.value, arguments)
        return {"ok": True, "result": _json_or_raw(result)}
    service = _service(request)
    if job_id:
        outcomes = service.get_outcomes(job_id, step_id)
    else:
        outcomes = [
            outcome
            for job in service.get_jobs()
            for outcome in service.get_outcomes(job.id, step_id)
        ]
    return {"ok": True, "result": [item.model_dump(mode="json") for item in outcomes]}


@router.get("/compare")
async def get_compare(
    request: Request,
    outcome_ids: str = Query(""),
    mcp_url: str | None = Query(None),
) -> dict:
    """Align two or three outcomes on shared axes, one row per metric.

    The ids are taken explicitly and in order, so the surface cannot compare a
    different set than the one the user saw. A missing metric renders the
    literal ``not measured``; a real recorded ``0`` stays ``0``.
    """
    ids = [item.strip() for item in outcome_ids.split(",") if item.strip()]
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""),
            ToolName.COMPARE_OUTCOMES.value,
            {"outcome_ids": ids},
        )
        return _json_or_raw(result)
    try:
        comparison = _service(request).compare_outcomes(ids)
    except Exception as exc:  # noqa: BLE001
        logging.exception('@router.get("/compare")')
        raise _as_http_error(exc) from exc
    return {
        "columns": list(comparison.columns),
        "statements": list(comparison.statements),
        "rows": [
            {"metric": row.metric, "label": row.label, "cells": list(row.cells)}
            for row in comparison.rows
        ],
    }


@router.post("/decisions")
async def post_decision(body: RecordDecisionRequest, request: Request) -> dict:
    """Record a decision, optionally superseding an earlier one.

    The transport is all this adds: the service validates the rationale, the
    chosen and rejected ids, and the supersession, so the CLI and this route
    cannot disagree about what a valid decision is.
    """
    decided_at = body.decided_at or datetime.now(timezone.utc).isoformat()
    rejected = [{"outcome_id": item.outcome_id, "reason": item.reason} for item in body.rejected]
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(body.mcp_url),
            ToolName.RECORD_DECISION.value,
            {
                "job_id": body.job_id,
                "chosen_outcome_ids": body.chosen_outcome_ids,
                "rationale": body.rationale,
                "decided_by": body.decided_by,
                "decided_at": decided_at,
                "rejected": rejected,
                "confidence": body.confidence.value,
                "supersedes": body.supersedes,
            },
        )
        return _payload_from_text(result)
    try:
        decision = _service(request).record_decision(
            job_id=body.job_id,
            chosen_outcome_ids=body.chosen_outcome_ids,
            rationale=body.rationale,
            decided_by=body.decided_by,
            decided_at=decided_at,
            rejected=[Rejection(**item) for item in rejected],
            confidence=body.confidence,
            supersedes=body.supersedes,
        )
    except Exception as exc:  # noqa: BLE001
        logging.exception('@router.post("/decisions")')
        raise _as_http_error(exc) from exc
    return decision.model_dump(mode="json")


@router.get("/decisions")
async def get_decisions(
    request: Request, job_id: str = Query(...), mcp_url: str | None = Query(None)
) -> list[dict]:
    """The decision history for a job, oldest first, superseded entries kept."""
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""), ToolName.LIST_DECISIONS.value, {"job_id": job_id}
        )
        return _json_or_raw(result)
    try:
        decisions = _service(request).list_decisions(job_id)
    except Exception as exc:  # noqa: BLE001
        logging.exception('@router.get("/decisions")')
        raise _as_http_error(exc) from exc
    return [decision.model_dump(mode="json") for decision in decisions]


@router.get("/roadmap")
async def get_roadmap(
    request: Request,
    job_id: str = Query(...),
    horizon: int = Query(4),
    today: str | None = Query(None),
    mcp_url: str | None = Query(None),
) -> dict:
    """The derived outcome roadmap for a job, from its recorded decisions.

    A view over the decision log, not a store: entries are grouped by the
    quarter of the decision date in UTC. Undecided outcomes are excluded and
    counted, and a baseline nobody measured renders ``not measured`` — never
    ``0``. ``today`` pins the window so a caller's view is reproducible.
    """
    pinned: date | None = None
    if today:
        try:
            pinned = date.fromisoformat(today)
        except ValueError as exc:
            raise HTTPException(
                status_code=422,
                detail={
                    "error": "validation_error",
                    "message": "today must be an ISO-8601 date",
                },
            ) from exc
    if _uses_mcp(request):
        arguments: dict[str, Any] = {"job_id": job_id, "horizon": horizon}
        if today:
            arguments["today"] = today
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""), ToolName.GET_ROADMAP.value, arguments
        )
        return _json_or_raw(result)
    try:
        roadmap = _service(request).build_roadmap(job_id, horizon=horizon, today=pinned)
    except Exception as exc:  # noqa: BLE001
        logging.exception('@router.get("/roadmap")')
        raise _as_http_error(exc) from exc
    return {
        "entries": [
            {
                "period": entry.period,
                "outcome_id": entry.outcome_id,
                "statement": entry.statement,
                "decision_id": entry.decision_id,
                "baseline": entry.baseline,
                "target": entry.target,
            }
            for entry in roadmap.entries
        ],
        "undecided_count": roadmap.undecided_count,
        "horizon_excluded_count": roadmap.horizon_excluded_count,
        "superseded_excluded_count": roadmap.superseded_excluded_count,
        "horizon": roadmap.horizon,
        "exclusion_note": roadmap.exclusion_note(),
    }


@router.post("/decisions/review")
async def post_decision_review(body: ReviewDecisionRequest, request: Request) -> dict:
    """Re-examine a past decision against today's numbers.

    A read-only projection: it writes nothing, not even a review record. Each
    chosen outcome is improved, degraded, no change, no evidence, or orphaned.
    ``today`` is supplied so the elapsed-days figure is reproducible.
    """
    if body.today:
        try:
            today = date.fromisoformat(body.today)
        except ValueError as exc:
            raise StudioHTTPError(
                StudioError(
                    code=StudioErrorCode.VALIDATION, message="today must be an ISO-8601 date"
                ),
                status_code=422,
            ) from exc
    else:
        today = datetime.now(timezone.utc).date()
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(body.mcp_url),
            ToolName.REVIEW_DECISION.value,
            {"decision_id": body.decision_id, "today": today.isoformat()},
        )
        return _payload_from_text(result)
    try:
        review = _service(request).review_decision(body.decision_id, today=today)
    except Exception as exc:  # noqa: BLE001
        logging.exception('@router.post("/decisions/review")')
        raise _as_http_error(exc) from exc
    return {
        "decision_id": review.decision_id,
        "job_id": review.job_id,
        "decided_at": review.decided_at,
        "days_elapsed": review.days_elapsed,
        "stale": review.stale,
        "summary": review.summary(),
        "outcomes": [
            {
                "outcome_id": o.outcome_id,
                "statement": o.statement,
                "state": o.state,
                "satisfaction_change": o.satisfaction_change,
                "importance_change": o.importance_change,
                "opportunity_change": o.opportunity_change,
            }
            for o in review.outcomes
        ],
    }


@router.post("/decisions/memo")
async def post_decision_memo(body: RenderMemoRequest, request: Request) -> dict:
    """Assemble the decision memo from what is already recorded.

    A read-only projection: it writes nothing and invokes no provider. Every
    section is a projection of rows that already exist; a missing one is omitted
    with a one-line reason, never placeholder prose and never a zero.

    ``format=html`` returns the same facts as a standalone, printable document
    that carries the supplied timestamp and the store's schema version, so the
    Studio's download action and the CLI export share one projection.
    """
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(body.mcp_url),
            ToolName.RENDER_MEMO.value,
            {"decision_id": body.decision_id},
        )
        return {"decision_id": body.decision_id, "markdown": _payload_from_text(result)}
    try:
        memo = _service(request).build_memo(body.decision_id)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    if body.format == "html":
        document = render_memo_html(
            memo,
            source=f"decision {body.decision_id}",
            generated_at=body.generated_at or datetime.now(timezone.utc).isoformat(),
            schema_version=SCHEMA_VERSION,
        )
        return {
            "decision_id": memo.decision_id,
            "format": "html",
            "markdown": render_memo_markdown(memo),
            "html": document,
            "filename": f"decision-{memo.decision_id}.html",
            "schema_version": SCHEMA_VERSION,
        }
    return {
        "decision_id": memo.decision_id,
        "format": "md",
        "markdown": render_memo_markdown(memo),
        "filename": f"decision-{memo.decision_id}.md",
        "schema_version": SCHEMA_VERSION,
    }


@router.get("/decisions/{decision_id}/message")
async def get_decision_message(
    decision_id: str,
    request: Request,
    channel: str = Query("slack"),
    link: str | None = Query(None),
    mcp_url: str = Query(""),
) -> dict:
    """Cut the decision's memo to a short, pasteable stakeholder message.

    A read-only projection: it writes nothing and sends nothing. The largest
    unknown is never dropped for length; a budget that cannot fit it is a 422,
    not a silently caveat-free message.
    """
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url),
            ToolName.RENDER_STAKEHOLDER_MESSAGE.value,
            {"decision_id": decision_id, "channel": channel, "link": link},
        )
        return _payload_from_text(result)
    try:
        message = _service(request).build_stakeholder_message(
            decision_id, channel=channel, link=link
        )
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return {
        "decision_id": decision_id,
        "channel": message.channel,
        "subject": message.subject,
        "body": message.body,
        "word_count": message.word_count,
        "dropped": list(message.dropped),
    }


@router.get("/outcomes/{outcome_id}/history")
async def get_outcome_history(
    outcome_id: str, request: Request, mcp_url: str | None = Query(None)
) -> dict:
    """Return an outcome's accepted score snapshots, oldest first.

    Snapshots carry the score and its sample/method companions. The signed delta
    is served separately at ``/outcomes/{id}/delta`` so this list shape stays
    identical across the local and MCP backends.
    """
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""),
            ToolName.GET_OUTCOME_HISTORY.value,
            {"outcome_id": outcome_id},
        )
        return {"ok": True, "result": _json_or_raw(result)}
    try:
        snapshots = _service(request).get_score_history(outcome_id)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return {"ok": True, "result": [snapshot.model_dump(mode="json") for snapshot in snapshots]}


@router.get("/outcomes/{outcome_id}/delta")
async def get_outcome_delta(
    outcome_id: str,
    request: Request,
    since: str | None = Query(None),
    mcp_url: str | None = Query(None),
) -> dict | None:
    """Return the signed change across an outcome's snapshots (B6.1).

    ``since`` chooses the baseline (the last snapshot at or before it; the
    earliest when omitted). ``direction`` is the product's sign rule, so a
    consumer never invents an "improvement" from a bare number. An outcome
    with no recorded history has no delta: ``null``, never a fabricated zero.
    """
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""),
            ToolName.GET_OUTCOME_DELTA.value,
            {"outcome_id": outcome_id, **({"since": since} if since else {})},
        )
        return {"ok": True, "result": _json_or_raw(result)}
    try:
        service = _service(request)
        if service.get_outcome(outcome_id) is None:
            raise OutcomeNotFoundError(outcome_id)
        history = service.list_score_snapshots(outcome_id)
        if not history:
            return {"ok": True, "result": None}
        if since is not None:
            delta = service.get_outcome_delta(outcome_id, since)
            return {
                "ok": True,
                "result": {
                    "outcome_id": delta.outcome_id,
                    "importance": delta.importance,
                    "satisfaction": delta.satisfaction,
                    "opportunity": delta.opportunity,
                    "direction": delta.direction,
                },
            }
        baseline, latest = history[0], history[-1]

        def _diff(after, before):
            return None if after is None or before is None else after - before

        opportunity = _diff(latest.opportunity_score, baseline.opportunity_score)
        if opportunity is None or abs(opportunity) <= 1e-9:
            direction = "flat"
        else:
            direction = "up" if opportunity > 0 else "down"
        return {
            "ok": True,
            "result": {
                "outcome_id": latest.outcome_id,
                "importance": _diff(latest.importance, baseline.importance),
                "satisfaction": _diff(latest.satisfaction, baseline.satisfaction),
                "opportunity": opportunity,
                "direction": direction,
            },
        }
    except Exception as exc:  # noqa: BLE001
        logging.exception("delta failed for outcome %s", outcome_id)
        raise _as_http_error(exc) from exc


@router.post("/bets")
async def post_bet(body: RecordBetRequest, request: Request) -> dict:
    """Record a bet, capturing its baseline at creation."""
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(body.mcp_url),
            ToolName.RECORD_BET.value,
            {
                "decision_id": body.decision_id,
                "outcome_id": body.outcome_id,
                "hypothesis": body.hypothesis,
                "target": body.target,
                "measure_by": body.measure_by,
                "baseline": body.baseline,
            },
        )
        return _payload_from_text(result)
    try:
        bet = _service(request).record_bet(
            decision_id=body.decision_id,
            outcome_id=body.outcome_id,
            hypothesis=body.hypothesis,
            target=body.target,
            measure_by=body.measure_by,
            baseline=body.baseline,
        )
    except Exception as exc:  # noqa: BLE001
        logging.exception('@router.post("/bets")')
        raise _as_http_error(exc) from exc
    return bet.model_dump(mode="json")


@router.get("/bets")
async def get_bets(
    request: Request,
    job_id: str | None = Query(None),
    decision_id: str | None = Query(None),
    mcp_url: str | None = Query(None),
) -> list[dict]:
    if _uses_mcp(request):
        arguments: dict[str, Any] = {}
        if job_id:
            arguments["job_id"] = job_id
        if decision_id:
            arguments["decision_id"] = decision_id
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""), ToolName.LIST_BETS.value, arguments
        )
        return _json_or_raw(result)
    try:
        bets = _service(request).list_bets(job_id=job_id, decision_id=decision_id)
    except Exception as exc:  # noqa: BLE001
        logging.exception('@router.get("/bets")')
        raise _as_http_error(exc) from exc
    return [b.model_dump(mode="json") for b in bets]


@router.post("/bets/{bet_id}/advance")
async def post_bet_advance(bet_id: str, body: AdvanceBetRequest, request: Request) -> dict:
    """Move a bet to a new status, refusing an illegal transition."""
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(body.mcp_url),
            ToolName.ADVANCE_BET.value,
            {"bet_id": bet_id, "status": body.status.value, "at": body.at},
        )
        return _payload_from_text(result)
    try:
        bet = _service(request).advance_bet(bet_id, body.status, at=body.at)
    except Exception as exc:  # noqa: BLE001
        logging.exception('@router.post("/bets/{bet_id}/advance")')
        raise _as_http_error(exc) from exc
    return bet.model_dump(mode="json")


@router.post("/segments")
async def post_segment(body: AddSegmentRequest, request: Request) -> dict:
    """Create a segment from its member outcomes."""
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(body.mcp_url),
            ToolName.ADD_SEGMENT.value,
            {
                "job_id": body.job_id,
                "name": body.name,
                "criterion": body.criterion,
                "outcome_ids": body.outcome_ids,
                "notes": body.notes,
                "origin": body.origin.value,
            },
        )
        return _payload_from_text(result)
    try:
        segment = _service(request).add_segment(
            job_id=body.job_id,
            name=body.name,
            criterion=body.criterion,
            outcome_ids=body.outcome_ids,
            notes=body.notes,
            origin=body.origin,
        )
    except Exception as exc:  # noqa: BLE001
        logging.exception('@router.post("/segments")')
        raise _as_http_error(exc) from exc
    return segment.model_dump(mode="json")


@router.get("/segments/{segment_id}")
async def get_segment(segment_id: str, request: Request, mcp_url: str | None = Query(None)) -> dict:
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""), ToolName.GET_SEGMENT.value, {"segment_id": segment_id}
        )
        return _json_or_raw(result)
    try:
        segment = _service(request).get_segment(segment_id)
    except Exception as exc:  # noqa: BLE001
        logging.exception('@router.get("/segments/{segment_id}")')
        raise _as_http_error(exc) from exc
    if segment is None:
        raise _as_http_error(SegmentNotFoundError(segment_id))
    return segment.model_dump(mode="json")


@router.delete("/segments/{segment_id}")
async def delete_segment(
    segment_id: str, request: Request, mcp_url: str | None = Query(None)
) -> dict:
    """Delete a segment. Outcomes are never touched."""
    if _uses_mcp(request):
        await call_mcp_tool(
            _require_mcp_url(mcp_url or ""),
            ToolName.DELETE_SEGMENT.value,
            {"segment_id": segment_id},
        )
        return {"deleted": segment_id}
    try:
        _service(request).delete_segment(segment_id)
    except Exception as exc:  # noqa: BLE001
        logging.exception('@router.delete("/segments/{segment_id}")')
        raise _as_http_error(exc) from exc
    return {"deleted": segment_id}


@router.get("/segments/{segment_id}/profile")
async def get_segment_profile(
    segment_id: str, request: Request, mcp_url: str | None = Query(None)
) -> dict:
    """Read a segment's servability: underserved vs overserved, kept separate."""
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""),
            ToolName.GET_SEGMENT_PROFILE.value,
            {"segment_id": segment_id},
        )
        return _json_or_raw(result)
    try:
        profile = _service(request).segment_profile(segment_id)
    except Exception as exc:  # noqa: BLE001
        logging.exception('@router.get("/segments/{segment_id}/profile")')
        raise _as_http_error(exc) from exc
    return {
        "segment_id": profile.segment_id,
        "segment_name": profile.segment_name,
        "total_members": profile.total_members,
        "measured_count": profile.measured_count,
        "unscored_count": profile.unscored_count,
        "missing_count": profile.missing_count,
        "underserved_count": profile.underserved_count,
        "appropriate_count": profile.appropriate_count,
        "overserved_count": profile.overserved_count,
        "top_underserved": [
            {"outcome_id": e.outcome_id, "statement": e.statement, "score": e.score, "band": e.band}
            for e in profile.top_underserved
        ],
        "top_overserved": [
            {"outcome_id": e.outcome_id, "statement": e.statement, "score": e.score, "band": e.band}
            for e in profile.top_overserved
        ],
        "measured_ratio": profile.measured_ratio,
        "gaps": list(profile.gaps),
    }


@router.get("/jobs/{job_id}/segment-candidates")
async def get_segment_candidates(job_id: str, request: Request) -> dict:
    """Propose segment candidates from the scores. Writes nothing."""
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(request.query_params.get("mcp_url", "")),
            ToolName.SUGGEST_SEGMENTS.value,
            {"job_id": job_id},
        )
        return _payload_from_text(result)
    try:
        candidates = _service(request).suggest_segments(job_id)
    except Exception as exc:  # noqa: BLE001
        logging.exception('@router.get("/jobs/{job_id}/segment-candidates")')
        raise _as_http_error(exc) from exc
    return {
        "candidates": [
            {
                "name": c.name,
                "members": list(c.members),
                "rationale": c.rationale,
                "evidence_count": c.evidence_count,
                "segment": c.segment,
                "decile": c.decile,
                "fingerprint": c.fingerprint,
            }
            for c in candidates.candidates
        ],
        "reason": candidates.reason,
    }


@router.post("/segment-candidates/accept")
async def post_accept_segment_candidate(
    body: AcceptSegmentCandidateRequest, request: Request
) -> dict:
    """Accept a suggested candidate into a segment."""
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(body.mcp_url),
            ToolName.ACCEPT_SEGMENT_CANDIDATE.value,
            {
                "job_id": body.job_id,
                "fingerprint": body.fingerprint,
                "name": body.name,
                "criterion": body.criterion,
            },
        )
        return _payload_from_text(result)
    try:
        segment = _service(request).accept_segment_candidate(
            job_id=body.job_id,
            fingerprint=body.fingerprint,
            name=body.name,
            criterion=body.criterion,
        )
    except Exception as exc:  # noqa: BLE001
        logging.exception('@router.post("/segment-candidates/accept")')
        raise _as_http_error(exc) from exc
    return segment.model_dump(mode="json")


@router.post("/segments/{segment_id}/strategy")
async def post_strategy(segment_id: str, body: ChooseStrategyRequest, request: Request) -> dict:
    """Record a strategy for a segment, refusing one its data does not support."""
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(body.mcp_url),
            ToolName.CHOOSE_STRATEGY.value,
            {
                "segment_id": segment_id,
                "kind": body.kind.value,
                "rationale": body.rationale,
                "expected_effect": body.expected_effect,
                "chosen_at": body.chosen_at,
                "rejected": body.rejected,
            },
        )
        return _payload_from_text(result)
    try:
        strategy = _service(request).choose_strategy(
            segment_id=segment_id,
            kind=body.kind,
            rationale=body.rationale,
            expected_effect=body.expected_effect,
            chosen_at=body.chosen_at,
            rejected=body.rejected,
        )
    except Exception as exc:  # noqa: BLE001
        logging.exception('@router.post("/segments/{segment_id}/strategy")')
        raise _as_http_error(exc) from exc
    return strategy.model_dump(mode="json")


@router.get("/strategies")
async def get_strategies(
    request: Request,
    segment_id: str | None = Query(None),
    mcp_url: str | None = Query(None),
) -> list[dict]:
    if _uses_mcp(request):
        arguments: dict[str, Any] = {}
        if segment_id:
            arguments["segment_id"] = segment_id
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""), ToolName.LIST_STRATEGIES.value, arguments
        )
        return _json_or_raw(result)
    try:
        strategies = _service(request).list_strategies(segment_id)
    except Exception as exc:  # noqa: BLE001
        logging.exception('@router.get("/strategies")')
        raise _as_http_error(exc) from exc
    return [s.model_dump(mode="json") for s in strategies]


@router.get("/outcomes/search", response_model=dict[str, Any])
async def search_outcomes_api(
    request: Request,
    text: str | None = Query(None),
    stage: str | None = Query(None),
    theme_ids: Annotated[list[str] | None, Query()] = None,
    confidence: str | None = Query(None),
    tags: Annotated[list[str] | None, Query()] = None,
    min_score: float | None = Query(None),
    max_score: float | None = Query(None),
    job_id: str | None = Query(None),
    include_children: bool = Query(False),
    sort: str = Query("opportunity_score"),
    limit: int | None = Query(None),
    offset: int = Query(0),
    mcp_url: str | None = Query(None),
) -> dict[str, Any]:
    """Narrow the library the way the terminal does, and get the same answer.

    The body is the contract's own ``{items, total, facets}``, so a query spelled
    the same here and in ``agentic-odi desired-outcomes search`` returns identical
    ids, totals, and facet counts. ``job_id`` is optional on purpose: searching
    across every job is a request, not a missing parameter. ``include_children``
    lets each named theme stand for the themes filed under it too, which is the
    same subtree the theme's rollup counts.
    """
    filters = {
        "text": text,
        "stage": stage,
        "confidence": confidence,
        "min_score": min_score,
        "max_score": max_score,
        "job_id": job_id,
        "limit": limit,
    }
    arguments: dict[str, Any] = {key: value for key, value in filters.items() if value is not None}
    if theme_ids:
        arguments["theme_ids"] = list(theme_ids)
    if tags:
        arguments["tags"] = list(tags)
    if include_children:
        arguments["include_children"] = True
    if sort != "opportunity_score":
        arguments["sort"] = sort
    if offset:
        arguments["offset"] = offset
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""), ToolName.SEARCH_OUTCOMES.value, arguments
        )
        payload = _json_or_raw(result)
        return payload if isinstance(payload, dict) else {}
    try:
        return _service(request).search_outcomes(**arguments)
    except Exception as exc:  # noqa: BLE001
        logging.exception('@router.get("/outcomes/search")')
        raise _as_http_error(exc) from exc


#: A server that stopped answering ends an import run; one that refused a row does not.
_ABORT_CODES = {StudioErrorCode.MCP_UNREACHABLE, StudioErrorCode.LLM_UNREACHABLE}


def _import_failure(error: StudioError) -> OdiError:
    """Choose the loop's reaction to an MCP failure from the code the transport gave."""
    if error.code in _ABORT_CODES or error.retryable:
        return ImportAbortedError(error.message)
    return OdiError(error.message)


def _mcp_call(mcp_url: str, tool: str, arguments: dict[str, Any]) -> str:
    """One MCP tool call from synchronous code: the same bridge the connector
    health check uses, so the threadpool route needs no loop of its own."""
    try:
        return asyncio.run(call_mcp_tool(mcp_url, tool, arguments))
    except StudioHTTPError as exc:
        raise _import_failure(exc.error) from exc


def _mcp_rows(mcp_url: str, tool: str, arguments: dict[str, Any]) -> list[Any]:
    payload = _json_or_raw(_mcp_call(mcp_url, tool, arguments))
    return payload if isinstance(payload, list) else []


def _require_job_over_mcp(mcp_url: str, job_id: str) -> None:
    """An unknown job is a mistake about the request, not about a row.

    The run has no file to talk about yet, so it answers with the 404 every other
    outcome route gives rather than a report holding one refusal.
    """
    payload = _payload_from_text(_mcp_call(mcp_url, ToolName.GET_JOB.value, {"job_id": job_id}))
    if "id" not in payload:
        raise JobNotFoundError(job_id)


class McpImportTarget:
    """The import loop's door to a remote MCP server.

    The five calls are the tools an outcome already answers to — ``list_themes``,
    ``get_job_map``, ``get_outcomes``, ``add_outcome``, ``assign_theme`` — so an
    upload files exactly what the terminal files and no import-shaped tool enters
    the contract. The claim-check bridge is the CLI's: a row carrying scores is
    written with ``manual_claim_check``, because a spreadsheet is not an interview.
    """

    def __init__(self, mcp_url: str) -> None:
        self.mcp_url = mcp_url

    def themes(self, job_id: str) -> list[Theme]:
        rows = _mcp_rows(self.mcp_url, ToolName.LIST_THEMES.value, {"job_id": job_id})
        return [Theme.model_validate(row) for row in rows]

    def steps(self, job_id: str) -> list[Step]:
        rows = _mcp_rows(self.mcp_url, ToolName.GET_JOB_MAP.value, {"job_id": job_id})
        return [Step.model_validate(row) for row in rows]

    def existing_statements(self, job_id: str) -> list[str]:
        rows = _mcp_rows(self.mcp_url, ToolName.GET_OUTCOMES.value, {"job_id": job_id})
        return [str(row.get("statement", "")) for row in rows if isinstance(row, dict)]

    def add_outcome(
        self,
        job_id: str,
        row: ImportRow,
        claim_check: ClaimCheck | None,
        step_id: str | None,
    ) -> str:
        arguments: dict[str, Any] = {"job_id": job_id, "statement": row.statement}
        if row.importance is not None:
            arguments["importance"] = row.importance
        if row.satisfaction is not None:
            arguments["satisfaction"] = row.satisfaction
        if step_id is not None:
            arguments["step_id"] = step_id
        if claim_check is not None:
            arguments["claim_check"] = claim_check.model_dump(mode="json")
        payload = _payload_from_text(_mcp_call(self.mcp_url, ToolName.ADD_OUTCOME.value, arguments))
        return str(payload["id"])

    def assign_theme(self, outcome_ids: list[str], theme_id: str) -> None:
        _mcp_call(
            self.mcp_url,
            ToolName.ASSIGN_THEME.value,
            {"outcome_ids": outcome_ids, "theme_id": theme_id},
        )


@router.post("/outcomes/import", response_model=dict[str, Any])
def import_outcomes_api(
    request: Request,
    file: Annotated[UploadFile, File()],
    job_id: str = Form(...),
    sheet: str = Form(""),
    dry_run: bool = Form(False),
    mcp_url: str = Form(""),
) -> dict[str, Any]:
    """Import a spreadsheet of desired Outcomes into one Job.

    The body is ``ImportReport``'s own dictionary — ``created`` with a line number
    and an outcome id per row, ``refused`` with the service's own sentence per bad
    row, the theme names that matched nothing or matched two, the columns read and
    ignored, and ``aborted`` when the server stopped answering — so the Studio
    shows what the terminal shows. A bad row is a 200 with a reason; a bad request
    (no file, an unknown job, a name that is not a spreadsheet this build can read)
    is the 422 or 404 or 400 every other outcome route gives.

    The uploaded file's name picks the reader, the same way the terminal's does, so
    a ``.xlsx`` needs no extra field; ``sheet`` names the tab when the workbook
    holds rows in more than one and refuses to guess.
    """
    try:
        if _uses_mcp(request):
            mcp_url = _require_mcp_url(mcp_url)
            _require_job_over_mcp(mcp_url, job_id)
            target: ImportTarget = McpImportTarget(mcp_url)
        else:
            if _service(request).get_job(job_id) is None:
                raise JobNotFoundError(job_id)
            target = ServiceImportTarget(_service(request))
        #: The name is read before the bytes are: a file this build cannot open is a mistake
        #: about the request, and no part of it can be a row's fault.
        fmt = format_for_name(file.filename or "")
        table = parse_outcome_table(file.file.read(), fmt=fmt, sheet=sheet or None)
        report = import_outcomes(table, target, job_id=job_id, dry_run=dry_run)
    except StudioHTTPError:
        raise
    except JobNotFoundError:
        # Built from the request's own id, so the answer carries no
        # exception text the store happened to raise with.
        raise StudioHTTPError(
            StudioError(code=StudioErrorCode.NOT_FOUND, message=f"Job not found: {job_id}"),
            status_code=404,
        ) from None
    except OdiError as exc:
        status = error_status(exc)
        raise StudioHTTPError(
            StudioError(code=code_for_status(status), message="Import failed."),
            status_code=status,
        ) from None
    except Exception:  # noqa: BLE001
        logging.exception('@router.post("/outcomes/import")')
        raise StudioHTTPError(
            StudioError(code=StudioErrorCode.INTERNAL, message="Import failed unexpectedly."),
            status_code=500,
        ) from None
    return report.as_dict()


@router.post("/jobs")
async def post_job(body: CreateJobRequest, request: Request) -> dict:
    """Create a Job — works with the model offline because it is manual."""
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(body.mcp_url),
            ToolName.ADD_JOB.value,
            {"name": body.name, "description": body.description},
        )
        return _payload_from_text(result)
    try:
        job = _service(request).add_job(name=body.name, description=body.description)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return job.model_dump(mode="json")


@router.patch("/jobs/{job_id}")
async def patch_job(job_id: str, body: UpdateJobRequest, request: Request) -> dict:
    updates = body.model_dump(exclude_none=True, exclude={"mcp_url"})
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(body.mcp_url),
            ToolName.UPDATE_JOB.value,
            {"job_id": job_id, **updates},
        )
        return _payload_from_text(result)
    try:
        job = _service(request).update_job(job_id, updates)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return job.model_dump(mode="json")


@router.delete("/jobs/{job_id}")
async def delete_job(job_id: str, request: Request, mcp_url: str | None = Query(None)) -> dict:
    if _uses_mcp(request):
        await call_mcp_tool(
            _require_mcp_url(mcp_url or ""), ToolName.DELETE_JOB.value, {"job_id": job_id}
        )
        return {"deleted": job_id}
    try:
        _service(request).delete_job(job_id)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return {"deleted": job_id}


@router.post("/steps")
async def post_step(body: AddStepRequest, request: Request) -> dict:
    if _uses_mcp(request):
        args = {"job_id": body.job_id, "name": body.name, "order": body.order}
        if body.stage is not None:
            args["stage"] = body.stage.value
        if body.allow_empty_job_map:
            args["allow_empty_job_map"] = True
        result = await call_mcp_tool(
            _require_mcp_url(body.mcp_url),
            ToolName.ADD_STEP.value,
            args,
        )
        return _payload_from_text(result)
    try:
        step = _service(request).add_step(
            job_id=body.job_id,
            name=body.name,
            order=body.order,
            stage=body.stage,
            allow_empty_job_map=body.allow_empty_job_map,
        )
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return step.model_dump(mode="json")


@router.patch("/steps/{step_id}")
async def patch_step(step_id: str, body: UpdateStepRequest, request: Request) -> dict:
    updates = body.model_dump(exclude_none=True, exclude={"mcp_url"})
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(body.mcp_url),
            ToolName.UPDATE_STEP.value,
            {"step_id": step_id, **updates},
        )
        return _payload_from_text(result)
    try:
        step = _service(request).update_step(step_id, updates)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return step.model_dump(mode="json")


@router.delete("/steps/{step_id}")
async def delete_step(step_id: str, request: Request, mcp_url: str | None = Query(None)) -> dict:
    if _uses_mcp(request):
        await call_mcp_tool(
            _require_mcp_url(mcp_url or ""), ToolName.DELETE_STEP.value, {"step_id": step_id}
        )
        return {"deleted": step_id}
    try:
        _service(request).delete_step(step_id)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return {"deleted": step_id}


@router.post("/outcomes")
async def post_outcome(body: AddOutcomeRequest, request: Request) -> dict:
    #: This endpoint is the by-hand capture path. A person typing two numbers is
    #: not an interview, so a score with no supplied check is recorded as an
    #: unverified one that says so — never as an interrogated score. The agent's
    #: own writes go through the MCP tool directly and are gated there.
    #:
    #: The idempotency middleware replays a repeated key from its stored
    #: receipt. Refuse an overlong capture key before anything is written.
    idempotency_key = (request.headers.get("Idempotency-Key") or "").strip()
    if len(idempotency_key) > MAX_IDEMPOTENCY_KEY_LENGTH:
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.VALIDATION,
                message=(
                    f"Idempotency-Key must be at most {MAX_IDEMPOTENCY_KEY_LENGTH} characters."
                ),
            )
        )
    if idempotency_key:
        already_stored = _memory(request).get_idempotent_outcome(idempotency_key)
        if already_stored is not None:
            return already_stored
    claim_check = body.claim_check
    if claim_check is None and (body.importance is not None or body.satisfaction is not None):
        claim_check = manual_claim_check()
    arguments: dict[str, Any] = {
        "job_id": body.job_id,
        "statement": body.statement,
    }
    if body.importance is not None:
        arguments["importance"] = body.importance
    if body.satisfaction is not None:
        arguments["satisfaction"] = body.satisfaction
    if body.step_id is not None:
        arguments["step_id"] = body.step_id
    if claim_check is not None:
        arguments["claim_check"] = claim_check.model_dump(mode="json")
    if body.importance_n is not None:
        arguments["importance_n"] = body.importance_n
    if body.satisfaction_n is not None:
        arguments["satisfaction_n"] = body.satisfaction_n
    if body.score_method is not None:
        arguments["score_method"] = body.score_method
    if body.note is not None:
        arguments["note"] = body.note
    if _uses_mcp(request):
        payload = {"job_id": body.job_id, "statement": body.statement}
        payload.update({k: v for k, v in arguments.items() if k not in ("job_id", "statement")})
        result = await call_mcp_tool(
            _require_mcp_url(body.mcp_url),
            ToolName.ADD_OUTCOME.value,
            payload,
        )
        created = _payload_from_text(result)
    else:
        try:
            outcome = _service(request).add_outcome(
                job_id=body.job_id,
                statement=body.statement,
                importance=body.importance,
                satisfaction=body.satisfaction,
                step_id=body.step_id,
                importance_n=body.importance_n,
                satisfaction_n=body.satisfaction_n,
                score_method=body.score_method,
                note=body.note,
                claim_check=claim_check,
            )
        except Exception as exc:  # noqa: BLE001
            raise _as_http_error(exc) from exc
        created = outcome.model_dump(mode="json")
    if idempotency_key:
        memory = _memory(request)
        memory.remember_idempotent_outcome(idempotency_key, created)
        #: Two requests can race the same key; the first stored outcome is the
        #: one every replay reads back, so both callers agree.
        first = memory.get_idempotent_outcome(idempotency_key)
        if first is not None:
            return first
    return created


@router.patch("/outcomes/{outcome_id}")
async def patch_outcome(outcome_id: str, body: UpdateOutcomeRequest, request: Request) -> dict:
    updates = body.model_dump(exclude_none=True, exclude={"mcp_url", "at", "note"})
    note = body.note
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(body.mcp_url),
            ToolName.UPDATE_OUTCOME.value,
            {"outcome_id": outcome_id, "at": body.at, "note": note, **updates},
        )
        return _payload_from_text(result)
    try:
        outcome = _service(request).update_outcome(outcome_id, updates, at=body.at, note=note)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return outcome.model_dump(mode="json")


@router.patch("/outcomes/{outcome_id}/value")
async def set_outcome_value(
    outcome_id: str, body: SetOutcomeValueRequest, request: Request
) -> dict:
    """Record what an opportunity is worth, with its unit and its basis (W1).

    A separate route, not a patch field, because setting a value is a distinct
    act from editing a statement and the basis rules differ. A market or pilot
    basis without a source is refused by the service, so the API and CLI agree.
    """
    payload = body.model_dump(exclude={"mcp_url"})
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(body.mcp_url),
            ToolName.SET_OUTCOME_VALUE.value,
            {"outcome_id": outcome_id, **payload},
        )
        return _payload_from_text(result)
    try:
        outcome = _service(request).set_outcome_value(outcome_id, **payload)
    except Exception as exc:  # noqa: BLE001
        logging.exception('@router.patch("/outcomes/{outcome_id}/value")')
        raise _as_http_error(exc) from exc
    return outcome.model_dump(mode="json")


@router.get("/outcomes/{outcome_id}/interval")
async def get_outcome_interval(
    outcome_id: str, request: Request, mcp_url: str | None = Query(None)
) -> dict:
    """Return an outcome's stored band and its provenance (B3.2).

    ``band: null`` means the score carries no band at all — an estimate or an
    unscored outcome — which is a distinct state from a zero-width band. A
    stored band reports the sample, seed, confidence level, method and
    computed-at it was recorded with, plus whether a later snapshot moved the
    score it came from, so a consumer never presents a stale band as current.
    """
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""),
            ToolName.GET_OUTCOME_INTERVAL.value,
            {"outcome_id": outcome_id},
        )
        return {"ok": True, "result": _json_or_raw(result)}
    try:
        provenance = _service(request).get_outcome_interval(outcome_id)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    if provenance is None:
        return {"ok": True, "result": {"outcome_id": outcome_id, "band": None}}
    return {
        "ok": True,
        "result": {
            "outcome_id": provenance.outcome_id,
            "band": {
                "low": provenance.low,
                "high": provenance.high,
                "n": provenance.n,
                "confidence_level": provenance.confidence_level,
                "seed": provenance.seed,
                "method": provenance.method,
                "computed_at": provenance.computed_at,
                "stale": provenance.stale,
            },
        },
    }


@router.get("/outcomes/{outcome_id}/inputs")
async def get_outcome_inputs(
    outcome_id: str, request: Request, mcp_url: str | None = Query(None)
) -> dict:
    """Return the paired survey inputs a stored band was reproduced from (B3.1).

    ``inputs: null`` means no input set is retained — a legacy or aggregate-only
    outcome — which is a distinct state from a retained set and never an empty
    list that would read as zero responses. Each input carries only an opaque
    per-pair token and the two numbers, so the read shape is de-identified.
    """
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""),
            ToolName.GET_OUTCOME_INPUTS.value,
            {"outcome_id": outcome_id},
        )
        return {"ok": True, "result": _json_or_raw(result)}
    try:
        inputs = _service(request).get_outcome_inputs(outcome_id)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    if inputs is None:
        return {"ok": True, "result": {"outcome_id": outcome_id, "inputs": None}}
    return {
        "ok": True,
        "result": {
            "outcome_id": outcome_id,
            "inputs": [
                {
                    "respondent_id": item.respondent_id,
                    "importance": item.importance,
                    "satisfaction": item.satisfaction,
                }
                for item in inputs
            ],
        },
    }


@router.post("/outcomes/score-batch")
async def score_batch(
    body: list[ScoreItem],
    request: Request,
    mcp_url: str | None = Query(None),
) -> dict:
    """Score many outcomes in one request, one result per item.

    Each item is applied on its own, through the same
    :meth:`ODIService.update_outcome` the single-outcome route uses, so the
    1–10 bounds and the opportunity recompute cannot be bypassed. A bad row
    fails only itself: the rest of the batch still lands, and every item comes
    back with ``ok`` and either the updated ``outcome`` or the ``error`` that
    refused it. This is the pass behind ``odi score`` and the Studio's
    ``batch-scoring`` card, so one keypress and one click reach the same store.
    """
    if _uses_mcp(request):
        target = _require_mcp_url(mcp_url or "")
        results: list[dict[str, Any]] = []
        for item in body:
            if item.importance is None or item.satisfaction is None:
                # The MCP ``update_outcome`` tool treats a null score as "leave
                # it unchanged", so it cannot restore an unscored outcome. Say
                # so rather than reporting a clear that did not happen.
                results.append(
                    _score_result(
                        item,
                        ok=False,
                        error=(
                            "The MCP backend cannot clear a score; restore an unscored "
                            "outcome against the local backend."
                        ),
                    )
                )
                continue
            args: dict[str, Any] = {
                "outcome_id": item.outcome_id,
                "importance": item.importance,
                "satisfaction": item.satisfaction,
            }
            try:
                result = await call_mcp_tool(target, ToolName.UPDATE_OUTCOME.value, args)
            except Exception as exc:  # noqa: BLE001
                logging.exception("score-batch MCP update failed for outcome %s", item.outcome_id)
                results.append(
                    _score_result(item, ok=False, error=_as_http_error(exc).error.message)
                )
                continue
            results.append(_score_result(item, ok=True, outcome=_json_or_raw(result)))
        return {"ok": True, "results": results}
    service = _service(request)
    results = []
    for item in body:
        try:
            outcome = service.update_outcome(
                item.outcome_id,
                {"importance": item.importance, "satisfaction": item.satisfaction},
            )
        except Exception as exc:  # noqa: BLE001
            logging.exception("score-batch update failed for outcome %s", item.outcome_id)
            error = _as_http_error(exc)
            results.append(_score_result(item, ok=False, error=error.error.message))
            continue
        results.append(_score_result(item, ok=True, outcome=outcome.model_dump(mode="json")))
    return {"ok": True, "results": results}


@router.get("/outcomes/{outcome_id}/evidence", response_model=OutcomeEvidenceResponse)
async def get_outcome_evidence(
    outcome_id: str, request: Request, mcp_url: str | None = Query(None)
) -> dict:
    """The verbatim evidence behind one outcome, read from ``list_evidence``.

    The count a surface shows is the length of this list, never a stored
    counter, so a second truth cannot drift from the first. An unknown outcome
    is a not-found error, distinct from an outcome that simply has no evidence.
    """
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""),
            ToolName.LIST_EVIDENCE.value,
            {"outcome_id": outcome_id},
        )
        return {"ok": True, "result": _json_or_raw(result)}
    service = _service(request)
    if service.get_outcome(outcome_id) is None:
        raise _as_http_error(OutcomeNotFoundError(outcome_id))
    evidence = service.list_evidence(outcome_id=outcome_id)
    return {"ok": True, "result": [item.model_dump(mode="json") for item in evidence]}


@router.delete("/outcomes/{outcome_id}")
async def delete_outcome(
    outcome_id: str, request: Request, mcp_url: str | None = Query(None)
) -> dict:
    if _uses_mcp(request):
        await call_mcp_tool(
            _require_mcp_url(mcp_url or ""),
            ToolName.DELETE_OUTCOME.value,
            {"outcome_id": outcome_id},
        )
        return {"deleted": outcome_id}
    try:
        _service(request).delete_outcome(outcome_id)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return {"deleted": outcome_id}


@router.get("/signals", response_model=list[dict[str, Any]])
async def get_signals(
    request: Request,
    unread_only: bool = Query(False),
    limit: int = Query(50, ge=1, le=1000),
    subject_kind: str | None = Query(None),
    # ``Annotated`` keeps the repeated `subject_ids` a query parameter without a
    # call in its default, which the lint rules forbid for a mutable container.
    subject_ids: Annotated[list[str] | None, Query()] = None,
    mcp_url: str | None = Query(None),
) -> list[dict[str, Any]]:
    """The signal feed, newest first. Same facts under both backends.

    ``subject_kind``/``subject_ids`` read one subject's history instead of the
    whole feed: the filter applies before the page, so a subject whose signals
    are older than the newest page still has its own complete read.
    """
    if _uses_mcp(request):
        arguments: dict[str, Any] = {"unread_only": unread_only, "limit": limit}
        if subject_kind is not None:
            arguments["subject_kind"] = subject_kind
        if subject_ids is not None:  # [] matches nothing, so never drop it
            arguments["subject_ids"] = subject_ids
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""),
            ToolName.LIST_SIGNALS.value,
            arguments,
        )
        parsed = _json_or_raw(result)
        return parsed if isinstance(parsed, list) else []
    return [
        signal.model_dump(mode="json")
        for signal in _service(request).list_signals(
            unread_only=unread_only,
            limit=limit,
            subject_kind=subject_kind,
            subject_ids=subject_ids,
        )
    ]


@router.get("/signals/unread-count")
async def get_signal_unread_count(
    request: Request, mcp_url: str | None = Query(None)
) -> dict[str, int]:
    """What the bell badge shows. Suppressed and dismissed signals never count."""
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""),
            ToolName.LIST_SIGNALS.value,
            {"unread_only": True, "limit": 1000},
        )
        parsed = _json_or_raw(result)
        return {"count": len(parsed) if isinstance(parsed, list) else 0}
    return {"count": _service(request).count_unread_signals()}


@router.post("/signals/{signal_id}/read")
async def post_signal_read(
    signal_id: str, body: SignalActionRequest, request: Request
) -> dict[str, Any]:
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(body.mcp_url),
            ToolName.MARK_SIGNAL_READ.value,
            {"signal_id": signal_id},
        )
        return _payload_from_text(result)
    try:
        signal = _service(request).mark_signal_read(signal_id)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return signal.model_dump(mode="json")


@router.post("/signals/{signal_id}/dismiss")
async def post_signal_dismiss(
    signal_id: str, body: SignalActionRequest, request: Request
) -> dict[str, Any]:
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(body.mcp_url),
            ToolName.DISMISS_SIGNAL.value,
            {"signal_id": signal_id},
        )
        return _payload_from_text(result)
    try:
        signal = _service(request).dismiss_signal(signal_id)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return signal.model_dump(mode="json")


@router.get(
    "/briefings/latest",
    response_model=BriefingResponse,
    responses={204: {"description": "No run has ever finished"}},
)
async def get_latest_briefing(request: Request) -> Response:
    """The latest run's briefing, or 204 when no run has ever finished.

    A briefing lives in the local store the completion point wrote it to; there
    is no MCP tool for it, so this reads the local service under both backends.
    An empty ``items`` list is a real briefing — the honest "nothing changed" —
    and is returned as 200, not 204.
    """
    briefing = _service(request).get_latest_briefing()
    if briefing is None:
        return Response(status_code=204)
    return JSONResponse(BriefingResponse(**briefing.to_dict()).model_dump(mode="json"))


@router.get("/segments", response_model=list[dict[str, Any]])
async def get_segments(
    request: Request,
    job_id: str | None = Query(None),
    mcp_url: str | None = Query(None),
) -> list[dict[str, Any]]:
    """Stage 5's segments, same records under both backends.

    Empty until the agent has run ``segment_market``: a segment is derived from
    scored outcomes, never typed in.
    """
    if _uses_mcp(request):
        arguments: dict[str, Any] = {}
        if job_id:
            arguments["job_id"] = job_id
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""), ToolName.GET_SEGMENTS.value, arguments
        )
        parsed = _json_or_raw(result)
        return parsed if isinstance(parsed, list) else []
    return [
        segment.model_dump(mode="json")
        for segment in _service(request).list_segments(job_id=job_id)
    ]


@router.get("/studies", response_model=list[dict[str, Any]])
async def get_studies(
    request: Request,
    job_id: str | None = Query(None),
    mcp_url: str | None = Query(None),
) -> list[dict[str, Any]]:
    """The opened studies, same records under both backends.

    Empty until the agent has run ``open_study``: a study is opened as a named
    pass over a job, never typed into the canvas.
    """
    if _uses_mcp(request):
        arguments: dict[str, Any] = {}
        if job_id:
            arguments["job_id"] = job_id
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""), ToolName.LIST_STUDIES.value, arguments
        )
        parsed = _json_or_raw(result)
        return parsed if isinstance(parsed, list) else []
    return [
        study.model_dump(mode="json") for study in _service(request).list_studies(job_id=job_id)
    ]


@router.get(
    "/studies/{study_id}/usage",
    response_model=StudyUsageReportResponse,
)
async def get_study_usage(
    study_id: str,
    request: Request,
    mcp_url: str | None = Query(None),
) -> dict[str, Any]:
    """The recorded model runs for one wave, and their totals.

    Same records under both backends. A run the provider did not report usage
    for is absent, so a missing total means "not recorded" — never zero.
    """
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""),
            ToolName.LIST_STUDY_USAGE.value,
            {"study_id": study_id},
        )
        parsed = _json_or_raw(result)
        if not isinstance(parsed, dict) or "records" not in parsed:
            if isinstance(parsed, dict) and "error" in parsed:
                raise HTTPException(
                    status_code=404, detail=parsed["error"].get("message", "Study not found.")
                )
            raise HTTPException(status_code=502, detail="Study usage could not be read.")
        return parsed
    service = _service(request)
    try:
        service.get_study(study_id)
    except StudyNotFoundError:
        raise HTTPException(status_code=404, detail="Study not found.") from None
    return {
        "records": [usage.model_dump(mode="json") for usage in service.list_study_usage(study_id)],
        "totals": service.study_usage_totals(study_id),
    }


@router.get("/themes", response_model=list[Theme])
async def get_themes(
    request: Request,
    job_id: str | None = Query(None),
    mcp_url: str | None = Query(None),
) -> list[dict[str, Any]]:
    """M2's theme tree, same records under both backends.

    Empty until the agent has run ``add_theme``: a theme names groups of
    outcomes, it is never typed into the canvas.
    """
    if _uses_mcp(request):
        arguments: dict[str, Any] = {}
        if job_id:
            arguments["job_id"] = job_id
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""), ToolName.LIST_THEMES.value, arguments
        )
        parsed = _json_or_raw(result)
        return parsed if isinstance(parsed, list) else []
    return [theme.model_dump(mode="json") for theme in _service(request).list_themes(job_id=job_id)]


@router.get("/strategy", response_model=dict[str, Any] | None)
async def get_strategy(
    request: Request,
    mcp_url: str | None = Query(None),
) -> dict[str, Any] | None:
    """The recorded strategy and the paths it beat, or ``null`` before Stage 6."""
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""), ToolName.GET_STRATEGY.value, {}
        )
        parsed = _json_or_raw(result)
        return parsed if isinstance(parsed, dict) else None
    strategy = _service(request).get_strategy()
    return None if strategy is None else strategy.model_dump(mode="json")


@router.post("/strategy/propose", response_model=dict[str, Any])
async def post_strategy_propose(
    body: ProposeStrategyRequest,
    request: Request,
) -> dict[str, Any]:
    """Ask which innovation path the evidence supports.

    A 422 with the missing evidence spelled out is the honest answer when no
    path has support: the tool refuses rather than inventing a bet.
    """
    if _uses_mcp(request):
        arguments: dict[str, Any] = {}
        if body.job_id:
            arguments["job_id"] = body.job_id
        result = await call_mcp_tool(
            _require_mcp_url(body.mcp_url), ToolName.PROPOSE_STRATEGY.value, arguments
        )
        return _payload_from_text(result)
    try:
        strategy = _service(request).propose_strategy(job_id=body.job_id)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return strategy.model_dump(mode="json")


def _customer_outcome_args(body: AddCustomerOutcomeRequest) -> dict[str, Any]:
    return {
        "job_id": body.job_id,
        "customer_value": body.customer_value.model_dump(mode="json"),
        "business_value": body.business_value.model_dump(mode="json"),
        "step_id": body.step_id,
    }


@router.get("/customer-outcomes")
async def get_customer_outcomes(
    request: Request,
    job_id: str | None = Query(None),
    mcp_url: str | None = Query(None),
) -> dict:
    if _uses_mcp(request):
        arguments: dict[str, Any] = {}
        if job_id:
            arguments["job_id"] = job_id
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""), ToolName.LIST_CUSTOMER_OUTCOMES.value, arguments
        )
        return {"ok": True, "result": _json_or_raw(result)}
    outcomes = _service(request).list_customer_outcomes(job_id)
    return {"ok": True, "result": [item.model_dump(mode="json") for item in outcomes]}


@router.get("/customer-outcomes/{outcome_id}")
async def get_customer_outcome(
    outcome_id: str, request: Request, mcp_url: str | None = Query(None)
) -> dict:
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""),
            ToolName.GET_CUSTOMER_OUTCOME.value,
            {"outcome_id": outcome_id},
        )
        return {"ok": True, "result": _json_or_raw(result)}
    try:
        outcome = _service(request).get_customer_outcome(outcome_id)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return {"ok": True, "result": outcome.model_dump(mode="json")}


@router.post("/customer-outcomes")
async def post_customer_outcome(body: AddCustomerOutcomeRequest, request: Request) -> dict:
    if _uses_mcp(request):
        result = await call_mcp_tool(
            body.mcp_url, ToolName.ADD_CUSTOMER_OUTCOME.value, _customer_outcome_args(body)
        )
        return {"ok": True, "result": _json_or_raw(result)}
    try:
        outcome = _service(request).add_customer_outcome(
            job_id=body.job_id,
            customer_value=body.customer_value,
            business_value=body.business_value,
            step_id=body.step_id,
        )
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return {"ok": True, "result": outcome.model_dump(mode="json")}


@router.patch("/customer-outcomes/{outcome_id}")
async def patch_customer_outcome(
    outcome_id: str, body: UpdateCustomerOutcomeRequest, request: Request
) -> dict:
    updates = body.model_dump(exclude_none=True, exclude={"mcp_url"})
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(body.mcp_url),
            ToolName.UPDATE_CUSTOMER_OUTCOME.value,
            {"outcome_id": outcome_id, **updates},
        )
        return {"ok": True, "result": _json_or_raw(result)}
    try:
        outcome = _service(request).update_customer_outcome(outcome_id, updates)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return {"ok": True, "result": outcome.model_dump(mode="json")}


@router.delete("/customer-outcomes/{outcome_id}")
async def delete_customer_outcome(
    outcome_id: str, request: Request, mcp_url: str | None = Query(None)
) -> dict:
    if _uses_mcp(request):
        await call_mcp_tool(
            _require_mcp_url(mcp_url or ""),
            ToolName.DELETE_CUSTOMER_OUTCOME.value,
            {"outcome_id": outcome_id},
        )
        return {"ok": True}
    try:
        _service(request).delete_customer_outcome(outcome_id)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return {"ok": True}


@router.get("/alternatives")
async def get_alternatives(
    request: Request,
    job_id: str | None = Query(None),
    mcp_url: str | None = Query(None),
) -> dict:
    if _uses_mcp(request):
        arguments: dict[str, Any] = {}
        if job_id:
            arguments["job_id"] = job_id
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""), ToolName.LIST_ALTERNATIVES.value, arguments
        )
        return {"ok": True, "result": _json_or_raw(result)}
    alternatives = _service(request).list_alternatives(job_id)
    return {"ok": True, "result": [item.model_dump(mode="json") for item in alternatives]}


@router.get("/alternatives/{alternative_id}")
async def get_alternative(
    alternative_id: str, request: Request, mcp_url: str | None = Query(None)
) -> dict:
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""),
            ToolName.GET_ALTERNATIVE.value,
            {"alternative_id": alternative_id},
        )
        return {"ok": True, "result": _json_or_raw(result)}
    try:
        alternative = _service(request).get_alternative(alternative_id)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return {"ok": True, "result": alternative.model_dump(mode="json")}


@router.post("/alternatives")
async def post_alternative(body: AddAlternativeRequest, request: Request) -> dict:
    arguments = body.model_dump(exclude={"mcp_url"})
    if _uses_mcp(request):
        result = await call_mcp_tool(body.mcp_url, ToolName.ADD_ALTERNATIVE.value, arguments)
        return {"ok": True, "result": _json_or_raw(result)}
    try:
        alternative = _service(request).add_alternative(
            job_id=body.job_id,
            name=body.name,
            kind=body.kind,
            notes=body.notes,
            source_kind=body.source_kind,
        )
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return {"ok": True, "result": alternative.model_dump(mode="json")}


@router.delete("/alternatives/{alternative_id}")
async def delete_alternative(
    alternative_id: str, request: Request, mcp_url: str | None = Query(None)
) -> dict:
    if _uses_mcp(request):
        await call_mcp_tool(
            _require_mcp_url(mcp_url or ""),
            ToolName.DELETE_ALTERNATIVE.value,
            {"alternative_id": alternative_id},
        )
        return {"ok": True}
    try:
        _service(request).delete_alternative(alternative_id)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return {"ok": True}


@router.post("/outcomes/{outcome_id}/alternatives")
async def link_alternative(outcome_id: str, body: LinkAlternativeRequest, request: Request) -> dict:
    arguments = {"outcome_id": outcome_id, **body.model_dump(exclude={"mcp_url"})}
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(body.mcp_url), ToolName.LINK_ALTERNATIVE.value, arguments
        )
        return {"ok": True, "result": _json_or_raw(result)}
    try:
        link = _service(request).link_alternative(
            outcome_id=outcome_id,
            alternative_id=body.alternative_id,
            adequacy=body.adequacy,
            usage_n=body.usage_n,
            note=body.note,
        )
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return {"ok": True, "result": link.model_dump(mode="json")}


@router.delete("/outcomes/{outcome_id}/alternatives/{alternative_id}")
async def unlink_alternative(
    outcome_id: str,
    alternative_id: str,
    request: Request,
    mcp_url: str | None = Query(None),
) -> dict:
    if _uses_mcp(request):
        await call_mcp_tool(
            _require_mcp_url(mcp_url or ""),
            ToolName.UNLINK_ALTERNATIVE.value,
            {"outcome_id": outcome_id, "alternative_id": alternative_id},
        )
        return {"ok": True}
    try:
        _service(request).unlink_alternative(outcome_id, alternative_id)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return {"ok": True}


@router.get("/outcomes/{outcome_id}/alternatives")
async def get_outcome_alternatives(
    outcome_id: str, request: Request, mcp_url: str | None = Query(None)
) -> dict:
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""),
            ToolName.GET_OUTCOME_ALTERNATIVES.value,
            {"outcome_id": outcome_id},
        )
        return {"ok": True, "result": _json_or_raw(result)}
    try:
        pairs = _service(request).outcome_alternatives(outcome_id)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return {
        "ok": True,
        "result": [
            {
                "alternative": alternative.model_dump(mode="json"),
                "link": link.model_dump(mode="json"),
            }
            for alternative, link in pairs
        ],
    }


@router.get("/outcomes/{outcome_id}/existing-solution")
async def get_has_existing_solution(
    outcome_id: str, request: Request, mcp_url: str | None = Query(None)
) -> dict:
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""),
            ToolName.GET_HAS_EXISTING_SOLUTION.value,
            {"outcome_id": outcome_id},
        )
        return {"ok": True, "result": _json_or_raw(result)}
    try:
        verdict = _service(request).has_existing_solution(outcome_id)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return {"ok": True, "result": {"outcome_id": outcome_id, "existing_solution": verdict}}


@router.get("/alternative-links")
async def get_alternative_links(
    request: Request,
    job_id: str = Query(...),
    mcp_url: str | None = Query(None),
) -> dict:
    """Every recorded alternative for one Job, with its outcome and link (M2-07.2).

    One read for the whole Job so the landscape facet can compute a solution
    state per outcome without a request per row.
    """
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""),
            ToolName.LIST_ALTERNATIVE_LINKS.value,
            {"job_id": job_id},
        )
        return {"ok": True, "result": _json_or_raw(result)}
    try:
        triples = _service(request).job_outcome_alternatives(job_id)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return {
        "ok": True,
        "result": [
            {
                "outcome_id": outcome_id,
                "alternative": alternative.model_dump(mode="json"),
                "link": link.model_dump(mode="json"),
            }
            for outcome_id, alternative, link in triples
        ],
    }


@router.get("/evidence")
async def get_evidence_records(
    request: Request,
    job_id: str | None = Query(None),
    step_id: str | None = Query(None),
    outcome_id: str | None = Query(None),
    mcp_url: str | None = Query(None),
) -> dict:
    if _uses_mcp(request):
        arguments = {
            key: value
            for key, value in {
                "job_id": job_id,
                "step_id": step_id,
                "outcome_id": outcome_id,
            }.items()
            if value
        }
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""), ToolName.LIST_EVIDENCE.value, arguments
        )
        return {"ok": True, "result": _json_or_raw(result)}
    records = _service(request).list_evidence(job_id=job_id, step_id=step_id, outcome_id=outcome_id)
    return {"ok": True, "result": [record.model_dump(mode="json") for record in records]}


@router.get("/evidence/{evidence_id}")
async def get_evidence(
    evidence_id: str, request: Request, mcp_url: str | None = Query(None)
) -> dict:
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""),
            ToolName.GET_EVIDENCE.value,
            {"evidence_id": evidence_id},
        )
        return {"ok": True, "result": _json_or_raw(result)}
    record = _service(request).get_evidence(evidence_id)
    if record is None:
        raise _as_http_error(EvidenceNotFoundError(evidence_id))
    return {"ok": True, "result": record.model_dump(mode="json")}


@router.get("/candidates")
async def get_candidates(
    request: Request,
    interview_id: str | None = Query(None),
    status: str | None = Query(None),
    mcp_url: str | None = Query(None),
) -> dict:
    """List proposed candidates, filtered by interview and/or status."""
    parsed: CandidateStatus | None = None
    if status:
        try:
            parsed = CandidateStatus(status)
        except ValueError as exc:
            raise StudioHTTPError(
                StudioError(
                    code=StudioErrorCode.VALIDATION,
                    message=f"Unknown candidate status: {status}",
                    suggestion="Use one of: proposed, accepted, rejected, merged.",
                ),
                status_code=422,
            ) from exc
    if _uses_mcp(request):
        target = _require_mcp_url(mcp_url or "")
        arguments: dict[str, Any] = {}
        if interview_id:
            arguments["interview_id"] = interview_id
        if parsed:
            arguments["status"] = parsed.value
        result = await call_mcp_tool(target, ToolName.LIST_CANDIDATES.value, arguments)
        return {"ok": True, "result": _json_or_raw(result)}
    service = _service(request)
    candidates = service.list_candidates(interview_id, parsed)
    return {"ok": True, "result": [item.model_dump(mode="json") for item in candidates]}


@router.patch("/candidates/{candidate_id}")
async def patch_candidate(
    candidate_id: str, body: DecideCandidateRequest, request: Request
) -> dict:
    """Accept, reject, merge, or edit one candidate without losing its evidence.

    ``{"status": "accepted"}`` needs the outcome's importance and satisfaction;
    ``{"status": "rejected"}`` needs a nonblank reason; ``{"status": "merged"}``
    needs the accepted outcome id in ``merged_into``; omitting ``status`` edits
    the statement only.
    """
    if body.status == "accepted" and (body.importance is None or body.satisfaction is None):
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.VALIDATION,
                message="Accepting a candidate requires importance and satisfaction.",
                suggestion="Send both scores so the new outcome is measurable.",
            ),
            status_code=422,
        )
    if body.status == "rejected" and not (body.reason or "").strip():
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.VALIDATION,
                message="Rejecting a candidate requires a nonblank reason.",
                suggestion="Say why the candidate is not a real need.",
            ),
            status_code=422,
        )
    if body.status == "merged" and not (body.merged_into or "").strip():
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.VALIDATION,
                message="Merging a candidate requires the outcome id in merged_into.",
                suggestion="Merge into an outcome a person already accepted.",
            ),
            status_code=422,
        )

    if _uses_mcp(request):
        target = _require_mcp_url(body.mcp_url)
        if body.status == "accepted":
            arguments: dict[str, Any] = {
                "candidate_id": candidate_id,
                "importance": body.importance,
                "satisfaction": body.satisfaction,
            }
            if body.statement is not None:
                arguments["statement"] = body.statement
            if body.step_id is not None:
                arguments["step_id"] = body.step_id
            result = await call_mcp_tool(target, ToolName.ACCEPT_CANDIDATE.value, arguments)
            return {"ok": True, "result": _json_or_raw(result)}
        if body.status == "rejected":
            result = await call_mcp_tool(
                target,
                ToolName.REJECT_CANDIDATE.value,
                {"candidate_id": candidate_id, "reason": body.reason},
            )
            return {"ok": True, "result": _json_or_raw(result)}
        if body.status == "merged":
            result = await call_mcp_tool(
                target,
                ToolName.MERGE_CANDIDATES.value,
                {"target_id": body.merged_into, "merged_ids": [candidate_id]},
            )
            return {"ok": True, "result": _json_or_raw(result)}
        result = await call_mcp_tool(
            target,
            ToolName.UPDATE_CANDIDATE.value,
            {"candidate_id": candidate_id, "statement": body.statement},
        )
        return {"ok": True, "result": _json_or_raw(result)}

    service = _service(request)
    try:
        if body.status == "accepted":
            candidate, outcome, evidence = service.accept_candidate(
                candidate_id,
                importance=body.importance,  # type: ignore[arg-type]
                satisfaction=body.satisfaction,  # type: ignore[arg-type]
                statement=body.statement,
                step_id=body.step_id,
            )
            return {
                "ok": True,
                "result": candidate.model_dump(mode="json"),
                "outcome": outcome.model_dump(mode="json"),
                "evidence": evidence.model_dump(mode="json"),
            }
        if body.status == "rejected":
            candidate = service.reject_candidate(candidate_id, reason=body.reason or "")
            return {"ok": True, "result": candidate.model_dump(mode="json")}
        if body.status == "merged":
            merged_outcome, merged_evidence, merged_candidates = service.merge_candidates(
                body.merged_into or "", [candidate_id]
            )
            return {
                "ok": True,
                "result": (
                    merged_candidates[0].model_dump(mode="json") if merged_candidates else None
                ),
                "outcome": merged_outcome.model_dump(mode="json"),
                "evidence": [item.model_dump(mode="json") for item in merged_evidence],
            }
        updates: dict[str, Any] = {}
        if body.statement is not None:
            updates["statement"] = body.statement
        candidate = service.update_candidate(candidate_id, updates)
    except Exception as exc:  # noqa: BLE001
        logging.exception("candidate decision failed for %s", candidate_id)
        raise _as_http_error(exc) from exc
    return {"ok": True, "result": candidate.model_dump(mode="json")}


@router.get("/candidates/duplicates")
async def get_duplicate_candidates(
    request: Request,
    interview_id: str | None = Query(None),
    threshold: float | None = Query(None, ge=0.0, le=1.0),
    mcp_url: str | None = Query(None),
) -> dict:
    """Suggest groups of proposed candidates that look like the same need.

    Read-only: nothing is written and nothing is merged. A match is a
    suggestion; a person picks the target and merges the rest into it.
    """
    if _uses_mcp(request):
        target = _require_mcp_url(mcp_url or "")
        arguments: dict[str, Any] = {}
        if interview_id:
            arguments["interview_id"] = interview_id
        if threshold is not None:
            arguments["threshold"] = threshold
        result = await call_mcp_tool(target, ToolName.SUGGEST_DUPLICATE_CANDIDATES.value, arguments)
        return {"ok": True, "result": _json_or_raw(result)}
    service = _service(request)
    groups = service.suggest_duplicate_groups(interview_id, threshold or DUPLICATE_THRESHOLD)
    return {"ok": True, "result": {"groups": groups}}


@router.post("/interviews/import", response_model=ImportInterviewResponse)
async def import_interview(
    body: ImportInterviewRequest, request: Request
) -> ImportInterviewResponse:
    """Import a transcript the thread handed over as one interview.

    This is the same shared importer ``odi interviews import`` calls — the
    browser never re-sniffs the format. A refusal names the file and the reason
    the parser gave, and because the parse runs before any write, a refusal
    leaves no partial interview. The route returns the created interview and its
    quote count so the thread can show what landed.
    """
    display = body.filename or "stdin"
    # Only arguments the MCP tool declares: ``display_name`` is understood by
    # the CLI's local backend alone, and fastmcp rejects it as unexpected.
    arguments: dict[str, Any] = {
        "text": body.text,
        "title": body.title,
        "participant_label": body.participant,
    }
    if body.filename is not None:
        arguments["filename"] = body.filename
    if body.format is not None:
        arguments["format"] = body.format
    if body.job_id is not None:
        arguments["job_id"] = body.job_id
    if body.role is not None:
        arguments["participant_role"] = body.role
    if body.conducted_at is not None:
        arguments["conducted_at"] = body.conducted_at

    if _uses_mcp(request):
        try:
            result = await call_mcp_tool(
                _require_mcp_url(body.mcp_url), ToolName.IMPORT_TRANSCRIPT.value, arguments
            )
        except StudioHTTPError as exc:
            # The tool's refusal names the parser's reason but never the file,
            # and it arrives classified as a tool failure. A malformed
            # transcript is the user's input, so map it to the same named 422
            # the local path returns; an unreachable server keeps its status.
            if exc.error.code not in (StudioErrorCode.MCP_TOOL_FAILED, StudioErrorCode.VALIDATION):
                raise
            detail = exc.error.message
            detail = detail.removeprefix("The import_transcript tool failed: ")
            detail = detail.removeprefix("Error: ")
            raise StudioHTTPError(
                StudioError(
                    code=StudioErrorCode.VALIDATION,
                    message=f"{display}: {detail}",
                    suggestion="Check the transcript's format, then attach it again.",
                ),
                status_code=422,
            ) from exc
        return ImportInterviewResponse.model_validate(_payload_from_text(result))

    service = _service(request)
    try:
        interview, quotes = service.import_transcript(
            body.text,
            title=body.title,
            participant_label=body.participant,
            filename=body.filename,
            fmt=body.format,
            job_id=body.job_id,
            participant_role=body.role,
            conducted_at=body.conducted_at,
        )
    except Exception as exc:  # noqa: BLE001
        logging.exception("transcript import failed for %s", display)
        raise _as_import_error(exc, display) from exc
    return ImportInterviewResponse(interview=interview, quote_count=len(quotes))


@router.get("/memory/observations", response_model=ObservationListResponse)
def list_observations(
    request: Request,
    subject_type: str | None = None,
    subject_id: str | None = None,
) -> ObservationListResponse:
    try:
        observations = _memory(request).list_observations(
            subject_type=subject_type, subject_id=subject_id
        )
    except ValueError as exc:
        raise StudioHTTPError(
            StudioError(code=StudioErrorCode.VALIDATION, message=str(exc))
        ) from exc
    return ObservationListResponse(
        observations=[observation.to_dict() for observation in observations]
    )


@router.post("/memory/observations", response_model=ObservationResponse)
def create_observation(body: ObservationCreateRequest, request: Request) -> ObservationResponse:
    try:
        observation = _memory(request).add_observation(
            kind=body.kind or body.category or "other",
            text=body.text,
            data=body.data,
            status="confirmed" if body.confirmed else "suggested",
            confidence=body.confidence,
            subject_type=body.subject_type,
            subject_id=body.subject_id,
        )
    except ValueError as exc:
        raise StudioHTTPError(
            StudioError(code=StudioErrorCode.VALIDATION, message=str(exc))
        ) from exc
    return ObservationResponse(observation=observation.to_dict())


@router.patch("/memory/observations/{observation_id}", response_model=ObservationResponse)
def update_observation(
    observation_id: str, body: ObservationUpdateRequest, request: Request
) -> ObservationResponse:
    try:
        observation = _memory(request).update_observation(
            observation_id,
            text=body.text,
            status=body.status,
            data=body.data,
            confidence=body.confidence,
        )
    except ObservationNotFoundError as exc:
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.NOT_FOUND,
                message=str(exc),
                suggestion="Check the identifier and try again.",
            )
        ) from exc
    except ValueError as exc:
        raise StudioHTTPError(
            StudioError(code=StudioErrorCode.VALIDATION, message=str(exc))
        ) from exc
    return ObservationResponse(observation=observation.to_dict())


@router.delete("/memory/observations/{observation_id}")
def delete_observation(observation_id: str, request: Request) -> dict:
    try:
        _memory(request).delete_observation(observation_id)
    except ObservationNotFoundError as exc:
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.NOT_FOUND,
                message=str(exc),
                suggestion="Check the identifier and try again.",
            )
        ) from exc
    return {"ok": True}


@router.delete("/memory")
def clear_memory(request: Request) -> dict:
    _memory(request).clear_memory()
    return {"ok": True}


@router.get("/settings", response_model=SettingsResponse)
def get_settings(request: Request) -> SettingsResponse:
    """The redacted settings: whether a key is set, never the key itself."""
    redacted = _settings(request).redacted()
    try:
        status = model_key_status()
    except SecretStoreError:
        status = {"configured": False, "set_at": None}
    redacted["has_api_key"] = bool(status.get("configured"))
    redacted["model_key"] = status
    return SettingsResponse(**redacted)


@router.post("/settings", response_model=SettingsResponse)
def post_settings(body: SettingsUpdateRequest, request: Request) -> SettingsResponse:
    """Save the connection settings; a supplied key goes to the secret store.

    The key is never written to ``studio.json``: it belongs to the write-only
    store, so a settings form and the ``/settings/model-key`` route rotate the
    same credential instead of two copies that can disagree.
    """
    values = body.model_dump(exclude_unset=True)
    supplied_key = values.pop("api_key", None)
    cleaned: str | None = None
    if supplied_key is not None:
        cleaned = str(supplied_key).strip()
        if not cleaned:
            raise StudioHTTPError(
                StudioError(
                    code=StudioErrorCode.VALIDATION,
                    message="A model key cannot be empty.",
                    suggestion="Type a key, or leave the field out to keep the stored one.",
                )
            )
    settings = _settings(request)
    previous = settings.redacted()
    settings.update(values)
    if cleaned is not None:
        try:
            set_model_key(cleaned)
        except SecretStoreError:
            settings.update(previous)
            # Fail closed: the key was not stored, so do not pretend it was.
            raise StudioHTTPError(
                StudioError(
                    code=StudioErrorCode.INTERNAL,
                    message="The secret store is not writable, so the key was not saved.",
                    suggestion="Check permissions on your profile directory, then try again.",
                )
            ) from None
    return get_settings(request)


@router.get("/brief", response_model=BriefResponse)
def get_brief(request: Request) -> BriefResponse:
    brief = _service(request).get_brief()
    return BriefResponse(brief=brief.model_dump(mode="json") if brief is not None else None)


@router.put("/brief", response_model=BriefResponse)
def put_brief(body: StudioBrief, request: Request) -> BriefResponse:
    brief = _service(request).save_brief(
        product_name=body.product_name,
        product_url=body.product_url,
        target_user=body.target_user,
        job_statement=body.job_statement,
        core_problem=body.core_problem,
        v2mom=CoreV2MOM.model_validate(body.v2mom.model_dump()) if body.v2mom is not None else None,
    )
    return BriefResponse(brief=brief.model_dump(mode="json"))


@router.get("/observations", response_model=StoreObservationListResponse)
def list_store_observations(request: Request) -> StoreObservationListResponse:
    observations = _service(request).list_observations()
    return StoreObservationListResponse(
        observations=[item.model_dump(mode="json") for item in observations]
    )


@router.post("/observations", response_model=StoreObservationResponse)
def create_store_observation(
    body: StoreObservationCreateRequest, request: Request
) -> StoreObservationResponse:
    service = _service(request)
    try:
        observation = service.remember(
            body.text,
            category=body.category,
            conversation_id=body.conversation_id,
            source_message_id=body.source_message_id,
            data=body.data,
            confidence=body.confidence,
        )
        if body.confirmed:
            observation = service.set_observation_status(observation.id, "confirmed")
    except CoreValidationError as exc:
        raise StudioHTTPError(
            StudioError(code=StudioErrorCode.VALIDATION, message=str(exc))
        ) from exc
    return StoreObservationResponse(observation=observation.model_dump(mode="json"))


@router.patch("/observations/{observation_id}", response_model=StoreObservationResponse)
def update_store_observation(
    observation_id: str, body: StoreObservationUpdateRequest, request: Request
) -> StoreObservationResponse:
    service = _service(request)
    updates = body.model_dump(exclude_unset=True, exclude_none=True)
    try:
        if "status" in updates and len(updates) == 1:
            observation = service.set_observation_status(observation_id, updates["status"])
        else:
            observation = service.update_observation(observation_id, updates)
    except (CoreValidationError, ObservationNotFoundError, CoreObservationNotFound) as exc:
        raise StudioHTTPError(
            StudioError(code=StudioErrorCode.VALIDATION, message=str(exc))
        ) from exc
    return StoreObservationResponse(observation=observation.model_dump(mode="json"))


@router.delete("/observations/{observation_id}", response_model=OkResponse)
def delete_store_observation(observation_id: str, request: Request) -> OkResponse:
    try:
        _service(request).delete_observation(observation_id)
    except (ObservationNotFoundError, CoreObservationNotFound) as exc:
        raise StudioHTTPError(
            StudioError(code=StudioErrorCode.NOT_FOUND, message=str(exc))
        ) from exc
    return OkResponse()


@router.get("/conversations/latest", response_model=LatestConversationResponse)
def latest_conversation(request: Request) -> LatestConversationResponse:
    memory = _memory(request)
    conversation = memory.latest_conversation()
    if conversation is None:
        return LatestConversationResponse(conversation=None, turns=[])
    turns = memory.list_turns(conversation.id)
    resolve = _evidence_resolver(request)
    for turn in turns:
        turn.claims = memory.claims_for_turn(turn, resolve=resolve)
    return LatestConversationResponse(
        conversation=conversation.to_dict(),
        turns=[turn.to_dict() for turn in turns],
    )


@router.get("/session/conversation", response_model=ConversationPreferenceResponse)
def get_active_conversation(request: Request) -> ConversationPreferenceResponse:
    """Return the active thread remembered by this local Studio sidecar."""
    return ConversationPreferenceResponse(
        conversation_id=_memory(request).get_preference("active_conversation_id")
    )


@router.put("/session/conversation", response_model=ConversationPreferenceResponse)
def put_active_conversation(
    body: ConversationPreferenceUpdate, request: Request
) -> ConversationPreferenceResponse:
    """Remember or clear the active thread for clients of this sidecar."""
    _memory(request).set_preference("active_conversation_id", body.conversation_id)
    return ConversationPreferenceResponse(conversation_id=body.conversation_id)


@router.get("/conversations", response_model=ConversationListResponse)
def list_conversations(request: Request) -> ConversationListResponse:
    """The history a switcher lists: at most 20 threads, most recent touch first.

    Titles come from the first question, so the list names each thread without
    carrying a single turn body.
    """
    conversations = _memory(request).list_conversations()
    return ConversationListResponse(
        conversations=[conversation.to_dict() for conversation in conversations]
    )


@router.post("/conversations", response_model=ConversationResponse)
def create_conversation(request: Request) -> ConversationResponse:
    return ConversationResponse(conversation=_memory(request).create_conversation().to_dict())


@router.get("/conversations/{conversation_id}/tree", response_model=ConversationTreeResponse)
def conversation_tree(conversation_id: str, request: Request) -> ConversationTreeResponse:
    """The whole branch tree, so a reload reopens the branch that was on screen."""
    memory = _memory(request)
    conversation = memory.get_conversation(conversation_id)
    if conversation is None:
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.NOT_FOUND,
                message=f"Conversation {conversation_id} not found",
            )
        )
    turns = memory.conversation_tree(conversation_id, resolve=_evidence_resolver(request))
    return ConversationTreeResponse(
        conversation=conversation.to_dict(),
        messages=[
            TurnNode(
                id=turn.message_id or f"turn-{turn.id}",
                parent_id=turn.parent_id,
                role=turn.role,
                content=turn.content,
                created_at=turn.created_at,
                claims=[ClaimOut(**claim.to_dict()) for claim in turn.claims],
            )
            for turn in turns
            if turn.role in {"user", "assistant"}
        ],
        head_id=conversation.head_id or (turns[-1].message_id if turns else None),
    )


@router.delete("/conversations/{conversation_id}")
def delete_conversation(conversation_id: str, request: Request) -> dict:
    """Remove one thread and its turns; an unknown id is a 404, not a no-op."""
    try:
        _memory(request).delete_conversation(conversation_id)
    except ConversationNotFoundError as exc:
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.NOT_FOUND,
                message=f"Conversation {conversation_id} not found",
                suggestion="Refresh the history and try again.",
            )
        ) from exc
    return {"ok": True}


@router.patch("/conversations/{conversation_id}", response_model=ConversationResponse)
def patch_conversation(
    conversation_id: str, body: UpdateConversationRequest, request: Request
) -> ConversationResponse:
    """Record the visible branch, or rename the thread."""
    memory = _memory(request)
    try:
        if body.title is not None:
            memory.update_title(conversation_id, body.title)
        # A rename must not clear the selected branch; only touch the head when
        # the caller actually sent one.
        if "head_id" in body.model_fields_set:
            conversation = memory.set_head(conversation_id, body.head_id)
        else:
            found = memory.get_conversation(conversation_id)
            if found is None:
                raise ConversationNotFoundError(conversation_id)
            conversation = found
    except ConversationNotFoundError as exc:
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.NOT_FOUND,
                message=f"Conversation {conversation_id} not found",
            )
        ) from exc
    except StudioMemoryError as exc:
        raise StudioHTTPError(
            StudioError(code=StudioErrorCode.VALIDATION, message=str(exc))
        ) from exc
    return ConversationResponse(conversation=conversation.to_dict())


def _month_start() -> str:
    """Midnight UTC on the first of the current month, as an ISO string."""
    now = datetime.now(timezone.utc)
    return now.replace(day=1, hour=0, minute=0, second=0, microsecond=0).isoformat()


@router.post("/feedback", response_model=FeedbackResponse)
def record_feedback(body: FeedbackRequest, request: Request) -> FeedbackResponse:
    """Store one verdict on one reply. A later verdict on the same reply replaces it."""
    memory = _memory(request)
    if memory.get_conversation(body.conversation_id) is None:
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.NOT_FOUND,
                message=f"Conversation {body.conversation_id} not found",
            )
        )
    try:
        feedback = memory.record_feedback(
            conversation_id=body.conversation_id,
            message_id=body.message_id,
            type=body.type,
            comment=body.comment,
        )
    except MemoryError as exc:
        raise StudioHTTPError(
            StudioError(code=StudioErrorCode.VALIDATION, message=str(exc))
        ) from exc
    return FeedbackResponse(feedback=feedback.to_dict())


@router.get("/conversations/{conversation_id}/feedback", response_model=FeedbackListResponse)
def list_conversation_feedback(conversation_id: str, request: Request) -> FeedbackListResponse:
    """The stored verdicts for one conversation, newest first."""
    memory = _memory(request)
    if memory.get_conversation(conversation_id) is None:
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.NOT_FOUND,
                message=f"Conversation {conversation_id} not found",
            )
        )
    return FeedbackListResponse(
        feedback=[row.to_dict() for row in memory.list_feedback(conversation_id)]
    )


@router.get("/feedback/summary", response_model=FeedbackSummaryResponse)
def feedback_summary(request: Request) -> FeedbackSummaryResponse:
    """Counts by verdict for the current month, computed from stored rows only."""
    counts = _memory(request).feedback_summary(since=_month_start())
    return FeedbackSummaryResponse(
        positive=counts.get("positive", 0),
        negative=counts.get("negative", 0),
    )


@router.get("/score-plans/{plan_id}", response_model=ScorePlanResponse)
def get_score_plan(plan_id: str, request: Request) -> ScorePlanResponse:
    plan = _memory(request).get_score_plan(plan_id)
    if plan is None:
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.NOT_FOUND,
                message=f"Score plan {plan_id} not found",
            )
        )
    return ScorePlanResponse(plan=plan.to_dict())


@router.post("/score-plans/{plan_id}", response_model=ScorePlanResponse)
def resolve_score_plan(
    plan_id: str, body: ResolveScorePlanRequest, request: Request
) -> ScorePlanResponse:
    """Answer or skip a score plan. Answering writes nothing here — the score is
    filed on the next ``add_outcome``, which now carries the resolved basis."""
    memory = _memory(request)
    try:
        if body.skip_reason is not None:
            plan = memory.skip_score_plan(plan_id, body.skip_reason)
        else:
            plan = memory.answer_score_plan(plan_id, body.answers)
    except ScorePlanNotFoundError as exc:
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.NOT_FOUND,
                message=f"Score plan {plan_id} not found",
            )
        ) from exc
    except ValueError as exc:
        raise StudioHTTPError(
            StudioError(code=StudioErrorCode.VALIDATION, message=str(exc))
        ) from exc
    return ScorePlanResponse(plan=plan.to_dict())


@router.post("/approvals/{approval_id}", response_model=ApprovalDecisionResponse)
async def resolve_approval(
    approval_id: str, body: ApprovalDecisionRequest, request: Request
) -> ApprovalDecisionResponse:
    """Answer a paused write. The paused turn resumes on its own stream."""
    try:
        _approvals(request).resolve(
            approval_id, ApprovalDecision(approved=body.approved, reason=body.reason)
        )
    except ApprovalNotFoundError as exc:
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.NOT_FOUND,
                message="That approval request is no longer waiting.",
                suggestion="The turn may have ended or timed out. Send the request again.",
            )
        ) from exc
    return ApprovalDecisionResponse(ok=True, id=approval_id)


@router.post("/chat")
async def post_chat(request: Request, body: ChatRequest) -> StreamingResponse:
    # The request id is the server's: the header the client sent (or one the
    # server minted), never one the body claims, so the id in the frames, the
    # header, and the log line are always the same one.
    request_id = request_id_for(request)
    resolution = None
    if body.model_selection is not None:
        state = await _resolve_model_state(
            _settings(request), selection_override=body.model_selection
        )
        resolution = state["resolution"]
        if resolution.provider_id == "deterministic":
            resolved_key = ""
        elif resolution.provider_id == "local":
            resolved_key = _with_stored_key(
                body.api_key, resolution.base_url or state["local_base"]
            )
        elif resolution.provider_id == "custom":
            resolved_key = (
                load_provider_key(
                    "custom",
                    expected_origin=_origin(resolution.base_url),
                    configured_origin=_configured_provider_origin(),
                )
                or ""
            )
        else:
            resolved_key = load_provider_key(resolution.provider_id) or ""
        body = body.model_copy(
            update={
                "base_url": resolution.base_url or body.base_url,
                "model": resolution.model or body.model,
                "api_key": resolved_key,
            }
        )
    else:
        # The browser no longer holds the model key, so an empty one is filled from
        # the sidecar's write-only store before the turn is streamed.
        body = body.model_copy(update={"api_key": _with_stored_key(body.api_key, body.base_url)})
    frames = stream_chat(
        body,
        service=request.app.state.connectors,
        memory=request.app.state.memory,
        request_id=request_id,
        approvals=request.app.state.approvals,
        local_service=request.app.state.service,
        resolution=resolution,
    )
    # With an assistant id the turn also lands in a resumable buffer (#344):
    # a dropped socket can replay what it missed instead of losing the turn.
    # Without one there is nothing to address a reconnect by, so stream direct.
    stream = (
        drain_turn(start_turn_stream(body.assistant_id, frames), after_seq=0)
        if body.assistant_id
        else frames
    )
    return StreamingResponse(
        stream,
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/chat/streams/{assistant_id}")
async def get_chat_stream(assistant_id: str, request: Request) -> StreamingResponse:
    """Replay a turn's missed frames, then tail it to its terminal frame."""
    buffer = get_turn_stream(assistant_id)
    if buffer is None:
        return StreamingResponse(
            iter([not_resumable_frame(request_id_for(request))]),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )
    after = parse_last_event_seq(request.headers.get("last-event-id"), assistant_id)
    return StreamingResponse(
        drain_turn(buffer, after_seq=after),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.post("/chat/streams/{assistant_id}/cancel", response_model=ChatStreamCancelResponse)
async def cancel_chat_stream(assistant_id: str) -> ChatStreamCancelResponse:
    """Cancel a running turn when the user deliberately chooses Stop."""
    cancelled = await cancel_turn_stream(assistant_id)
    return ChatStreamCancelResponse(ok=True, assistant_id=assistant_id, cancelled=cancelled)


@router.get("/capabilities", response_model=CapabilitiesResponse)
def get_capabilities(request: Request) -> CapabilitiesResponse:
    """Manifest of what this sidecar can provide to a browser BFF."""
    connectors_available = True
    try:
        _connectors(request).list()
    except Exception:  # noqa: BLE001
        connectors_available = False

    return CapabilitiesResponse(
        capabilities=[
            CapabilityItem(
                id="local-data",
                label="Local canvas data",
                description="Jobs, steps, and outcomes stored in the browser.",
                available=True,
            ),
            CapabilityItem(
                id="local-memory",
                label="Local memory and conversations",
                description="Observations and conversation history stored locally.",
                available=True,
            ),
            CapabilityItem(
                id="deterministic-assistant",
                label="Deterministic assistant",
                description="Answers about the canvas without a model.",
                available=True,
            ),
            CapabilityItem(
                id="browser-model",
                label="Browser built-in model",
                description="Uses the browser's built-in model when present.",
                available=False,
            ),
            CapabilityItem(
                id="endpoint-model",
                label="Configured model endpoint",
                description="Calls the model endpoint configured in Settings.",
                available=False,
            ),
            CapabilityItem(
                id="sidecar-llm",
                label="Sidecar model proxy",
                description="Streams model responses through this sidecar.",
                available=True,
            ),
            CapabilityItem(
                id="chat-resume",
                label="Resume a dropped reply",
                description="Rejoins a dropped reply from the last event it received.",
                available=True,
            ),
            CapabilityItem(
                id="sidecar-connectors",
                label="Sidecar connectors",
                description="Third-party data sources through the sidecar.",
                available=connectors_available,
            ),
            CapabilityItem(
                id="sidecar-mcp",
                label="Sidecar MCP",
                description="Runs MCP servers through the sidecar.",
                available=_uses_mcp(request),
            ),
            CapabilityItem(
                id="sidecar-import",
                label="Sidecar import",
                description="Imports canvas data and memory from this sidecar.",
                available=True,
            ),
        ]
    )


@router.post("/llm/chat")
async def proxy_llm_chat(body: LlmProxyRequest) -> StreamingResponse:
    """Proxy a streaming model call so provider keys stay server-side."""
    url = f"{body.base_url.rstrip('/')}/chat/completions"

    async def event_stream():
        headers = {
            "Content-Type": "application/json",
            "Accept": "text/event-stream",
        }
        stored_key = _with_stored_key(body.api_key, body.base_url)
        if stored_key:
            headers["Authorization"] = f"Bearer {stored_key}"
        payload: dict[str, Any] = {
            "model": body.model,
            "messages": [message.model_dump() for message in body.messages],
            "stream": body.stream,
        }
        if body.tools:
            payload["tools"] = body.tools

        async with httpx.AsyncClient(timeout=60.0) as client:
            try:
                async with client.stream("POST", url, headers=headers, json=payload) as response:
                    if response.status_code >= 400:
                        # Never echo the upstream body: a provider could reflect a
                        # credential back in its error text, and the stored key is
                        # the only secret this sidecar holds. Report the status,
                        # never the body.
                        yield (
                            "event: error\n"
                            + "data: "
                            + json.dumps(
                                {
                                    "error": {
                                        "code": "provider_error",
                                        "message": f"Provider error (HTTP {response.status_code})",
                                    }
                                }
                            )
                            + "\n\n"
                        )
                        return
                    async for chunk in response.aiter_bytes():
                        yield chunk.decode("utf-8", "replace")
            except Exception:  # noqa: BLE001
                yield (
                    "event: error\n"
                    + "data: "
                    + json.dumps(
                        {"error": {"code": "provider_error", "message": "Provider request failed"}}
                    )
                    + "\n\n"
                )

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/schedule")
async def get_scheduled_work(
    request: Request,
    job_id: str | None = Query(None),
    status: str | None = Query(None),
    mcp_url: str | None = Query(None),
) -> dict:
    if _uses_mcp(request):
        url = _require_mcp_url(mcp_url or "")
        args: dict = {}
        if job_id:
            args["job_id"] = job_id
        if status:
            args["status"] = status
        res = await call_mcp_tool(url, ToolName.LIST_SCHEDULED_WORK.value, args)
        return {"ok": True, "result": json.loads(res) if isinstance(res, str) else res}
    items = _service(request).list_scheduled_work(job_id=job_id, status=status)
    return {"ok": True, "result": [item.model_dump(mode="json") for item in items]}


@router.post("/schedule")
async def post_scheduled_work(body: ScheduleWorkRequest, request: Request) -> dict:
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(body.mcp_url),
            ToolName.SCHEDULE_WORK.value,
            {
                "name": body.name,
                "schedule_expression": body.schedule_expression,
                "agent_id": body.agent_id,
                "trigger_type": body.trigger_type,
                "payload": body.payload,
                "job_id": body.job_id,
            },
        )
        return {"ok": True, "result": result}
    work = _service(request).schedule_work(
        name=body.name,
        schedule_expression=body.schedule_expression,
        agent_id=body.agent_id,
        trigger_type=body.trigger_type,
        payload=body.payload,
        job_id=body.job_id,
    )
    return {"ok": True, "result": work.model_dump(mode="json")}


@router.post("/schedule/{work_id}/trigger")
async def post_trigger_scheduled_work(
    work_id: str, request: Request, mcp_url: str | None = Query(None)
) -> dict:
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""),
            ToolName.TRIGGER_SCHEDULED_WORK.value,
            {"work_id": work_id},
        )
        return {"ok": True, "result": result}
    try:
        work = _service(request).trigger_scheduled_work(work_id)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return {"ok": True, "result": work.model_dump(mode="json")}


@router.post("/schedule/{work_id}/cancel")
async def post_cancel_scheduled_work(
    work_id: str, request: Request, mcp_url: str | None = Query(None)
) -> dict:
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""),
            ToolName.CANCEL_SCHEDULED_WORK.value,
            {"work_id": work_id},
        )
        return {"ok": True, "result": result}
    try:
        work = _service(request).cancel_scheduled_work(work_id)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return {"ok": True, "result": work.model_dump(mode="json")}


@router.post("/evidence")
async def post_evidence(body: AddEvidenceRequest, request: Request) -> dict:
    """Capture a research record, keeping the knowledge where it already lives."""
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(body.mcp_url),
            ToolName.ADD_EVIDENCE.value,
            {
                "source_name": body.source_name,
                "source_kind": body.source_kind,
                "name": body.name,
                "content": body.content,
                "url": body.url,
                "item_type": body.item_type,
                "job_id": body.job_id,
                "step_id": body.step_id,
                "outcome_id": body.outcome_id,
            },
        )
        return {"ok": True, "result": result}
    try:
        evidence = _service(request).add_evidence(
            source_name=body.source_name,
            source_kind=body.source_kind,
            name=body.name,
            content=body.content,
            url=body.url,
            item_type=body.item_type,
            job_id=body.job_id,
            step_id=body.step_id,
            outcome_id=body.outcome_id,
        )
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return {"ok": True, "result": evidence.model_dump(mode="json")}


@router.patch("/evidence/{evidence_id}", response_model=EvidenceUpdateResponse)
async def patch_evidence(
    evidence_id: str, body: UpdateEvidenceRequest, request: Request
) -> EvidenceUpdateResponse:
    """Update an evidence record's links (e.g. ``outcome_id`` after offline promotion)."""
    if _uses_mcp(request):
        _refuse_write_without_sidecar("evidence link")
    updates = body.model_dump(exclude_unset=True, exclude={"mcp_url"})
    service = _service(request)
    existing = service.get_evidence(evidence_id)
    if existing is None:
        raise _as_http_error(EvidenceNotFoundError(evidence_id))
    if not updates:
        return EvidenceUpdateResponse(ok=True, result=existing)
    if "job_id" in updates and updates["job_id"] is not None:
        if service.get_job(updates["job_id"]) is None:
            raise _as_http_error(JobNotFoundError(updates["job_id"]))
    if "step_id" in updates and updates["step_id"] is not None:
        if service.get_step(updates["step_id"]) is None:
            raise _as_http_error(StepNotFoundError(updates["step_id"]))
    if "outcome_id" in updates and updates["outcome_id"] is not None:
        if service.get_outcome(updates["outcome_id"]) is None:
            raise _as_http_error(OutcomeNotFoundError(updates["outcome_id"]))
    updated = service.repo.update_evidence(evidence_id, updates)
    if updated is None:
        raise _as_http_error(EvidenceNotFoundError(evidence_id))
    return EvidenceUpdateResponse(ok=True, result=updated)


@router.delete("/evidence/{evidence_id}")
async def delete_evidence(
    evidence_id: str, request: Request, mcp_url: str | None = Query(None)
) -> dict:
    if _uses_mcp(request):
        await call_mcp_tool(
            _require_mcp_url(mcp_url or ""),
            ToolName.DELETE_EVIDENCE.value,
            {"evidence_id": evidence_id},
        )
        return {"ok": True}
    try:
        _service(request).delete_evidence(evidence_id)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return {"ok": True}


@router.post("/evidence/{evidence_id}/promote")
async def promote_evidence(
    evidence_id: str, body: PromoteEvidenceRequest, request: Request
) -> dict:
    """Promote a record into a Job or a Desired Outcome."""
    if _uses_mcp(request):
        args: dict[str, Any] = {"evidence_id": evidence_id, "target": body.target}
        if body.job_id:
            args["job_id"] = body.job_id
        if body.statement:
            args["statement"] = body.statement
        if body.name:
            args["name"] = body.name
        if body.importance is not None:
            args["importance"] = body.importance
        if body.satisfaction is not None:
            args["satisfaction"] = body.satisfaction
        if body.force:
            args["force"] = True
        result = await call_mcp_tool(
            _require_mcp_url(body.mcp_url),
            ToolName.PROMOTE_EVIDENCE.value,
            args,
        )
        return {"ok": True, "result": result}
    try:
        artifact = _service(request).promote_evidence(
            evidence_id=evidence_id,
            target=body.target,
            job_id=body.job_id,
            statement=body.statement,
            name=body.name,
            importance=body.importance,
            satisfaction=body.satisfaction,
            force=body.force,
        )
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return {"ok": True, "result": artifact.model_dump(mode="json")}


def _refuse_write_without_sidecar(feature: str) -> NoReturn:
    """Refuse a write the MCP backend has no tool for, naming the reason.

    A quiet ``None`` here would be a save the caller could read as done; #312
    asks the panel to stay honestly read-only instead.
    """
    raise StudioHTTPError(
        StudioError(
            code=StudioErrorCode.VALIDATION,
            message=(
                f"Saving a {feature} needs the local Studio sidecar; "
                "the MCP backend has no tool for it."
            ),
            suggestion="Point the Studio at its local sidecar to save this.",
        )
    )


@router.get("/vision", response_model=VisionEnvelope)
def get_vision(request: Request) -> dict:
    if _uses_mcp(request):
        return {"ok": True, "result": None}
    service = _service(request)
    v2mom = service.get_v2mom()
    if v2mom is None:
        return {"ok": True, "result": None}
    return {
        "ok": True,
        "result": {
            "vision": v2mom.vision,
            "values": v2mom.values,
            "methods": v2mom.methods,
            "obstacles": v2mom.obstacles,
            "measures": v2mom.measures,
        },
    }


@router.put("/vision", response_model=VisionEnvelope)
def put_vision(body: V2MOMRequest, request: Request) -> dict:
    if _uses_mcp(request):
        _refuse_write_without_sidecar("vision")
    service = _service(request)
    v2mom = service.save_v2mom(
        V2MOM(
            vision=body.vision,
            values=body.values,
            methods=body.methods,
            obstacles=body.obstacles,
            measures=body.measures,
        )
    )
    return {
        "ok": True,
        "result": {
            "vision": v2mom.vision,
            "values": v2mom.values,
            "methods": v2mom.methods,
            "obstacles": v2mom.obstacles,
            "measures": v2mom.measures,
        },
    }


@router.get("/theses", response_model=ThesisListEnvelope)
def list_theses(request: Request) -> dict:
    if _uses_mcp(request):
        return {"ok": True, "result": []}
    theses = _memory(request).list_theses()
    return {
        "ok": True,
        "result": [thesis.to_dict() for thesis in theses],
    }


@router.post("/theses", response_model=ThesisEnvelope)
def create_thesis(body: ThesisRequest, request: Request) -> dict:
    if _uses_mcp(request):
        _refuse_write_without_sidecar("bet")
    outcome = _service(request).get_outcome(body.outcome_id)
    if outcome is None:
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.NOT_FOUND,
                message=f"Outcome {body.outcome_id} not found",
            )
        )
    if outcome.importance is None or outcome.satisfaction is None:
        # A thesis stores the score it was chosen on. An unscored outcome has
        # none to freeze, and inventing one would make the bet unfalsifiable.
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.VALIDATION,
                message="Score the outcome before saving a bet on it.",
                suggestion="Add importance and satisfaction to the outcome, then save the thesis.",
            )
        )
    # The job and both scores come from the outcome just read, and the score is
    # recomputed here: a number in the request body changes nothing.
    thesis = _memory(request).add_thesis(
        outcome_id=outcome.id,
        job_id=outcome.job_id,
        statement=body.statement,
        rationale=body.rationale,
        importance=outcome.importance,
        satisfaction=outcome.satisfaction,
        opportunity_score=compute_opportunity_score(outcome.importance, outcome.satisfaction),
        created_at=body.created_at,
    )
    return {"ok": True, "result": thesis.to_dict()}


@router.delete("/theses/{thesis_id}", response_model=OkResponse)
def delete_thesis(thesis_id: str, request: Request) -> dict:
    if _uses_mcp(request):
        _refuse_write_without_sidecar("bet")
    try:
        _memory(request).delete_thesis(thesis_id)
    except StudioMemoryError as exc:
        raise StudioHTTPError(
            StudioError(code=StudioErrorCode.NOT_FOUND, message=str(exc))
        ) from exc
    return {"ok": True}


def _proposal_out(proposal: OutcomeProposal) -> ProposalOut:
    """Serialize one proposal for the Studio."""
    return ProposalOut(
        id=proposal.id,
        evidence_id=proposal.evidence_id,
        job_id=proposal.job_id,
        step_id=proposal.step_id,
        statement=proposal.statement,
        direction=proposal.direction.value,
        unit_of_measure=proposal.unit_of_measure,
        object_of_control=proposal.object_of_control,
        contextual_clarifier=proposal.contextual_clarifier,
        importance=proposal.importance,
        satisfaction=proposal.satisfaction,
        confidence=proposal.confidence,
        rationale=proposal.rationale,
        quote=proposal.quote,
        source_name=proposal.source_name,
        status=proposal.status.value,
        created_at=proposal.created_at.isoformat(),
    )


@router.post("/proposals")
async def propose_outcome_api(body: ProposeOutcomeRequest, request: Request) -> dict:
    """Mine one evidence record into a scored, approvable outcome proposal."""
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(body.mcp_url),
            ToolName.PROPOSE_OUTCOME.value,
            {"evidence_id": body.evidence_id},
        )
        return {"ok": True, "result": result}
    try:
        proposal = _service(request).propose_outcome_from_evidence(body.evidence_id)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return {"ok": True, "result": _proposal_out(proposal).model_dump(mode="json")}


@router.get("/proposals")
async def list_proposals_api(request: Request, status: str | None = Query(None)) -> dict:
    """List outcome proposals, optionally filtered by status."""
    try:
        proposal_status = ProposalStatus(status) if status is not None else None
    except ValueError as exc:
        raise StudioHTTPError(
            StudioError(
                code=StudioErrorCode.VALIDATION,
                message=f"invalid status '{status}'. Use proposed, approved, rejected, or edited.",
            ),
            status_code=422,
        ) from exc
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(request.query_params.get("mcp_url", "")),
            ToolName.LIST_PROPOSALS.value,
            {"status": status} if status else {},
        )
        return {"ok": True, "result": result}
    try:
        proposals = _service(request).list_proposals(status=proposal_status)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return {
        "ok": True,
        "result": [_proposal_out(p) for p in proposals],
    }


@router.post("/proposals/{proposal_id}/approve")
async def approve_proposal_api(
    proposal_id: str, body: ApproveProposalRequest, request: Request
) -> dict:
    """Approve a proposal and write it as an Outcome."""
    if _uses_mcp(request):
        args: dict[str, Any] = {"proposal_id": proposal_id}
        if body.statement is not None:
            args["statement"] = body.statement
        if body.importance is not None:
            args["importance"] = body.importance
        if body.satisfaction is not None:
            args["satisfaction"] = body.satisfaction
        result = await call_mcp_tool(
            _require_mcp_url(body.mcp_url),
            ToolName.APPROVE_PROPOSAL.value,
            args,
        )
        return {"ok": True, "result": result}
    try:
        outcome = _service(request).approve_proposal(
            proposal_id,
            statement=body.statement,
            importance=body.importance,
            satisfaction=body.satisfaction,
        )
    except InvalidOutcomeStatementError as exc:
        raise StudioHTTPError(
            StudioError(code=StudioErrorCode.VALIDATION, message=str(exc)),
            status_code=422,
        ) from exc
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return {"ok": True, "result": outcome.model_dump(mode="json")}


@router.post("/proposals/{proposal_id}/reject")
async def reject_proposal_api(
    proposal_id: str, body: RejectProposalRequest, request: Request
) -> dict:
    """Reject a proposal. Nothing is written to the ODI store."""
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(body.mcp_url),
            ToolName.REJECT_PROPOSAL.value,
            {"proposal_id": proposal_id},
        )
        return {"ok": True, "result": result}
    try:
        proposal = _service(request).reject_proposal(proposal_id)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return {
        "ok": True,
        "result": _proposal_out(proposal).model_dump(mode="json"),
    }


# -- sharing (issue #549) ------------------------------------------------------


def _sharing(request: Request) -> ShareService:
    return request.app.state.sharing


def _share_not_found() -> StudioHTTPError:
    """One body for every dead token, so a probe cannot tell them apart."""
    return StudioHTTPError(
        StudioError(
            code=StudioErrorCode.NOT_FOUND,
            message="This link is not available. It may have expired or been revoked.",
        ),
        status_code=404,
    )


@router.post("/share", response_model=ShareMintResponse)
def mint_share(body: MintShareRequest, request: Request) -> ShareMintResponse:
    """Mint a scoped, expiring, read-only link for one artifact.

    The raw token is returned exactly once; only its hash is stored. Creation
    happens through this route only, so the token is never minted by a page.
    """
    try:
        minted = _sharing(request).mint(body.artifact_kind, body.artifact_id, body.ttl_days)
    except UnknownArtifactError as exc:
        raise StudioHTTPError(
            StudioError(code=StudioErrorCode.NOT_FOUND, message=str(exc)),
            status_code=404,
        ) from exc
    except ShareError as exc:
        raise StudioHTTPError(
            StudioError(code=StudioErrorCode.VALIDATION, message=str(exc)),
            status_code=422,
        ) from exc
    return ShareMintResponse(**minted.to_dict())


@router.get("/share", response_model=list[dict[str, Any]])
def list_shares(request: Request) -> list[dict[str, Any]]:
    """The owner's links, without tokens: id, artifact, and the key dates."""
    return [share.to_dict() for share in _sharing(request).list_shares()]


@router.delete("/share/{share_id}")
def revoke_share(share_id: str, request: Request) -> dict[str, bool]:
    """Revoke a link. Effective immediately, and idempotent."""
    try:
        _sharing(request).revoke(share_id)
    except ShareNotFoundError as exc:
        raise _share_not_found() from exc
    return {"ok": True}


@router.get("/share/{token}", response_model=SharedArtifactResponse)
def read_shared(token: str, request: Request) -> SharedArtifactResponse:
    """Read exactly the one artifact a token names, and its own evidence.

    A malformed, unknown, expired, or revoked token is the same ``404``; the
    response never says which. There is no list and no canvas here.
    """
    try:
        payload = _sharing(request).read(token)
    except ShareNotFoundError as exc:
        raise _share_not_found() from exc
    return SharedArtifactResponse(**payload)


@router.get("/traceability", response_model=TraceabilityReportResponse)
async def get_traceability(
    request: Request,
    mcp_url: str | None = Query(None),
) -> dict[str, Any]:
    """Orphans, unfunded objectives, and links the vision dropped.

    Read-only. With no objectives defined the report carries
    ``objectives_defined: false`` and a message, not three empty sections that
    would read as a clean bill of health.
    """
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""), ToolName.GET_TRACEABILITY_REPORT.value, {}
        )
        return _payload_from_text(result)
    return _service(request).traceability_report().as_dict()


@router.get("/alignments", response_model=list[dict[str, Any]])
async def get_alignments(
    request: Request,
    outcome_id: str | None = Query(None),
    mcp_url: str | None = Query(None),
) -> list[dict[str, Any]]:
    """The V2MOM links recorded on outcomes, optionally for one outcome."""
    if _uses_mcp(request):
        arguments: dict[str, Any] = {}
        if outcome_id:
            arguments["outcome_id"] = outcome_id
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""), ToolName.GET_OUTCOME_ALIGNMENTS.value, arguments
        )
        parsed = _json_or_raw(result)
        return parsed if isinstance(parsed, list) else []
    return _service(request).list_alignments(outcome_id)


@router.post("/outcomes/{outcome_id}/alignments", response_model=dict[str, Any])
async def post_outcome_alignment(
    outcome_id: str, body: LinkOutcomeRequest, request: Request
) -> dict[str, Any]:
    """Link an outcome to one method or measure the vision currently holds."""
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(body.mcp_url),
            ToolName.LINK_OUTCOME.value,
            {"outcome_id": outcome_id, "field": body.field, "text": body.text},
        )
        return _payload_from_text(result)
    try:
        outcome = _service(request).link_outcome(outcome_id, body.field, body.text)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return outcome.model_dump(mode="json")


@router.delete("/outcomes/{outcome_id}/alignments/{field}/{key}", response_model=dict[str, Any])
async def delete_outcome_alignment(
    outcome_id: str,
    field: str,
    key: str,
    request: Request,
    mcp_url: str | None = Query(None),
) -> dict[str, Any]:
    """Remove one recorded link. Removing a link that is not there is a no-op."""
    if _uses_mcp(request):
        result = await call_mcp_tool(
            _require_mcp_url(mcp_url or ""),
            ToolName.UNLINK_OUTCOME.value,
            {"outcome_id": outcome_id, "field": field, "key": key},
        )
        return _payload_from_text(result)
    try:
        outcome = _service(request).unlink_outcome(outcome_id, field, key)
    except Exception as exc:  # noqa: BLE001
        raise _as_http_error(exc) from exc
    return outcome.model_dump(mode="json")
