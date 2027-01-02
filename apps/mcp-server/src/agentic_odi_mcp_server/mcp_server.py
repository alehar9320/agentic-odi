"""Agentic ODI MCP Server (FastMCP)."""

import argparse
import asyncio
import hmac
import json
import logging
import os
import signal
import sys
import time
from collections.abc import AsyncIterator, Mapping, Sequence
from contextlib import asynccontextmanager
from datetime import date, datetime, timezone
from typing import Any

import uvicorn
from agentic_odi_core import (
    LINK_PAIR_RULES,
    ODI_ASSISTANT_PROMPT,
    ODI_FRAMEWORK_GUIDELINES,
    TOOL_SPECS,
    AlternativeNotFoundError,
    BetNotFoundError,
    CandidateAlreadyDecidedError,
    CandidateNotFoundError,
    CandidateStatus,
    ClaimCheckError,
    ConflictError,
    CustomerOutcomeNotFoundError,
    DecisionNotFoundError,
    EntityType,
    EvidenceItemType,
    EvidenceNotFoundError,
    InterviewNotFoundError,
    InvalidOutcomeStatementError,
    Job,
    JobNotFoundError,
    JobStage,
    Link,
    MemoDecisionNotFoundError,
    MessageBudgetError,
    NotFoundError,
    OdiError,
    ODIService,
    Outcome,
    OutcomeNotFoundError,
    OutcomeStatementError,
    ProposalStatus,
    QuoteNotFoundError,
    Rejection,
    RelationshipType,
    Repository,
    ScheduledWorkNotFoundError,
    ScoreMethod,
    SignalNotFoundError,
    SnapshotNoteError,
    StepNotFoundError,
    StudyNotFoundError,
    ToolName,
    ValueOutOfRangeError,
    build_repository,
    capability_manifest,
    capability_summary,
    compute_opportunity_score,
    configure_logging,
    error_envelope,
    evaluate_outcome_statement,
    evidence_not_found,
    explain_opportunity_score,
    invalid_strategy_request,
    job_not_found,
    odi_schema,
    outcome_not_found,
    scheduled_work_not_found,
)
from agentic_odi_core import (
    accept_candidate as accept_candidate_impl,
)
from agentic_odi_core import (
    customer_outcome_not_found as _cust_not_found,
)
from agentic_odi_core import (
    merge_candidate as merge_candidate_impl,
)
from agentic_odi_core import (
    reject_candidate as reject_candidate_impl,
)
from agentic_odi_core import (
    render_memo as render_memo_text,
)
from agentic_odi_core.errors import ValidationError as CoreValidationError
from agentic_odi_core.errors import ValidationError as OdiValidationError
from agentic_odi_core.remote import StudioErrorCode
from agentic_odi_core.services import validate_link_endpoints
from agentic_odi_core.sidecar_token import issue_sidecar_token
from agentic_odi_core.similarity import token_overlap
from fastapi.responses import JSONResponse
from fastmcp import Context, FastMCP
from fastmcp.exceptions import ResourceError
from fastmcp.server.middleware import Middleware
from pydantic import ValidationError
from starlette.types import ASGIApp, Receive, Scope, Send

log = logging.getLogger(__name__)


def _studio_token() -> str:
    """Issue (or return) the per-install sidecar token shared with the sidecar."""
    return issue_sidecar_token()


class _AuthMiddleware:
    """Require the per-install bearer token on the MCP HTTP endpoint."""

    def __init__(self, app: ASGIApp, token: str) -> None:
        self.app = app
        self.token = token

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        headers = dict(scope.get("headers", []))
        auth = headers.get(b"authorization", b"").decode("latin-1")
        expected = f"Bearer {self.token}"
        if not auth or not hmac.compare_digest(auth, expected):
            response = JSONResponse(
                {"error": {"code": "unauthorized", "message": "Unauthorized"}},
                status_code=401,
            )
            await response(scope, receive, send)
            return
        await self.app(scope, receive, send)


#: The composition root. Importing this module must not build a store, touch
#: the filesystem, or freeze a configuration choice: ``configure()`` does that
#: explicitly, the way ``create_app(repo=...)`` does in the sidecar.
_repo: Repository | None = None
_service: ODIService | None = None


def configure(repo: Repository | None = None) -> ODIService:
    """Bind this process to one store and return its get_service().

    Omitting ``repo`` builds the configured repository (SQLite, or in-memory
    for ``AGENTIC_ODI_DB=:memory:``). Passing one is how a test names its store
    without import-order gymnastics.
    """
    global _repo, _service
    _repo = build_repository() if repo is None else repo
    _service = ODIService(_repo)
    return _service


def get_repository() -> Repository:
    if _repo is None:
        raise RuntimeError("MCP server is not configured; call configure() first")
    return _repo


def get_service() -> ODIService:
    if _service is None:
        raise RuntimeError("MCP server is not configured; call configure() first")
    return _service


_shutdown_complete = False


def shutdown_store() -> None:
    """Flush and close the event store. Safe to call more than once."""
    global _shutdown_complete
    if _shutdown_complete:
        return
    _shutdown_complete = True
    repo = get_repository()
    try:
        repo.commit()
    finally:
        repo.close()


@asynccontextmanager
async def _lifespan(_server: FastMCP) -> AsyncIterator[None]:
    try:
        yield
    finally:
        shutdown_store()


mcp = FastMCP("Agentic ODI", lifespan=_lifespan)


class _ToolTimingMiddleware(Middleware):
    """Emit one log line per tool call, so a slow tool is not a hung one.

    A tool call previously left no trace: an operator could not tell a slow
    call from a server that had stopped answering. This records the tool name,
    how long it took, and whether it returned an error — the error case keys on
    the same envelope code the client already branches on, so the log and the
    wire agree on one vocabulary.
    """

    async def on_call_tool(self, context: Any, call_next: Any) -> Any:
        name = getattr(context.message, "name", "unknown")
        started = time.perf_counter()
        try:
            result = await call_next(context)
        except Exception as exc:
            log.warning(
                "mcp.tool name=%s duration_ms=%d outcome=error code=%s",
                name,
                int((time.perf_counter() - started) * 1000),
                error_envelope(exc)["code"],
            )
            raise
        duration_ms = int((time.perf_counter() - started) * 1000)
        code = _envelope_code(result)
        if code is not None:
            log.warning(
                "mcp.tool name=%s duration_ms=%d outcome=error code=%s",
                name,
                duration_ms,
                code,
            )
        else:
            log.info("mcp.tool name=%s duration_ms=%d outcome=ok", name, duration_ms)
        return result


def _envelope_code(result: Any) -> str | None:
    """The error code a tool returned, or ``None`` when the tool succeeded.

    Tools answer a failure by returning the ``_fail`` envelope as their content
    rather than raising, so the timing line reads the same envelope a client
    branches on instead of inventing a second vocabulary.
    """
    content = getattr(result, "content", None) or []
    for item in content:
        text = getattr(item, "text", None)
        if not isinstance(text, str):
            continue
        try:
            payload = json.loads(text)
        except ValueError:
            continue
        if isinstance(payload, dict) and isinstance(payload.get("error"), dict):
            code = payload["error"].get("code")
            if isinstance(code, str):
                return code
    return None


mcp.add_middleware(_ToolTimingMiddleware())


def _fail(exc: BaseException, sentence: str | None = None) -> str:
    """The one way a tool answers a failure: an envelope and the same sentence.

    ``error_envelope`` chooses the code from the exception's kind, so a client
    branches without reading English. ``sentence`` is where a handler has a
    wording clients already quote back (``Job not found: <id>`` from the shared
    message helpers): it travels verbatim, so adding a code never rewrites the
    prose a text-only client sees.
    """
    envelope = error_envelope(exc)
    if envelope["code"] == StudioErrorCode.STORE_CORRUPT.value:
        # The raw StoreCorrupt sentence names the database path and check
        # problems; error_envelope logged that detail and kept this fixed
        # message for the wire. Do not let a handler's raw sentence restore it.
        body = envelope["message"]
        human = f"Error: {body}"
    else:
        human = sentence if sentence is not None else f"Error: {exc}"
        body = human[len("Error:") :].strip() if human.lower().startswith("error:") else human
    return json.dumps({"error": {**envelope, "message": body}, "message": human})


def _decision_not_found(decision_id: str) -> str:
    return _fail(DecisionNotFoundError(decision_id), f"Error: decision not found: {decision_id}")


def _step_not_found(step_id: str | None) -> str:
    return _fail(StepNotFoundError(str(step_id)), f"Error: Step with ID {step_id} not found.")


def _outcome_not_found(outcome_id: str | None) -> str:
    return _fail(
        OutcomeNotFoundError(str(outcome_id)), f"Error: Outcome with ID {outcome_id} not found."
    )


def _bet_not_found(bet_id: str | None) -> str:
    return f"Error: Bet with ID {bet_id} not found."


def _segment_not_found(segment_id: str | None) -> str:
    return f"Error: Segment with ID {segment_id} not found."


def _strategy_not_found(strategy_id: str | None) -> str:
    return f"Error: Strategy with ID {strategy_id} not found."


def _first_line(text: str) -> str:
    for line in text.splitlines():
        stripped = line.strip()
        if stripped:
            return stripped
    return ""


def _evidence_not_found(evidence_id: str, hint: str | None = None) -> str:
    message = f"Error: Evidence with ID {evidence_id} not found."
    if hint:
        message = f"{message} {hint}"
    return _fail(EvidenceNotFoundError(evidence_id, hint), message)


# ---------------------------------------------------------------------------
# Read-only resources. Every one has a read-tool twin and calls the same
# ODIService method, so browsing clients and tool-only clients cannot disagree.
# ---------------------------------------------------------------------------

_RESOURCE_PAGE_DEFAULT = 25
_RESOURCE_PAGE_MAX = 100


def _resource_page(limit: int | None, offset: int) -> tuple[int, int]:
    """Validate the body-level page window shared by every list resource."""
    if offset < 0:
        raise ResourceError(f"offset must be 0 or greater, got {offset}.")
    page_limit = _RESOURCE_PAGE_DEFAULT if limit is None else limit
    if not 1 <= page_limit <= _RESOURCE_PAGE_MAX:
        raise ResourceError(f"limit must be between 1 and {_RESOURCE_PAGE_MAX}, got {page_limit}.")
    return page_limit, offset


def _envelope(
    items: list[dict[str, Any]], *, limit: int, offset: int, total: int
) -> dict[str, Any]:
    next_offset = offset + len(items)
    return {
        "items": items,
        "page": {
            "limit": limit,
            "offset": offset,
            "total": total,
            "next_offset": next_offset if next_offset < total else None,
        },
    }


def _outcomes_by_score(outcomes: list[Outcome]) -> list[dict[str, Any]]:
    ranked = sorted(
        outcomes,
        key=lambda item: (item.opportunity_score is None, -(item.opportunity_score or 0.0)),
    )
    return [item.model_dump(mode="json") for item in ranked]


def _landscape_document(jobs: Sequence[Job]) -> dict[str, Any]:
    """Every job and its outcomes, capped per job but counted in full.

    A job can hold more outcomes than one body should carry, so the document
    returns at most ``_RESOURCE_PAGE_MAX`` rows per job. ``counts`` still
    describes the whole store: a capped list that reported its own length as
    the total would read as "this is everything" when it is not.
    """
    returned: list[Outcome] = []
    total: list[Outcome] = []
    documents: list[dict[str, Any]] = []
    for job in jobs:
        outcomes = get_service().get_outcomes(job_id=job.id)
        total.extend(outcomes)
        returned.extend(outcomes[:_RESOURCE_PAGE_MAX])
        documents.append(job.model_dump(mode="json"))
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "source": "local",
        "jobs": documents,
        "outcomes": _outcomes_by_score(returned),
        "counts": {
            "jobs": len(jobs),
            "outcomes": len(total),
            "underserved": sum(
                1
                for item in total
                if item.opportunity_score is not None and item.opportunity_score > 10
            ),
        },
    }


@mcp.resource(
    "odi://schema",
    name="odi-schema",
    description="The canonical JSON schema for every ODI entity.",
    mime_type="application/schema+json",
)
def odi_schema_resource() -> dict[str, Any]:
    return odi_schema()


@mcp.resource(
    "odi://capabilities",
    description="The generated manifest of the MCP tool surface.",
    mime_type="application/json",
)
def capabilities_resource() -> dict[str, Any]:
    return capability_manifest()


@mcp.resource(
    "odi://framework",
    description="The ODI framework guidelines as Markdown.",
    mime_type="text/markdown",
)
def framework_resource() -> str:
    return ODI_FRAMEWORK_GUIDELINES


@mcp.resource(
    "odi://landscape",
    description="Every job and its ranked outcomes, with counts.",
    mime_type="application/json",
)
def landscape_resource() -> dict[str, Any]:
    return _landscape_document(get_service().get_jobs())


@mcp.resource(
    "odi://vision",
    description="The Studio brief. Not stored on the MCP server yet.",
    mime_type="application/json",
)
def vision_resource() -> dict[str, Any]:
    # No server-side brief store exists. An empty 200 would read as "no vision".
    raise ResourceError(
        "Vision is not stored on the MCP server yet: no brief store exists. "
        "Capture it in the Studio; this resource will return it once it persists."
    )


@mcp.resource(
    "odi://jobs/{job_id}",
    description="One Job-to-be-Done by id.",
    mime_type="application/json",
)
def job_resource(job_id: str) -> dict[str, Any]:
    job = get_service().get_job(job_id)
    if job is None:
        raise ResourceError(job_not_found(job_id))
    return job.model_dump(mode="json")


@mcp.resource(
    "odi://jobs/{job_id}/landscape",
    description="One job's outcomes, ranked, with counts.",
    mime_type="application/json",
)
def job_landscape_resource(job_id: str) -> dict[str, Any]:
    job = get_service().get_job(job_id)
    if job is None:
        raise ResourceError(job_not_found(job_id))
    return _landscape_document([job])


@mcp.resource(
    "odi://outcomes/{outcome_id}",
    description="One desired outcome by id.",
    mime_type="application/json",
)
def outcome_resource(outcome_id: str) -> dict[str, Any]:
    outcome = get_service().get_outcome(outcome_id)
    if outcome is None:
        raise ResourceError(outcome_not_found(outcome_id))
    return outcome.model_dump(mode="json")


@mcp.resource(
    "odi://evidence/{evidence_id}",
    description="One captured evidence record by id.",
    mime_type="application/json",
)
def evidence_resource(evidence_id: str) -> dict[str, Any]:
    evidence = get_service().get_evidence(evidence_id)
    if evidence is None:
        raise ResourceError(evidence_not_found(evidence_id))
    return evidence.model_dump(mode="json")


@mcp.resource(
    "odi://evidence{?job_id,outcome_id,limit,offset}",
    description="Evidence records, filtered and paged.",
    mime_type="application/json",
)
def evidence_list_resource(
    job_id: str | None = None,
    outcome_id: str | None = None,
    limit: int | None = None,
    offset: int = 0,
) -> dict[str, Any]:
    page_limit, page_offset = _resource_page(limit, offset)
    records = get_service().list_evidence(job_id=job_id, outcome_id=outcome_id)
    window = records[page_offset : page_offset + page_limit]
    return _envelope(
        [record.model_dump(mode="json") for record in window],
        limit=page_limit,
        offset=page_offset,
        total=len(records),
    )


def _interview_not_found(interview_id: str) -> str:
    return _fail(
        InterviewNotFoundError(interview_id), f"Error: Interview with ID {interview_id} not found."
    )


def _quote_not_found(quote_id: str) -> str:
    return f"Error: Quote with ID {quote_id} not found."


def _candidate_not_found(candidate_id: str) -> str:
    return f"Error: Outcome candidate with ID {candidate_id} not found."


@mcp.prompt
def odi_assistant_prompt() -> str:
    return ODI_ASSISTANT_PROMPT


@mcp.tool
def add_job(name: str, description: str | None = None) -> str:
    """Create a Job-to-be-Done.

    ``name`` is the Job-to-be-Done statement in the format
    [Verb] + [Object] + [Contextual Clarifier], e.g. "Pass on life lessons to
    children". When the user describes the job conversationally, massage their
    sentence into that form instead of copying it; keep their own words in
    ``description`` when they add context. A stable functional goal is a job,
    never a product or a feature.
    """
    job = get_service().add_job(name=name, description=description)
    return f"Job created successfully: {job.model_dump_json()}"


@mcp.tool
def get_jobs(limit: int | None = None, offset: int = 0) -> str:
    """List jobs.

    ``limit`` caps how many jobs are returned and ``offset`` skips that many
    first, so a client can walk a long list without re-reading all of it.
    """
    jobs = get_service().get_jobs(limit=limit, offset=offset)
    return json.dumps([job.model_dump() for job in jobs])


@mcp.tool
def get_job(job_id: str) -> str:
    job = get_service().get_job(job_id)
    if job is None:
        return _fail(JobNotFoundError(job_id), f"Error: Job with ID {job_id} not found.")
    return job.model_dump_json()


@mcp.tool
def add_step(
    job_id: str,
    name: str,
    order: int,
    stage: JobStage | None = None,
    allow_empty_job_map: bool = False,
) -> str:
    try:
        step = get_service().add_step(
            job_id=job_id,
            name=name,
            order=order,
            stage=stage,
            allow_empty_job_map=allow_empty_job_map,
        )
    except JobNotFoundError:
        return _fail(JobNotFoundError(job_id), job_not_found(job_id))
    except ValueOutOfRangeError as exc:
        return _fail(exc)
    except OdiError as exc:
        return _fail(exc)
    return f"Step created successfully: {step.model_dump_json()}"


@mcp.tool
def get_job_map(job_id: str, limit: int | None = None, offset: int = 0) -> str:
    job = get_service().get_job(job_id)
    if job is None:
        return _fail(JobNotFoundError(job_id), f"Error: Job with ID {job_id} not found.")
    steps = get_service().get_job_map(job_id, limit=limit, offset=offset)
    return json.dumps([step.model_dump() for step in steps])


@mcp.tool
def add_outcome(
    job_id: str,
    statement: str,
    importance: float | None = None,
    satisfaction: float | None = None,
    step_id: str | None = None,
    importance_n: int | None = None,
    satisfaction_n: int | None = None,
    score_method: ScoreMethod = "estimate",
    note: str | None = None,
    claim_check: dict[str, Any] | None = None,
    objectives: list[dict[str, str]] | None = None,
) -> str:
    """Add a desired Outcome to a Job.

    A score needs the questions behind it. Put three questions to the person —
    four when the claim is broad — before any number, and let them answer or skip
    with a reason; never answer your own question and count it.

    When you supply ``importance`` or ``satisfaction`` you must also supply
    ``claim_check`` — the questions you asked and what came back::

        {
          "asked": ["How often does this happen?", "What do you do today?"],
          "answers": ["Weekly", "A spreadsheet"],
          "skips": [{"question": "What does it cost?", "reason": "never measured"}]
        }

    Each skip needs a reason. To record an outcome before you have asked, omit
    both scores: an unscored outcome is legal, a bare number is not.

    ``importance_n``/``satisfaction_n`` are how many people stand behind each
    score, when known; omit them for a single-person estimate.
    ``score_method`` is ``estimate`` (one person's judgment), ``survey`` or
    ``import``. A count above one with ``estimate`` is refused, because an
    estimate cannot have asked people.
    ``note`` (max 500 characters) records why the number was given; it is kept
    with the score snapshot.
    ``objectives`` names the V2MOM methods and measures this outcome advances,
    each as ``{"field": "method" | "measure", "text": "<objective text>"}``. The
    text must match an entry the vision holds now; an unknown one is refused with
    the entries that do exist. Omit it (or pass ``[]``) for an unlinked outcome.
    """
    if get_service().get_job(job_id) is None:
        return _fail(JobNotFoundError(job_id), f"Error: Job with ID {job_id} not found.")
    for score in (importance, satisfaction):
        if score is not None and not (1.0 <= score <= 10.0):
            return _fail(
                ValueOutOfRangeError("importance and satisfaction must be between 1.0 and 10.0")
            )
    scored = importance is not None or satisfaction is not None
    if scored and claim_check is None:
        return _fail(
            ClaimCheckError(
                "add_outcome cannot record a score without a claim_check. "
                "Ask the customer the questions that produce this number, then pass "
                "claim_check with asked/answers/skips (each skip needs a reason). "
                "To record an outcome before asking, omit importance and satisfaction."
            )
        )
    try:
        outcome = get_service().add_outcome(
            job_id=job_id,
            statement=statement,
            importance=importance,
            satisfaction=satisfaction,
            step_id=step_id,
            importance_n=importance_n,
            satisfaction_n=satisfaction_n,
            score_method=score_method,
            note=note,
            claim_check=claim_check,
            objectives=objectives,
        )
    except JobNotFoundError:
        return _fail(JobNotFoundError(job_id), f"Error: Job with ID {job_id} not found.")
    except StepNotFoundError:
        return _step_not_found(step_id)
    except SnapshotNoteError as exc:
        return _fail(exc)
    except ValueOutOfRangeError as exc:
        return _fail(exc)
    except ClaimCheckError as exc:
        return _fail(exc)
    except CoreValidationError as exc:
        return _fail(exc)
    except OutcomeStatementError as exc:
        return _fail(exc)
    except ValidationError:
        return _fail(
            CoreValidationError("score_method 'estimate' cannot carry a sample count above 1")
        )
    return f"Outcome created successfully: {outcome.model_dump_json()}"


@mcp.tool
def get_outcomes(
    job_id: str,
    step_id: str | None = None,
    limit: int | None = None,
    offset: int = 0,
    sort: str = "opportunity_score",
) -> str:
    job = get_service().get_job(job_id)
    if job is None:
        return _fail(JobNotFoundError(job_id), f"Error: Job with ID {job_id} not found.")
    outcomes = get_service().get_outcomes(
        job_id=job_id, step_id=step_id, limit=limit, offset=offset, sort=sort
    )
    return json.dumps([outcome.model_dump() for outcome in outcomes])


@mcp.tool
def add_customer_outcome(
    job_id: str,
    customer_value: dict[str, Any],
    business_value: dict[str, Any],
    step_id: str | None = None,
) -> str:
    try:
        co = get_service().add_customer_outcome(
            job_id=job_id,
            customer_value=customer_value,
            business_value=business_value,
            step_id=step_id,
        )
    except JobNotFoundError:
        return _fail(JobNotFoundError(job_id), f"Error: Job with ID {job_id} not found.")
    except StepNotFoundError:
        return _step_not_found(step_id)
    except (ValidationError, CoreValidationError) as e:
        return _fail(e)
    return f"Customer outcome created successfully: {co.model_dump_json()}"


@mcp.tool
def get_customer_outcome(outcome_id: str) -> str:
    try:
        co = get_service().get_customer_outcome(outcome_id)
    except CustomerOutcomeNotFoundError:
        return _fail(CustomerOutcomeNotFoundError(outcome_id), _cust_not_found(outcome_id))
    return co.model_dump_json()


@mcp.tool
def list_customer_outcomes(
    job_id: str | None = None, limit: int | None = None, offset: int = 0
) -> str:
    """List customer outcomes, optionally for one job and one page at a time."""
    outcomes = get_service().list_customer_outcomes(job_id=job_id, limit=limit, offset=offset)
    return json.dumps([o.model_dump() for o in outcomes])


@mcp.tool
def update_customer_outcome(
    outcome_id: str,
    direction: str | None = None,
    unit_of_measure: str | None = None,
    object_of_control: str | None = None,
    contextual_clarifier: str | None = None,
    statement: str | None = None,
    importance: float | None = None,
    satisfaction: float | None = None,
    category: str | None = None,
    business_statement: str | None = None,
    detail: str | None = None,
    estimated_annual_value: float | None = None,
    confidence: float | None = None,
    step_id: str | None = None,
    value_metrics: list[dict] | None = None,
) -> str:
    try:
        co = get_service().get_customer_outcome(outcome_id)
    except CustomerOutcomeNotFoundError:
        return _fail(CustomerOutcomeNotFoundError(outcome_id), _cust_not_found(outcome_id))
    updates: dict[str, Any] = {}
    cv_d = co.customer_value.model_dump()
    if direction is not None:
        cv_d["direction"] = direction
    if unit_of_measure is not None:
        cv_d["unit_of_measure"] = unit_of_measure
    if object_of_control is not None:
        cv_d["object_of_control"] = object_of_control
    if contextual_clarifier is not None:
        cv_d["contextual_clarifier"] = contextual_clarifier
    if statement is not None:
        cv_d["statement"] = statement
    if importance is not None:
        cv_d["importance"] = importance
    if satisfaction is not None:
        cv_d["satisfaction"] = satisfaction
    if value_metrics is not None:
        cv_d["value_metrics"] = value_metrics
    updates["customer_value"] = cv_d
    bv_d = co.business_value.model_dump()
    if category is not None:
        bv_d["category"] = category
    if business_statement is not None:
        bv_d["statement"] = business_statement
    if detail is not None:
        bv_d["detail"] = detail
    if estimated_annual_value is not None:
        bv_d["estimated_annual_value"] = estimated_annual_value
    if confidence is not None:
        bv_d["confidence"] = confidence
    updates["business_value"] = bv_d
    if step_id is not None:
        updates["step_id"] = step_id
    try:
        co2 = get_service().update_customer_outcome(outcome_id, updates)
    except CustomerOutcomeNotFoundError:
        return _fail(CustomerOutcomeNotFoundError(outcome_id), _cust_not_found(outcome_id))
    except (ValidationError, CoreValidationError) as e:
        return _fail(e)
    return f"Customer outcome updated successfully: {co2.model_dump_json()}"


@mcp.tool
def delete_customer_outcome(outcome_id: str) -> str:
    try:
        get_service().delete_customer_outcome(outcome_id)
    except CustomerOutcomeNotFoundError:
        return _fail(CustomerOutcomeNotFoundError(outcome_id), _cust_not_found(outcome_id))
    return f"Customer outcome deleted successfully: {outcome_id}"


@mcp.tool
def add_alternative(
    job_id: str,
    name: str,
    kind: str,
    notes: str | None = None,
    source_kind: str = "manual",
) -> str:
    """Record what a customer uses today for one Job (M2-07).

    ``kind`` is one of product, service, workaround, manual, nothing. A
    ``nothing`` row is real evidence for a new-market bet, not an absent record.
    ``source_kind`` is one of the provisional set ALTERNATIVE_SOURCE_KINDS.
    """
    try:
        alternative = get_service().add_alternative(job_id, name, kind, notes, source_kind)
    except JobNotFoundError:
        return job_not_found(job_id)
    except (ValidationError, CoreValidationError) as e:
        return _fail(e)
    return json.dumps(alternative.model_dump())


@mcp.tool
def get_alternative(alternative_id: str) -> str:
    """Get a single Alternative by ID."""
    try:
        alternative = get_service().get_alternative(alternative_id)
    except AlternativeNotFoundError as exc:
        return _fail(exc, f"Error: Alternative with ID {alternative_id} not found.")
    return json.dumps(alternative.model_dump())


@mcp.tool
def list_alternatives(job_id: str | None = None, limit: int | None = None, offset: int = 0) -> str:
    """List the Alternatives recorded for a Job."""
    items = get_service().list_alternatives(job_id, limit=limit, offset=offset)
    return json.dumps([item.model_dump() for item in items])


@mcp.tool
def add_solution(
    title: str,
    hypothesis: str,
    outcome_ids: list[str],
    evidence_ids: list[str] | None = None,
    strategy_path: str | None = None,
) -> str:
    """Propose a solution for one or more underserved outcomes (Stage 6).

    Refuses the proposal when none of the linked outcomes is underserved, so a
    solution is never recorded for an already-served need.
    """
    try:
        solution = get_service().add_solution(
            title=title,
            hypothesis=hypothesis,
            outcome_ids=outcome_ids,
            evidence_ids=evidence_ids,
            strategy_path=strategy_path,
        )
    except OutcomeNotFoundError as exc:
        return _fail(exc)
    except CoreValidationError as exc:
        return _fail(exc)
    return json.dumps(solution.model_dump(mode="json"))


@mcp.tool
def delete_alternative(alternative_id: str) -> str:
    """Delete an Alternative and its links; its outcomes stay intact."""
    try:
        get_service().delete_alternative(alternative_id)
    except AlternativeNotFoundError as exc:
        return _fail(exc, f"Error: Alternative with ID {alternative_id} not found.")
    return f"Alternative deleted successfully: {alternative_id}"


@mcp.tool
def link_alternative(
    outcome_id: str,
    alternative_id: str,
    adequacy: float,
    usage_n: int | None = None,
    note: str | None = None,
) -> str:
    """Rate one Alternative against one Outcome with the customer's adequacy (1-10)."""
    try:
        link = get_service().link_alternative(outcome_id, alternative_id, adequacy, usage_n, note)
    except OutcomeNotFoundError:
        return _outcome_not_found(outcome_id)
    except AlternativeNotFoundError as exc:
        return _fail(exc, f"Error: Alternative with ID {alternative_id} not found.")
    except (ValidationError, CoreValidationError) as e:
        return _fail(e)
    return json.dumps(link.model_dump())


@mcp.tool
def unlink_alternative(outcome_id: str, alternative_id: str) -> str:
    """Remove one Alternative-to-Outcome link; both records stay."""
    try:
        get_service().unlink_alternative(outcome_id, alternative_id)
    except (ValidationError, CoreValidationError) as e:
        return _fail(e)
    return json.dumps({"outcome_id": outcome_id, "alternative_id": alternative_id})


@mcp.tool
def get_outcome_alternatives(outcome_id: str) -> str:
    """The Alternatives recorded for one Outcome, with each adequacy rating."""
    try:
        pairs = get_service().outcome_alternatives(outcome_id)
    except OutcomeNotFoundError:
        return _outcome_not_found(outcome_id)
    return json.dumps(
        [
            {"alternative": alternative.model_dump(), "link": link.model_dump()}
            for alternative, link in pairs
        ]
    )


@mcp.tool
def get_has_existing_solution(outcome_id: str) -> str:
    """Whether an existing solution is recorded for an outcome (M2-07).

    One of ``yes`` (a solution is recorded), ``no_linked_nothing`` (we asked and
    the customer uses nothing today), or ``no_link_at_all`` (we have not asked).
    Only ``yes`` means a solution exists; an empty inventory is not evidence.
    """
    try:
        verdict = get_service().has_existing_solution(outcome_id)
    except OutcomeNotFoundError:
        return _outcome_not_found(outcome_id)
    return json.dumps({"outcome_id": outcome_id, "existing_solution": verdict})


@mcp.tool
def list_alternative_links(job_id: str) -> str:
    """Every recorded alternative for one Job, each with its outcome and adequacy (M2-07.2).

    One call reads the whole job's inventory so a facet can compute a solution
    state per outcome without a request per row. An unknown job is refused
    rather than reported as an empty inventory.
    """
    try:
        triples = get_service().job_outcome_alternatives(job_id)
    except JobNotFoundError:
        return job_not_found(job_id)
    return json.dumps(
        [
            {
                "outcome_id": outcome_id,
                "alternative": alternative.model_dump(),
                "link": link.model_dump(),
            }
            for outcome_id, alternative, link in triples
        ]
    )


@mcp.tool
def compute_opportunity(importance: float, satisfaction: float) -> str:
    if not (1.0 <= importance <= 10.0) or not (1.0 <= satisfaction <= 10.0):
        return _fail(
            ValueOutOfRangeError("importance and satisfaction must be between 1.0 and 10.0")
        )
    score = compute_opportunity_score(importance, satisfaction)
    return f"Opportunity score: {score:.2f}"


@mcp.tool
def explain_opportunity(importance: float, satisfaction: float) -> str:
    """Explain the algebra behind an ODI opportunity score.

    Returns the two inputs, their gap, the score, the 10 threshold, and whether
    the result is underserved. It answers with arithmetic only: it does not
    change the formula, and it stores nothing.
    """
    if not (1.0 <= importance <= 10.0) or not (1.0 <= satisfaction <= 10.0):
        return _fail(
            ValueOutOfRangeError("importance and satisfaction must be between 1.0 and 10.0")
        )
    explanation = explain_opportunity_score(importance, satisfaction)
    return json.dumps(explanation)


@mcp.tool
def get_odi_framework_guidelines() -> str:
    return ODI_FRAMEWORK_GUIDELINES


@mcp.tool
def get_capabilities() -> str:
    return capability_summary()


@mcp.tool
def get_capabilities_manifest() -> str:
    return json.dumps(capability_manifest())


@mcp.tool
def get_health() -> str:
    """Report whether the ODI store can be queried right now."""
    if get_repository().health():
        return json.dumps({"status": "ok", "store": "accessible"})
    return json.dumps({"status": "degraded", "store": "locked"})


@mcp.tool
def get_step(step_id: str) -> str:
    step = get_service().get_step(step_id)
    if step is None:
        return _step_not_found(step_id)
    return step.model_dump_json()


@mcp.tool
def get_outcome(outcome_id: str) -> str:
    outcome = get_service().get_outcome(outcome_id)
    if outcome is None:
        return _outcome_not_found(outcome_id)
    return outcome.model_dump_json()


@mcp.tool
def update_job(job_id: str, name: str | None = None, description: str | None = None) -> str:
    updates: dict = {}
    if name is not None:
        updates["name"] = name
    if description is not None:
        updates["description"] = description
    try:
        job = get_service().update_job(job_id, updates)
    except JobNotFoundError:
        return _fail(JobNotFoundError(job_id), job_not_found(job_id))
    except (CoreValidationError, ValueError) as exc:
        return _fail(exc)
    return f"Job updated successfully: {job.model_dump_json()}"


@mcp.tool
def delete_job(job_id: str) -> str:
    try:
        get_service().delete_job(job_id)
    except JobNotFoundError:
        return _fail(JobNotFoundError(job_id), job_not_found(job_id))
    return f"Job deleted successfully: {job_id}"


@mcp.tool
def update_step(step_id: str, name: str | None = None, order: int | None = None) -> str:
    updates: dict = {}
    if name is not None:
        updates["name"] = name
    if order is not None:
        updates["order"] = order
    try:
        step = get_service().update_step(step_id, updates)
    except StepNotFoundError:
        return _step_not_found(step_id)
    except (CoreValidationError, ValueError) as exc:
        return _fail(exc)
    return f"Step updated successfully: {step.model_dump_json()}"


@mcp.tool
def delete_step(step_id: str) -> str:
    try:
        get_service().delete_step(step_id)
    except StepNotFoundError:
        return _step_not_found(step_id)
    return f"Step deleted successfully: {step_id}"


@mcp.tool
def update_outcome(
    outcome_id: str,
    statement: str | None = None,
    importance: float | None = None,
    satisfaction: float | None = None,
    step_id: str | None = None,
    importance_n: int | None = None,
    satisfaction_n: int | None = None,
    score_method: ScoreMethod | None = None,
    at: str | None = None,
    note: str | None = None,
    objectives: list[dict[str, str]] | None = None,
) -> str:
    """Update an Outcome's statement, scores, or sample metadata.

    The resulting whole record is validated, so switching a survey to
    ``estimate`` while a count above one remains is refused. ``note`` (max 500
    characters) records why the number was given; it is kept with the score
    snapshot.
    """
    updates: dict = {}
    if statement is not None:
        updates["statement"] = statement
    if importance is not None:
        updates["importance"] = importance
    if satisfaction is not None:
        updates["satisfaction"] = satisfaction
    if step_id is not None:
        updates["step_id"] = step_id
    if importance_n is not None:
        updates["importance_n"] = importance_n
    if satisfaction_n is not None:
        updates["satisfaction_n"] = satisfaction_n
    if score_method is not None:
        updates["score_method"] = score_method
    if objectives is not None:
        updates["objectives"] = objectives
    try:
        updated = get_service().update_outcome(outcome_id, updates, at=at, note=note)
    except OutcomeNotFoundError:
        return _outcome_not_found(outcome_id)
    except OutcomeStatementError as exc:
        return _fail(exc)
    except SnapshotNoteError as exc:
        return _fail(exc)
    except CoreValidationError as exc:
        return _fail(exc)
    except ValueOutOfRangeError as exc:
        return _fail(exc)
    except OdiValidationError as exc:
        return _fail(exc, f"Error: {_first_line(str(exc))}")
    except ValidationError as exc:
        if "estimate" in str(exc):
            return _fail(
                CoreValidationError("score_method 'estimate' cannot carry a sample count above 1")
            )
        return _fail(exc, f"Error: {_first_line(str(exc))}")
    return f"Outcome updated successfully: {updated.model_dump_json()}"


@mcp.tool
def set_outcome_value(
    outcome_id: str,
    estimate: float | None,
    unit: str | None = None,
    basis: str = "estimate",
    n: int | None = None,
    source: str | None = None,
) -> str:
    """Record what an opportunity is worth, with its basis (W1/ALH-64).

    Pass ``estimate=None`` to clear a value. A ``market`` or ``pilot`` basis
    requires a ``source``. The estimate is a judgement the caller supplies; it is
    never derived from the opportunity score.
    """
    try:
        updated = get_service().set_outcome_value(
            outcome_id,
            estimate,
            unit=unit,  # type: ignore[arg-type]
            basis=basis,  # type: ignore[arg-type]
            n=n,
            source=source,
        )
    except OutcomeNotFoundError:
        return _outcome_not_found(outcome_id)
    except (OdiError, ValueError) as exc:
        return _fail(exc, f"Error: {_first_line(str(exc))}")
    return f"Outcome value updated successfully: {updated.model_dump_json()}"


@mcp.tool
def get_outcome_history(outcome_id: str) -> str:
    """List the accepted score snapshots for an Outcome, oldest first.

    A snapshot records the score and its sample/method companions, so "did it
    move?" is a subtraction.
    """
    try:
        snapshots = get_service().get_score_history(outcome_id)
    except OutcomeNotFoundError:
        return _outcome_not_found(outcome_id)
    return json.dumps([snapshot.model_dump() for snapshot in snapshots])


@mcp.tool
def get_outcome_delta(outcome_id: str, since: str | None = None) -> str:
    """The signed score change across an Outcome's recorded snapshots.

    ``since`` selects the baseline: the last snapshot at or before that ISO-8601
    timestamp. A ``since`` before the first snapshot is an explicit error, not a
    zero baseline. Without ``since`` the baseline is the earliest snapshot.
    """
    try:
        delta = get_service().get_outcome_delta(outcome_id, since)
    except OutcomeNotFoundError:
        return _outcome_not_found(outcome_id)
    except (ValidationError, CoreValidationError) as exc:
        return _fail(exc)
    return json.dumps(
        {
            "outcome_id": delta.outcome_id,
            "importance": delta.importance,
            "satisfaction": delta.satisfaction,
            "opportunity": delta.opportunity,
            "direction": delta.direction,
        }
    )


@mcp.tool
def get_outcome_interval(outcome_id: str) -> str:
    """The stored band and its provenance for an Outcome, or a no-band result.

    Reports the persisted bounds with the sample, seed, confidence level,
    method and computed-at they were recorded with, and whether a later
    snapshot moved the score the band was computed from. ``band: null`` means
    the score carries no band at all — an estimate or an unscored outcome —
    which is never the same as a zero-width band.
    """
    try:
        provenance = get_service().get_outcome_interval(outcome_id)
    except OutcomeNotFoundError:
        return _outcome_not_found(outcome_id)
    if provenance is None:
        return json.dumps({"outcome_id": outcome_id, "band": None})
    return json.dumps(
        {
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
        }
    )


@mcp.tool
def get_outcome_inputs(outcome_id: str) -> str:
    """The paired survey inputs a stored band was reproduced from (B3.1).

    Returns the de-identified paired ``(importance, satisfaction)`` values and
    the versioned input ref, so a stored band can be reproduced after a reload.
    ``inputs: null`` means no input set is retained — a legacy or aggregate-only
    outcome — which is never an empty list that would read as zero responses.
    """
    try:
        inputs = get_service().get_outcome_inputs(outcome_id)
    except OutcomeNotFoundError:
        return _outcome_not_found(outcome_id)
    if inputs is None:
        return json.dumps({"outcome_id": outcome_id, "inputs": None})
    return json.dumps(
        {
            "outcome_id": outcome_id,
            "inputs": [
                {
                    "respondent_id": item.respondent_id,
                    "importance": item.importance,
                    "satisfaction": item.satisfaction,
                }
                for item in inputs
            ],
        }
    )


@mcp.tool
def import_survey(rows: list[dict[str, Any]]) -> str:
    """Land a survey's per-outcome means, sample and band on matching Outcomes.

    References are exact: an ``outcome_id`` must exist and an
    ``outcome_statement`` must match exactly one outcome. A malformed row or an
    unresolved reference fails the whole import without a partial write.
    """
    try:
        updated = get_service().import_survey(rows)
    except OutcomeNotFoundError as exc:
        return _fail(exc)
    except (ValidationError, CoreValidationError) as exc:
        return _fail(exc)
    return json.dumps({outcome_id: outcome.model_dump() for outcome_id, outcome in updated.items()})


@mcp.tool
def get_survey_import_plan(
    rows: list[dict[str, Any]], confirmed_matches: dict[str, str] | None = None
) -> str:
    """Plan a survey import without writing: every row's fate and line number.

    Returns the per-row accepted/unmatched/ambiguous/invalid report with a
    ``counts`` summary, so a dry run shows the report the real run would produce
    and no row disappears without a report line.
    """
    plan = get_service().get_survey_import_plan(rows, confirmed_matches=confirmed_matches)
    counts = {"accepted": 0, "unmatched": 0, "ambiguous": 0, "invalid": 0}
    reports = []
    for row in plan.rows:
        counts[row.status] += 1
        reports.append(
            {
                "line": row.line,
                "status": row.status,
                "reason": row.reason,
                "outcome_ref": row.outcome_ref,
                "suggestion": row.suggestion,
            }
        )
    counts["total"] = len(plan.rows)
    return json.dumps({"rows": reports, "counts": counts, "writable": plan.writable})


@mcp.tool
def commit_survey_import(
    rows: list[dict[str, Any]], confirmed_matches: dict[str, str] | None = None
) -> str:
    """Write a survey import only when every row resolves; otherwise refuse.

    A plan with any unmatched, ambiguous or invalid row is refused as a whole, so
    a partial score write is impossible. Accepted rows land through the same
    sample/band path as ``import_survey``.
    """
    try:
        updated = get_service().commit_survey_import(rows, confirmed_matches=confirmed_matches)
    except OutcomeNotFoundError as exc:
        return _fail(exc)
    except (OdiError, ValueError) as exc:
        return _fail(exc if isinstance(exc, OdiError) else ValidationError(str(exc)))
    return json.dumps({outcome_id: outcome.model_dump() for outcome_id, outcome in updated.items()})


@mcp.tool
def rank_outcomes(job_id: str) -> str:
    """Rank a Job's Outcomes by evidence strength into measured/thin/none sections.

    The same read the landscape uses, so the terminal and the SPA cannot
    disagree. Unscored outcomes stay in the ``none`` section, never sorted as a
    zero.
    """
    try:
        ranking = get_service().rank_outcomes_for_job(job_id)
    except JobNotFoundError:
        return _fail(JobNotFoundError(job_id), f"Error: Job with ID {job_id} not found.")
    return json.dumps(ranking)


@mcp.tool
def delete_outcome(outcome_id: str) -> str:
    try:
        get_service().delete_outcome(outcome_id)
    except OutcomeNotFoundError:
        return _outcome_not_found(outcome_id)
    return f"Outcome deleted successfully: {outcome_id}"


@mcp.tool
async def add_evidence(
    ctx: Context,
    source_name: str,
    source_kind: str,
    name: str,
    content: str,
    url: str | None = None,
    item_type: EvidenceItemType = "manual",
    raw: dict[str, Any] | None = None,
    job_id: str | None = None,
    step_id: str | None = None,
    outcome_id: str | None = None,
    impact: str = "medium",
    confidence: str = "claimed",
) -> str:
    await ctx.report_progress(0, 2, "Validating the evidence links")
    try:
        evidence = get_service().add_evidence(
            source_name=source_name,
            source_kind=source_kind,
            item_type=item_type,
            name=name,
            content=content,
            url=url,
            raw=raw,
            job_id=job_id,
            step_id=step_id,
            outcome_id=outcome_id,
            impact=impact,
            confidence=confidence,
        )
    except JobNotFoundError:
        return job_not_found(job_id or "")
    except StepNotFoundError:
        return _step_not_found(step_id)
    except OutcomeNotFoundError:
        return _outcome_not_found(outcome_id)
    except (OdiError, ValueError) as exc:
        return _fail(exc if isinstance(exc, OdiError) else ValidationError(str(exc)))
    await ctx.report_progress(2, 2, "Evidence stored")
    return f"Evidence created successfully: {evidence.model_dump_json()}"


@mcp.tool
def get_evidence(evidence_id: str) -> str:
    evidence = get_service().get_evidence(evidence_id)
    if evidence is None:
        return _evidence_not_found(
            evidence_id,
            "List the stored records with list_evidence() to find a valid id.",
        )
    return evidence.model_dump_json()


@mcp.tool
def list_evidence(
    job_id: str | None = None,
    step_id: str | None = None,
    outcome_id: str | None = None,
    limit: int | None = None,
    offset: int = 0,
) -> str:
    """List evidence for a job, step or outcome, one page at a time."""
    items = get_service().list_evidence(
        job_id=job_id, step_id=step_id, outcome_id=outcome_id, limit=limit, offset=offset
    )
    return json.dumps([item.model_dump() for item in items])


@mcp.tool
def delete_evidence(evidence_id: str) -> str:
    try:
        get_service().delete_evidence(evidence_id)
    except EvidenceNotFoundError as exc:
        return _evidence_not_found(evidence_id, exc.hint)
    return f"Evidence deleted successfully: {evidence_id}"


@mcp.tool
def add_interview(
    title: str,
    participant_label: str,
    job_id: str | None = None,
    participant_role: str | None = None,
    conducted_at: str | None = None,
    source_kind: str = "manual",
    notes: str | None = None,
) -> str:
    """Record a research interview: who took part, when, and the job it informs.

    ``participant_label`` is a free-text label such as ``"Ana"`` or
    ``"Participant 3"`` — never a real name, email, or company.
    """
    try:
        interview = get_service().add_interview(
            title=title,
            participant_label=participant_label,
            job_id=job_id,
            participant_role=participant_role,
            conducted_at=conducted_at,
            source_kind=source_kind,
            notes=notes,
        )
    except JobNotFoundError:
        return _fail(JobNotFoundError(job_id or ""), job_not_found(job_id or ""))
    except (OdiError, ValueError) as exc:
        return _fail(exc)
    return f"Interview created successfully: {interview.model_dump_json()}"


@mcp.tool
def get_interview(interview_id: str) -> str:
    interview = get_service().get_interview(interview_id)
    if interview is None:
        return _interview_not_found(interview_id)
    return interview.model_dump_json()


@mcp.tool
def list_interviews(
    job_id: str | None = None,
    limit: int | None = None,
    offset: int = 0,
) -> str:
    """List interviews, optionally filtered by job, one page at a time."""
    items = get_service().list_interviews(job_id=job_id, limit=limit, offset=offset)
    return json.dumps([item.model_dump() for item in items])


@mcp.tool
def delete_interview(interview_id: str) -> str:
    """Delete an interview and the quotes it recorded."""
    try:
        get_service().delete_interview(interview_id)
    except InterviewNotFoundError:
        return _interview_not_found(interview_id)
    return f"Interview deleted successfully: {interview_id}"


@mcp.tool
def add_quote(
    interview_id: str,
    text: str,
    speaker: str | None = None,
    start_ms: int | None = None,
    end_ms: int | None = None,
) -> str:
    """Append a verbatim quote to an interview; the service assigns its ordinal."""
    try:
        quote = get_service().add_quote(
            interview_id=interview_id,
            text=text,
            speaker=speaker,
            start_ms=start_ms,
            end_ms=end_ms,
        )
    except InterviewNotFoundError:
        return _interview_not_found(interview_id)
    except (OdiError, ValueError) as exc:
        return _fail(exc)
    return f"Quote created successfully: {quote.model_dump_json()}"


@mcp.tool
def list_quotes(interview_id: str) -> str:
    """List an interview's quotes in ordinal order."""
    items = get_service().list_quotes(interview_id)
    return json.dumps([item.model_dump() for item in items])


@mcp.tool
def import_transcript(
    text: str,
    title: str,
    participant_label: str,
    filename: str | None = None,
    format: str | None = None,
    job_id: str | None = None,
    participant_role: str | None = None,
    conducted_at: str | None = None,
) -> str:
    """Parse a transcript and persist it as one interview with its quotes.

    ``format`` is one of ``md``, ``txt``, ``vtt``, or ``srt``; omit it to detect
    from ``filename`` and the content. A malformed transcript is refused before
    anything is written, so a failure leaves no partial interview.
    """
    from agentic_odi_core.transcript import TranscriptFormatError

    try:
        interview, quotes = get_service().import_transcript(
            text,
            title=title,
            participant_label=participant_label,
            filename=filename,
            fmt=format,
            job_id=job_id,
            participant_role=participant_role,
            conducted_at=conducted_at,
        )
    except JobNotFoundError:
        return job_not_found(job_id or "")
    except (TranscriptFormatError, OdiError, ValueError) as exc:
        return _fail(exc)
    return json.dumps({"interview": interview.model_dump(), "quote_count": len(quotes)})


@mcp.tool
async def extract_candidates(
    quote_id: str,
    stage_hint: str | None = None,
    quote: str | None = None,
    job_id: str | None = None,
    job_name: str | None = None,
) -> str:
    """Propose outcomes from a stored quote, or from raw text with a job."""
    from agentic_odi_core import FixtureStatementExtractor
    from agentic_odi_core.extraction import FixtureExtractor
    from agentic_odi_core.spine_extraction import extract_candidates as extract_spine

    if quote is not None:
        if job_id is None or get_service().get_job(job_id) is None:
            return job_not_found(job_id or "")
        try:
            candidates = await extract_spine(
                get_repository(),
                FixtureStatementExtractor(),
                quote_id=quote_id,
                quote=quote,
                job_id=job_id,
                job_name=job_name,
                stage_hint=stage_hint,
            )
        except (OdiError, ValueError) as exc:
            return _fail(exc)
        return json.dumps([candidate.model_dump(mode="json") for candidate in candidates])
    try:
        stored = get_service().extract_candidates(quote_id, FixtureExtractor(), stage_hint)
    except QuoteNotFoundError:
        return _quote_not_found(quote_id)
    except InterviewNotFoundError as exc:
        return _interview_not_found(exc.interview_id)
    except (OdiError, ValueError) as exc:
        return _fail(exc)
    return json.dumps([candidate.model_dump() for candidate in stored])


@mcp.tool
def list_candidates(
    interview_id: str | None = None,
    status: str | None = None,
    limit: int | None = None,
    offset: int = 0,
    quote_id: str | None = None,
    job_id: str | None = None,
) -> str:
    """List outcome candidates, filtered by interview, quote, job or status."""
    try:
        resolved = CandidateStatus(status) if status is not None else None
    except ValueError:
        return _fail(ValueError(f"unknown candidate status: {status}"))
    if quote_id is not None or job_id is not None:
        spine_items = get_repository().list_extracted_candidates(
            quote_id=quote_id,
            job_id=job_id,
            interview_id=interview_id,
            status=resolved,
            limit=limit,
            offset=offset,
        )
        return json.dumps([item.model_dump(mode="json") for item in spine_items])
    items = get_service().list_candidates(
        interview_id=interview_id, status=resolved, limit=limit, offset=offset
    )
    return json.dumps([item.model_dump() for item in items])


@mcp.tool
def get_candidate(candidate_id: str) -> str:
    """Get a single proposed or extracted candidate by ID."""
    candidate = get_service().get_candidate(candidate_id)
    if candidate is None:
        extracted = get_repository().get_extracted_candidate(candidate_id)
        if extracted is None:
            return _fail(
                CandidateNotFoundError(candidate_id),
                f"Error: Candidate with ID {candidate_id} not found.",
            )
        return extracted.model_dump_json()
    return candidate.model_dump_json()


@mcp.tool
def update_candidate(
    candidate_id: str,
    status: str | None = None,
    statement: str | None = None,
    decision_reason: str | None = None,
) -> str:
    """Update a candidate's review state or statement."""
    updates: dict = {}
    if status is not None:
        try:
            updates["status"] = CandidateStatus(status)
        except ValueError:
            return _fail(ValueError(f"unknown candidate status: {status}"))
    if statement is not None:
        updates["statement"] = statement
    if decision_reason is not None:
        updates["decision_reason"] = decision_reason
    try:
        candidate = get_service().update_candidate(candidate_id, updates)
    except CandidateNotFoundError:
        return _candidate_not_found(candidate_id)
    except (OdiError, ValueError) as exc:
        return _fail(exc)
    return candidate.model_dump_json()


@mcp.tool
def delete_candidate(candidate_id: str) -> str:
    """Delete an outcome candidate."""
    try:
        get_service().delete_candidate(candidate_id)
    except CandidateNotFoundError:
        return _candidate_not_found(candidate_id)
    return f"Candidate deleted successfully: {candidate_id}"


@mcp.tool
def list_solutions(
    job_id: str | None = None,
    status: str | None = None,
    limit: int | None = None,
    offset: int = 0,
) -> str:
    """List proposed solutions, filtered by the job their outcomes serve or by status."""
    try:
        items = get_service().list_solutions(
            job_id=job_id, status=status, limit=limit, offset=offset
        )
    except (OdiError, ValueError) as exc:
        return _fail(exc)
    return json.dumps([item.model_dump(mode="json") for item in items])


@mcp.tool
def update_solution(solution_id: str, status: str | None = None) -> str:
    """Move a proposed solution through its life and return the updated record."""
    updates: dict = {}
    if status is not None:
        updates["status"] = status
    try:
        solution = get_service().update_solution(solution_id, updates)
    except CandidateNotFoundError:
        return _candidate_not_found(solution_id)
    except (OdiError, ValueError) as exc:
        return _fail(exc)
    return solution.model_dump_json()


@mcp.tool
def promote_evidence(
    evidence_id: str,
    target: str,
    job_id: str | None = None,
    statement: str | None = None,
    name: str | None = None,
    importance: float | None = None,
    satisfaction: float | None = None,
    force: bool = False,
) -> str:
    try:
        artifact = get_service().promote_evidence(
            evidence_id,
            target,
            job_id=job_id,
            statement=statement,
            name=name,
            importance=importance,
            satisfaction=satisfaction,
            force=force,
        )
    except EvidenceNotFoundError as exc:
        return _evidence_not_found(evidence_id, exc.hint)
    except JobNotFoundError:
        return _fail(JobNotFoundError(job_id or ""), job_not_found(job_id or ""))
    except StepNotFoundError:
        return _step_not_found(None)
    except OutcomeNotFoundError:
        return _outcome_not_found(None)
    except ValueOutOfRangeError as exc:
        return _fail(exc)
    except (OdiError, ValueError) as exc:
        return _fail(exc if isinstance(exc, OdiError) else ValidationError(str(exc)))
    label = "Job" if target == "job" else "Outcome"
    return f"{label} created successfully: {artifact.model_dump_json()}"


@mcp.tool
async def evaluate_outcome(ctx: Context, statement: str, job_id: str | None = None) -> str:
    await ctx.report_progress(0, 2, "Evaluating the statement")
    result = evaluate_outcome_statement(statement)
    if job_id is not None:
        if get_service().get_job(job_id) is None:
            return _fail(JobNotFoundError(job_id), job_not_found(job_id))
        result["job_id"] = job_id
        result["existing_outcomes"] = [
            {
                "id": outcome.id,
                "statement": outcome.statement,
                "opportunity_score": outcome.opportunity_score,
            }
            for outcome in get_service().get_outcomes(job_id)
        ]
    await ctx.report_progress(2, 2, "Evaluation complete")
    return json.dumps(result)


@mcp.tool
def compare_outcomes(outcome_ids: list[str]) -> str:
    """Align two or three outcomes on the same axes.

    One row per metric, one column per outcome, in the given order. A metric
    nobody measured renders the literal "not measured"; a real recorded 0 stays
    0. The tool never declares a winner.
    """
    try:
        comparison = get_service().compare_outcomes(outcome_ids)
    except OutcomeNotFoundError as exc:
        return _outcome_not_found(exc.outcome_id)
    except (OdiError, ValueError) as exc:
        return _fail(exc)
    return json.dumps(
        {
            "columns": list(comparison.columns),
            "statements": list(comparison.statements),
            "rows": [
                {"metric": row.metric, "label": row.label, "cells": list(row.cells)}
                for row in comparison.rows
            ],
        }
    )


@mcp.tool
def get_roadmap(job_id: str, horizon: int = 4, today: str | None = None) -> str:
    """Derive a job's outcome roadmap from its recorded decisions.

    One entry per chosen outcome, grouped by the quarter its decision was made.
    An outcome with no decision is excluded and counted, with its reason. A
    baseline nobody measured renders "not measured", never 0. ``today`` is
    optional so a caller can pin the window; when omitted the current UTC date
    is used.
    """
    pinned: date | None = None
    if today:
        try:
            pinned = date.fromisoformat(today)
        except ValueError:
            return _fail(
                ValueError(f"today must be an ISO-8601 date, got {today!r}"),
                f"Error: today must be an ISO-8601 date, got {today!r}",
            )
    try:
        roadmap = get_service().build_roadmap(job_id, horizon=horizon, today=pinned)
    except JobNotFoundError:
        return job_not_found(job_id)
    except (OdiError, ValueError) as exc:
        return _fail(exc)
    return json.dumps(
        {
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
    )


@mcp.tool
async def record_decision(
    ctx: Context,
    subject_id: str | None = None,
    choice: str | None = None,
    rationale: str = "",
    job_id: str | None = None,
    chosen_outcome_ids: list[str] | None = None,
    decided_by: str | None = None,
    decided_at: str | None = None,
    rejected: list[dict[str, Any]] | None = None,
    confidence: str = "medium",
    supersedes: str | None = None,
) -> str:
    # One tool name, two decision shapes: a spine subject decision
    # (subject_id/choice) or a job decision (job_id/chosen_outcome_ids).
    if subject_id is not None:
        from agentic_odi_core.spine_stages import SpineStageError, StoreDecisionRecorder

        try:
            decision = StoreDecisionRecorder(get_repository()).record(
                subject_id=subject_id, choice=choice or "", rationale=rationale
            )
        except SpineStageError:
            return _outcome_not_found(subject_id)
        return json.dumps(
            {
                "id": decision.id,
                "subject_id": decision.subject_id,
                "choice": decision.choice,
                "rationale": decision.rationale,
                "decided_at": decision.decided_at,
            }
        )
    await ctx.report_progress(0, 2, "Recording the decision")
    rejections: list[Rejection] = []
    for item in rejected or []:
        if not isinstance(item, dict) or "outcome_id" not in item:
            return "Error: each rejected option needs an outcome_id and a reason"
        rejections.append(
            Rejection(outcome_id=str(item["outcome_id"]), reason=str(item.get("reason", "")))
        )
    try:
        recorded = get_service().record_decision(
            job_id=job_id or "",
            chosen_outcome_ids=chosen_outcome_ids or [],
            rationale=rationale,
            decided_by=decided_by or "",
            decided_at=decided_at or "",
            rejected=rejections,
            confidence=confidence,
            supersedes=supersedes,
        )
    except JobNotFoundError:
        return job_not_found(job_id or "")
    except OutcomeNotFoundError as exc:
        return _outcome_not_found(exc.outcome_id)
    except DecisionNotFoundError:
        return _decision_not_found(str(supersedes))
    except (OdiError, ValueError) as exc:
        return _fail(exc)
    await ctx.report_progress(2, 2, "Decision recorded")
    return f"Decision recorded successfully: {recorded.model_dump_json()}"


@mcp.tool
def get_decision(decision_id: str) -> str:
    """Read one recorded decision by ID: what was chosen, what was rejected, and why."""
    decision = get_service().get_decision(decision_id)
    if decision is None:
        return _decision_not_found(decision_id)
    return decision.model_dump_json()


@mcp.tool
def list_decisions(job_id: str, limit: int | None = None, offset: int = 0) -> str:
    """List a job's decisions, oldest first; superseded entries stay visible."""
    if get_service().get_job(job_id) is None:
        return job_not_found(job_id)
    decisions = get_service().list_decisions(job_id, limit=limit, offset=offset)
    return json.dumps([d.model_dump(mode="json") for d in decisions])


@mcp.tool
def review_decision(decision_id: str, today: str) -> str:
    """Re-examine a past decision against today's numbers."""
    try:
        parsed_today = date.fromisoformat(today)
    except ValueError:
        return _fail(
            ValueError("today must be an ISO-8601 date"), "Error: today must be an ISO-8601 date"
        )
    try:
        review = get_service().review_decision(decision_id, today=parsed_today)
    except DecisionNotFoundError:
        return _decision_not_found(decision_id)
    payload = {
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
    return json.dumps(payload)


@mcp.tool
def render_memo(decision_id: str) -> str:
    """Assemble the decision memo from what is already recorded."""
    try:
        memo = get_service().build_memo(decision_id)
    except MemoDecisionNotFoundError:
        return _decision_not_found(decision_id)
    return render_memo_text(memo)


@mcp.tool
def render_stakeholder_message(
    decision_id: str, channel: str = "slack", link: str | None = None
) -> str:
    """Cut a decision's memo to a short, pasteable stakeholder message."""
    try:
        message = get_service().build_stakeholder_message(decision_id, channel=channel, link=link)
    except MemoDecisionNotFoundError:
        return _decision_not_found(decision_id)
    except MessageBudgetError as exc:
        return _fail(exc)
    except (OdiError, ValueError) as exc:
        return _fail(exc)
    return json.dumps(
        {
            "decision_id": decision_id,
            "channel": message.channel,
            "subject": message.subject,
            "body": message.body,
            "word_count": message.word_count,
            "dropped": list(message.dropped),
        }
    )


@mcp.tool
def record_bet(
    decision_id: str,
    outcome_id: str,
    hypothesis: str,
    target: float,
    measure_by: str,
    baseline: float | None = None,
) -> str:
    """Record a bet under a decision: hypothesis, target, and how it will be measured. The baseline is captured at creation; a bet never edits its decision."""
    try:
        bet = get_service().record_bet(
            decision_id,
            outcome_id,
            hypothesis,
            target,
            measure_by,
            baseline=baseline,
        )
    except DecisionNotFoundError:
        return _decision_not_found(decision_id)
    except OutcomeNotFoundError:
        return _outcome_not_found(outcome_id)
    except (OdiError, ValueError) as exc:
        return _fail(exc)
    return f"Bet recorded successfully: {bet.model_dump_json()}"


@mcp.tool
def get_bet(bet_id: str) -> str:
    """Read one bet by ID, including its captured baseline and current status."""
    bet = get_service().get_bet(bet_id)
    if bet is None:
        return _bet_not_found(bet_id)
    return bet.model_dump_json()


@mcp.tool
def list_bets(
    job_id: str | None = None,
    decision_id: str | None = None,
    limit: int | None = None,
    offset: int = 0,
) -> str:
    """List bets, optionally narrowed to one job or one decision."""
    bets = get_service().list_bets(job_id, decision_id, limit=limit, offset=offset)
    return json.dumps([b.model_dump(mode="json") for b in bets])


@mcp.tool
def advance_bet(bet_id: str, status: str, at: str | None = None) -> str:
    """Move a bet to a new status (for example won, lost, or measuring) at a supplied time."""
    try:
        bet = get_service().advance_bet(bet_id, status, at=at)
    except BetNotFoundError:
        return _bet_not_found(bet_id)
    except (OdiError, ValueError) as exc:
        return _fail(exc)
    return f"Bet advanced successfully: {bet.model_dump_json()}"


@mcp.tool
def add_disproof(
    bet_id: str,
    metric: str,
    operator: str,
    threshold: float,
    by_date: str,
    rationale: str,
    index: int | None = None,
) -> str:
    """Commit a typed disproof condition before a bet runs."""
    condition = {
        "metric": metric,
        "operator": operator,
        "threshold": threshold,
        "by_date": by_date,
        "rationale": rationale,
    }
    try:
        bet = get_service().add_disproof(bet_id, condition, index=index)
    except (OdiError, ValueError) as exc:
        return _fail(exc)
    return bet.model_dump_json()


@mcp.tool
def remove_disproof(bet_id: str, index: int) -> str:
    """Remove a disproof condition from a bet that is not yet measured."""
    try:
        bet = get_service().remove_disproof(bet_id, index)
    except (OdiError, ValueError) as exc:
        return _fail(exc)
    return bet.model_dump_json()


@mcp.tool
def evaluate_disproof(bet_id: str) -> str:
    """Judge each committed disproof condition: disproved, holding or no_data."""
    try:
        return json.dumps(get_service().evaluate_disproof(bet_id))
    except (OdiError, ValueError) as exc:
        return _fail(exc)


@mcp.tool
def measure_bet(bet_id: str) -> str:
    """Measure a bet against its stored baseline and target, with the disproof verdicts."""
    try:
        return json.dumps(get_service().measure_bet(bet_id))
    except (OdiError, ValueError) as exc:
        return _fail(exc)


@mcp.tool
def add_segment(
    job_id: str,
    name: str,
    criterion: str,
    outcome_ids: list[str],
    notes: str | None = None,
    origin: str = "manual",
) -> str:
    """Store a manual segment: a name, its member outcome IDs, and the criterion that groups them. Members must exist, be distinct, and belong to the segment's job."""
    try:
        segment = get_service().add_segment(
            job_id=job_id,
            name=name,
            criterion=criterion,
            outcome_ids=outcome_ids,
            notes=notes,
            origin=origin,
        )
    except JobNotFoundError:
        return job_not_found(job_id)
    except OutcomeNotFoundError as exc:
        return _outcome_not_found(exc.outcome_id)
    except (OdiError, ValueError) as exc:
        return _fail(exc)
    return f"Segment created successfully: {segment.model_dump_json()}"


@mcp.tool
def get_segment(segment_id: str) -> str:
    """Read one stored segment by ID."""
    segment = get_service().get_segment(segment_id)
    if segment is None:
        return _segment_not_found(segment_id)
    return segment.model_dump_json()


@mcp.tool
def list_segments(
    job_id: str | None = None,
    limit: int | None = None,
    offset: int = 0,
) -> str:
    """List stored segments, optionally narrowed to one job."""
    segments = get_service().list_segments(job_id, limit=limit, offset=offset)
    return json.dumps([s.model_dump(mode="json") for s in segments])


@mcp.tool
def delete_segment(segment_id: str) -> str:
    """Delete a segment without touching its outcomes."""
    from agentic_odi_core import SegmentNotFoundError

    try:
        get_service().delete_segment(segment_id)
    except SegmentNotFoundError:
        return _segment_not_found(segment_id)
    return f"Segment deleted: {segment_id}"


@mcp.tool
def suggest_segments(job_id: str) -> str:
    """Suggest candidate segments for a job from its scored outcomes; nothing is stored until a candidate is accepted."""
    try:
        result = get_service().suggest_segments(job_id)
    except JobNotFoundError:
        return job_not_found(job_id)
    return json.dumps(
        {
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
                for c in result.candidates
            ],
            "reason": result.reason,
        }
    )


@mcp.tool
def get_outcome_score(outcome_id: str) -> str:
    """Read an outcome's scores as a sample; an unscored outcome reports nothing yet."""
    from agentic_odi_core.spine_stages import SpineStageError, StoreScoreSampler

    try:
        sample = StoreScoreSampler(get_repository()).sample(outcome_id)
    except SpineStageError:
        return _outcome_not_found(outcome_id)
    return json.dumps(
        {
            "outcome_id": sample.outcome_id,
            "importance": sample.importance,
            "satisfaction": sample.satisfaction,
            "opportunity_score": sample.opportunity_score,
            "sample_size": sample.sample_size,
        }
    )


@mcp.tool
def get_brief(subject_id: str) -> str:
    """Render the brief for a subject; every figure carries the basis for its value."""
    from agentic_odi_core.spine_stages import SpineStageError, StoreBriefRenderer

    try:
        brief = StoreBriefRenderer(get_repository()).render(subject_id)
    except SpineStageError:
        return _outcome_not_found(subject_id)
    return json.dumps(
        {
            "subject_id": brief.subject_id,
            "headline": brief.headline,
            "figures": [
                {"name": figure.name, "value": figure.value, "basis": figure.basis}
                for figure in brief.figures
            ],
        }
    )


@mcp.tool
def accept_segment_candidate(
    job_id: str,
    fingerprint: str,
    name: str | None = None,
    criterion: str | None = None,
) -> str:
    """Accept a suggested segment candidate by job and fingerprint, storing it as a segment."""
    try:
        segment = get_service().accept_segment_candidate(
            job_id=job_id,
            fingerprint=fingerprint,
            name=name,
            criterion=criterion,
        )
    except JobNotFoundError:
        return job_not_found(job_id)
    except (OdiError, ValueError) as exc:
        return _fail(exc)
    return f"Segment accepted: {segment.model_dump_json()}"


@mcp.tool
def get_segment_profile(segment_id: str) -> str:
    """Read a segment's servability profile: underserved, appropriate, and overserved members kept separate, with gaps named."""
    from agentic_odi_core import SegmentNotFoundError

    try:
        profile = get_service().segment_profile(segment_id)
    except SegmentNotFoundError:
        return _segment_not_found(segment_id)
    return json.dumps(
        {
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
                {
                    "outcome_id": e.outcome_id,
                    "statement": e.statement,
                    "score": e.score,
                    "band": e.band,
                }
                for e in profile.top_underserved
            ],
            "top_overserved": [
                {
                    "outcome_id": e.outcome_id,
                    "statement": e.statement,
                    "score": e.score,
                    "band": e.band,
                }
                for e in profile.top_overserved
            ],
            "measured_ratio": profile.measured_ratio,
            "gaps": list(profile.gaps),
        }
    )


@mcp.tool
def choose_strategy(
    segment_id: str,
    kind: str,
    rationale: str,
    expected_effect: str,
    chosen_at: str | None = None,
    rejected: list[dict[str, Any]] | None = None,
) -> str:
    """Record a strategy for a segment: kind, rationale, expected effect, and the rejected paths it was chosen over. A differentiated strategy needs an underserved member."""
    from agentic_odi_core import SegmentNotFoundError

    try:
        strategy = get_service().choose_strategy(
            segment_id=segment_id,
            kind=kind,
            rationale=rationale,
            expected_effect=expected_effect,
            chosen_at=chosen_at,
            rejected=rejected,
        )
    except SegmentNotFoundError:
        return _segment_not_found(segment_id)
    except (OdiError, ValueError) as exc:
        return _fail(exc)
    return f"Strategy recorded: {strategy.model_dump_json()}"


@mcp.tool
def list_strategies(
    segment_id: str | None = None,
    limit: int | None = None,
    offset: int = 0,
) -> str:
    """List recorded strategies, optionally narrowed to one segment."""
    strategies = get_service().list_strategies(segment_id, limit=limit, offset=offset)
    return json.dumps([s.model_dump(mode="json") for s in strategies])


@mcp.tool
def track_bet(decision_id: str, statement: str, metric: str) -> str:
    """Track a bet under a decision, with the metric that would move."""
    from agentic_odi_core.spine_stages import SpineStageError, StoreBetTracker

    try:
        bet = StoreBetTracker(get_repository()).track(
            decision_id=decision_id, statement=statement, metric=metric
        )
    except SpineStageError as exc:
        return _fail(exc, f"Error: Decision with ID {decision_id} not found.")
    return json.dumps(
        {
            "id": bet.id,
            "decision_id": bet.decision_id,
            "statement": bet.statement,
            "metric": bet.metric,
            "baseline": bet.baseline,
        }
    )


@mcp.tool
def get_measurement(bet_id: str) -> str:
    """Read what a bet measured; an unmeasured bet reports nothing yet, never a zero."""
    from agentic_odi_core.spine_stages import SpineStageError, StoreMeasurementReader

    try:
        measurement = StoreMeasurementReader(get_repository()).measure(bet_id)
    except SpineStageError as exc:
        return _fail(exc, f"Error: Bet with ID {bet_id} not found.")
    return json.dumps(
        {
            "bet_id": measurement.bet_id,
            "metric": measurement.metric,
            "value": measurement.value,
            "observed_at": measurement.observed_at,
        }
    )


@mcp.tool
def schedule_work(
    name: str,
    schedule_expression: str,
    agent_id: str = "default-agent",
    trigger_type: str = "oneshot",
    payload: dict[str, Any] | None = None,
    job_id: str | None = None,
) -> str:
    try:
        work = get_service().schedule_work(
            name=name,
            schedule_expression=schedule_expression,
            agent_id=agent_id,
            trigger_type=trigger_type,
            payload=payload,
            job_id=job_id,
        )
    except JobNotFoundError:
        return _fail(JobNotFoundError(job_id or ""), job_not_found(job_id or ""))
    except ValueError as exc:
        return _fail(exc)
    return f"Scheduled work created successfully: {work.model_dump_json()}"


@mcp.tool
def get_scheduled_work(work_id: str) -> str:
    try:
        work = get_service().get_scheduled_work(work_id)
    except ScheduledWorkNotFoundError:
        return _fail(ScheduledWorkNotFoundError(work_id), scheduled_work_not_found(work_id))
    return work.model_dump_json()


@mcp.tool
def list_scheduled_work(
    job_id: str | None = None,
    status: str | None = None,
) -> str:
    items = get_service().list_scheduled_work(job_id=job_id, status=status)
    return json.dumps([item.model_dump() for item in items])


@mcp.tool
def cancel_scheduled_work(work_id: str) -> str:
    try:
        work = get_service().cancel_scheduled_work(work_id)
    except ScheduledWorkNotFoundError:
        return _fail(ScheduledWorkNotFoundError(work_id), scheduled_work_not_found(work_id))
    return f"Scheduled work cancelled successfully: {work.model_dump_json()}"


@mcp.tool
def trigger_scheduled_work(work_id: str) -> str:
    try:
        work = get_service().trigger_scheduled_work(work_id)
    except ScheduledWorkNotFoundError:
        return _fail(ScheduledWorkNotFoundError(work_id), scheduled_work_not_found(work_id))
    return f"Scheduled work dispatched: {work.model_dump_json()}"


@mcp.tool
def get_odi_schema() -> str:
    return json.dumps(odi_schema())


@mcp.tool
def accept_candidate(
    candidate_id: str,
    importance: float,
    satisfaction: float,
    statement: str | None = None,
    step_id: str | None = None,
) -> str:
    """Accept a proposed outcome, creating exactly one Outcome."""
    try:
        outcome = accept_candidate_impl(
            get_service(),
            get_repository(),
            candidate_id,
            statement=statement,
            importance=importance,
            satisfaction=satisfaction,
            step_id=step_id,
        )
    except CandidateNotFoundError as exc:
        return _fail(exc, f"Error: Candidate with ID {candidate_id} not found.")
    except CandidateAlreadyDecidedError as exc:
        return _fail(exc)
    except JobNotFoundError:
        return job_not_found("")
    except StepNotFoundError:
        return _step_not_found(step_id)
    except ValueOutOfRangeError as exc:
        return _fail(exc, "Error: importance and satisfaction must be between 1.0 and 10.0")
    except (OdiError, ValueError) as exc:
        return _fail(exc)
    return f"Outcome created successfully: {outcome.model_dump_json()}"


@mcp.tool
def reject_candidate(candidate_id: str, reason: str) -> str:
    """Reject a proposed outcome; the reason is required and kept."""
    try:
        candidate = reject_candidate_impl(get_repository(), candidate_id, reason=reason)
    except CandidateNotFoundError as exc:
        return _fail(exc, f"Error: Candidate with ID {candidate_id} not found.")
    except CandidateAlreadyDecidedError as exc:
        return _fail(exc)
    except (OdiError, ValueError) as exc:
        return _fail(exc)
    return f"Candidate rejected: {candidate.model_dump_json()}"


@mcp.tool
def merge_candidate(candidate_id: str, merged_into: str) -> str:
    """Fold a proposed outcome into an existing Outcome; creates none."""
    try:
        candidate = merge_candidate_impl(get_repository(), candidate_id, merged_into=merged_into)
    except CandidateNotFoundError as exc:
        return _fail(exc, f"Error: Candidate with ID {candidate_id} not found.")
    except CandidateAlreadyDecidedError as exc:
        return _fail(exc)
    except OutcomeNotFoundError:
        return _outcome_not_found(merged_into)
    except (OdiError, ValueError) as exc:
        return _fail(exc)
    return f"Candidate merged: {candidate.model_dump_json()}"


@mcp.tool
def suggest_duplicate_candidates(
    interview_id: str | None = None,
    threshold: float | None = None,
) -> str:
    """Suggest groups of proposed candidates that look like the same need.

    Read-only: nothing is written. Each group is a list of candidate ids whose
    statements score at or above ``threshold`` (default 0.82). A match is only
    a suggestion -- a person chooses which candidate becomes the outcome target.
    """
    if threshold is not None and not 0.0 <= threshold <= 1.0:
        return _fail(ValueError("threshold must be between 0 and 1"))
    from agentic_odi_core.similarity import DUPLICATE_THRESHOLD

    groups = get_service().suggest_duplicate_groups(
        interview_id,
        DUPLICATE_THRESHOLD if threshold is None else threshold,
    )
    return json.dumps({"groups": groups})


@mcp.tool
def merge_candidates(target_id: str, merged_ids: list[str]) -> str:
    """Merge proposed candidates' evidence into one accepted outcome.

    ``target_id`` is an **outcome** id. Each id in ``merged_ids`` is a proposed
    candidate whose verbatim quote is added as evidence on that outcome and then
    marked ``merged`` with ``merged_into=target_id``. No second outcome is
    created and the source candidates and quotes are retained. Repeating the
    same merge changes nothing.
    """
    try:
        outcome, evidence, merged = get_service().merge_candidates(target_id, merged_ids)
    except CandidateNotFoundError as exc:
        return _candidate_not_found(exc.resource_id)
    except OutcomeNotFoundError:
        return _outcome_not_found(target_id)
    except QuoteNotFoundError as exc:
        return _quote_not_found(exc.resource_id)
    except InterviewNotFoundError as exc:
        return _interview_not_found(exc.interview_id)
    except (OdiError, ValueError) as exc:
        return _fail(exc)
    return json.dumps(
        {
            "outcome": outcome.model_dump(mode="json"),
            "evidence": [item.model_dump(mode="json") for item in evidence],
            "merged": [item.model_dump(mode="json") for item in merged],
        }
    )


@mcp.tool
def list_signals(
    unread_only: bool = False,
    limit: int = 50,
    subject_kind: str | None = None,
    subject_ids: list[str] | None = None,
) -> str:
    """List recorded signals, newest first; ``unread_only`` trims to the badge.

    ``subject_kind`` narrows the feed to one kind of subject and
    ``subject_ids`` to those records, so a caller holding a subject reads that
    subject's whole history instead of the newest page of the whole feed.
    """
    signals = get_service().list_signals(
        unread_only=unread_only,
        limit=limit,
        subject_kind=subject_kind,
        subject_ids=subject_ids,
    )
    return json.dumps([signal.model_dump(mode="json") for signal in signals])


@mcp.tool
def mark_signal_read(signal_id: str) -> str:
    try:
        signal = get_service().mark_signal_read(signal_id)
    except SignalNotFoundError:
        return _fail(
            SignalNotFoundError(signal_id), f"Error: Signal with ID {signal_id} not found."
        )
    return f"Signal marked as read: {signal.model_dump_json()}"


@mcp.tool
def dismiss_signal(signal_id: str) -> str:
    try:
        signal = get_service().dismiss_signal(signal_id)
    except SignalNotFoundError:
        return _fail(
            SignalNotFoundError(signal_id), f"Error: Signal with ID {signal_id} not found."
        )
    return f"Signal dismissed: {signal.model_dump_json()}"


@mcp.tool
def segment_market(job_id: str | None = None, people: str | None = None) -> str:
    """Cluster scored outcomes into outcome-based segments (Stage 5).

    Segmentation is by job and job-map step, never by who the customer is:
    ``people`` is a label in the customer's own words when they have supplied
    one, and a group derived from the outcomes alone is marked inferred.
    Re-running updates the same segment rather than adding a second copy.
    """
    try:
        segments = get_service().segment_market(job_id=job_id, people=people)
    except JobNotFoundError:
        return _fail(JobNotFoundError(job_id or ""), job_not_found(job_id or ""))
    return json.dumps([segment.model_dump(mode="json") for segment in segments])


@mcp.tool
def get_segments(job_id: str | None = None) -> str:
    """List stored segments, optionally scoped to one job.

    Empty until ``segment_market`` has run: a segment is derived from evidence,
    never typed in.
    """
    segments = get_service().list_segments(job_id=job_id)
    return json.dumps([segment.model_dump(mode="json") for segment in segments])


@mcp.tool
def open_study(job_id: str, name: str, wave: int, method_notes: str | None = None) -> str:
    """Open a named study — one pass over a Job at a given wave number.

    A study opens ``planned``. The same ``(job_id, name)`` may not repeat a wave,
    so an accidental re-run is refused while a deliberate later wave is allowed.
    """
    try:
        study = get_service().open_study(
            job_id=job_id, name=name, wave=wave, method_notes=method_notes
        )
    except JobNotFoundError:
        return _fail(JobNotFoundError(job_id), job_not_found(job_id))
    except OdiError as exc:
        return _fail(exc)
    return json.dumps(study.model_dump(mode="json"))


@mcp.tool
def list_studies(job_id: str | None = None) -> str:
    """List stored studies, optionally scoped to one job.

    Empty until ``open_study`` has run: a study is opened, never typed in.
    """
    studies = get_service().list_studies(job_id=job_id)
    return json.dumps([study.model_dump(mode="json") for study in studies])


@mcp.tool
def list_study_usage(study_id: str) -> str:
    """List the recorded model runs for one study wave, with their totals.

    A run the provider did not report usage for is not recorded, so an empty
    list means nothing was measured — never zero tokens. An unknown wave is
    an error rather than an empty report.
    """
    service = get_service()
    try:
        service.get_study(study_id)
    except StudyNotFoundError as exc:
        return _fail(exc)
    records = service.list_study_usage(study_id)
    return json.dumps(
        {
            "records": [usage.model_dump(mode="json") for usage in records],
            "totals": service.study_usage_totals(study_id),
        }
    )


@mcp.tool
def get_strategy(strategy_id: str | None = None) -> str:
    """One recorded strategy by id, or the latest recorded one, or ``null``."""
    strategy = get_service().get_strategy(strategy_id)
    if strategy is None:
        return "null"
    return json.dumps(strategy.model_dump(mode="json"))


@mcp.tool
def propose_strategy(job_id: str | None = None) -> str:
    """Recommend the one innovation path the evidence supports (Stage 6).

    Returns the chosen path with every path it beat and why. When no path has
    evidence behind it this refuses rather than inventing a bet.
    """
    try:
        strategy = get_service().propose_strategy(job_id=job_id)
    except JobNotFoundError:
        return _fail(JobNotFoundError(job_id or ""), job_not_found(job_id or ""))
    except OdiError as exc:
        return _fail(exc, f"Error: {invalid_strategy_request(str(exc))}")
    return json.dumps(strategy.model_dump(mode="json"))


@mcp.tool
def propose_outcome(evidence_id: str) -> str:
    """Propose a desired outcome mined from an evidence record (Stage 2).

    The default heuristic strategy (deterministic, offline, no LLM) reads the
    evidence, routes it to a job and step, extracts a candidate ODI-format
    statement, and suggests importance/satisfaction. Nothing is written to the
    ODI store until the proposal is approved via approve_proposal.
    """
    try:
        proposal = get_service().propose_outcome_from_evidence(evidence_id)
    except EvidenceNotFoundError:
        return _fail(
            EvidenceNotFoundError(evidence_id), f"Error: evidence {evidence_id} not found."
        )
    except (ValidationError, CoreValidationError) as exc:
        return _fail(exc)
    return json.dumps(proposal.model_dump(mode="json"))


@mcp.tool
def list_proposals(status: str | None = None) -> str:
    """List outcome proposals, optionally filtered by status.

    Status values: proposed, approved, rejected, edited. Omit status to list
    all proposals.
    """
    try:
        proposal_status = ProposalStatus(status) if status is not None else None
    except ValueError as exc:
        return _fail(
            exc, f"Error: invalid status '{status}'. Use proposed, approved, rejected, or edited."
        )
    proposals = get_service().list_proposals(status=proposal_status)
    return json.dumps([p.model_dump(mode="json") for p in proposals])


@mcp.tool
def approve_proposal(
    proposal_id: str,
    statement: str | None = None,
    importance: float | None = None,
    satisfaction: float | None = None,
) -> str:
    """Approve a proposal and write it as an Outcome through add_outcome.

    If statement is provided, the edited statement is validated before writing.
    Importance/satisfaction default to the proposal's suggested values.
    """
    try:
        outcome = get_service().approve_proposal(
            proposal_id, statement=statement, importance=importance, satisfaction=satisfaction
        )
    except (ValidationError, CoreValidationError) as exc:
        return _fail(exc)
    except InvalidOutcomeStatementError as exc:
        return _fail(exc)
    return json.dumps(outcome.model_dump(mode="json"))


@mcp.tool
def reject_proposal(proposal_id: str) -> str:
    """Reject a proposal. Nothing is written to the ODI store."""
    try:
        proposal = get_service().reject_proposal(proposal_id)
    except (ValidationError, CoreValidationError) as exc:
        return _fail(exc)
    return json.dumps(proposal.model_dump(mode="json"))


@mcp.tool
def link_outcome(outcome_id: str, field: str, text: str) -> str:
    """Link an Outcome to the V2MOM method or measure it advances.

    ``field`` is ``method`` or ``measure`` and ``text`` must match an entry the
    vision currently holds. Unknown text is refused with the entries that do
    exist, never guessed or fuzzy-matched.
    """
    try:
        outcome = get_service().link_outcome(outcome_id, field, text)
    except OutcomeNotFoundError as exc:
        return _fail(exc, f"Error: Outcome {outcome_id} not found.")
    except CoreValidationError as exc:
        return _fail(exc)
    return json.dumps(outcome.model_dump(mode="json"))


@mcp.tool
def unlink_outcome(outcome_id: str, field: str, key: str) -> str:
    """Remove one V2MOM link from an Outcome.

    ``key`` is the frozen content key the link was stored with; removing a link
    that is not there changes nothing.
    """
    try:
        outcome = get_service().unlink_outcome(outcome_id, field, key)
    except OutcomeNotFoundError as exc:
        return _fail(exc, f"Error: Outcome {outcome_id} not found.")
    return json.dumps(outcome.model_dump(mode="json"))


#: Upper bound on how long ``links_add`` waits for an external preview.
LINK_PREVIEW_TIMEOUT_SECONDS = 2.0


async def _resolve_link_preview(external_system: str, external_id: str) -> dict[str, Any] | None:
    if not external_system or not external_id:
        return None
    from agentic_odi_connectors.factory import build_connector
    from agentic_odi_connectors.paths import config_path
    from agentic_odi_connectors.registry import (
        ConnectorNotFoundError,
        ConnectorRegistry,
    )

    try:
        config = ConnectorRegistry(config_path()).get(external_system)
    except ConnectorNotFoundError:
        return None
    if config.enabled is False:
        return None
    try:
        connector = build_connector(config)
    except Exception:  # noqa: BLE001 - a bad config must not fail the write
        log.warning("mcp.link_preview name=%s outcome=build_error", external_system)
        return None
    try:
        data = await asyncio.wait_for(
            connector.preview(external_id), timeout=LINK_PREVIEW_TIMEOUT_SECONDS
        )
    except Exception:  # noqa: BLE001 - timeouts and connector errors are non-fatal
        log.warning("mcp.link_preview name=%s outcome=fetch_error", external_system)
        return None
    if data is None:
        return None
    return data.model_dump(mode="json")


@mcp.tool
async def links_add(
    source_type: str,
    source_id: str,
    target_type: str,
    target_id: str,
    relationship_type: str,
    external_system: str | None = None,
    external_id: str | None = None,
    preview: dict | None = None,
) -> str:
    """Create a typed link between two entities.

    When ``external_system`` and ``external_id`` are set and no ``preview`` is
    supplied, the named connector is asked for a best-effort preview that is
    cached on the link. A slow, missing, or failing connector leaves
    ``preview`` null and never fails the write; a caller-supplied ``preview``
    is kept as-is and triggers no fetch.
    """
    if preview is None and external_system and external_id:
        preview = await _resolve_link_preview(external_system, external_id)
    try:
        link = Link(
            source_type=source_type,
            source_id=source_id,
            target_type=target_type,
            target_id=target_id,
            relationship_type=relationship_type,
            external_system=external_system,
            external_id=external_id,
            preview=preview,
        )
    except (ValidationError, CoreValidationError) as exc:
        return _fail(exc)
    repository = get_repository()
    try:
        validate_link_endpoints(repository, link)
        created = repository.add_link(link)
    except NotFoundError as exc:
        return _fail(exc)
    except ConflictError as exc:
        return _fail(exc, f"Error: {exc}")
    return created.model_dump_json()


@mcp.tool
def links_list(
    source_type: str | None = None,
    source_id: str | None = None,
    target_type: str | None = None,
    target_id: str | None = None,
    relationship_type: str | None = None,
    limit: int | None = None,
    offset: int | None = None,
) -> str:
    """List links, optionally filtered by source, target, or relationship type."""
    links = get_repository().list_links(
        source_type=source_type,
        source_id=source_id,
        target_type=target_type,
        target_id=target_id,
        relationship_type=relationship_type,
        limit=limit,
        offset=offset if offset is not None else 0,
    )
    return json.dumps([link.model_dump(mode="json") for link in links])


@mcp.tool
def links_remove(link_id: str) -> str:
    """Remove a link by ID."""
    removed = get_repository().remove_link(link_id)
    return json.dumps(removed)


#: The directions ``links_traverse`` accepts, in the order it reports them.
TRAVERSE_DIRECTIONS: tuple[str, ...] = ("outgoing", "incoming", "both")


@mcp.tool
def links_traverse(
    source_type: str,
    source_id: str,
    relationship_type: str | None = None,
    direction: str = "both",
    limit: int | None = 50,
) -> str:
    """List the links touching one entity, naming the other endpoint on each row.

    One hop only. ``outgoing`` means the entity is the link's source, so the
    row names the target; ``incoming`` means it is the target, so the row names
    the source; ``both`` is the union and every row says which it is. Ordering
    is newest ``created_at`` first, then ``id``, so two identical calls agree.
    ``limit`` bounds the whole answer, never each direction.
    """
    if direction not in TRAVERSE_DIRECTIONS:
        return _fail(
            CoreValidationError(
                f"direction must be one of {', '.join(TRAVERSE_DIRECTIONS)}: got {direction!r}"
            )
        )

    repository = get_repository()
    hits: list[tuple[str, Link]] = []
    # Fetch each direction unbounded, then sort newest-first and apply the
    # limit to the whole answer below. Limiting at fetch time would return
    # the newest of the *oldest* `limit` links (list_links pages in
    # insertion order), permanently hiding everything newer.
    if direction in ("outgoing", "both"):
        for link in repository.list_links(
            source_type=source_type,
            source_id=source_id,
            relationship_type=relationship_type,
        ):
            hits.append(("outgoing", link))
    if direction in ("incoming", "both"):
        for link in repository.list_links(
            target_type=source_type,
            target_id=source_id,
            relationship_type=relationship_type,
        ):
            hits.append(("incoming", link))

    hits.sort(key=lambda hit: hit[1].id)
    hits.sort(key=lambda hit: hit[1].created_at, reverse=True)

    rows: list[dict[str, Any]] = []
    for walked, link in hits:
        if walked == "outgoing":
            entity_type, entity_id = link.target_type, link.target_id
        else:
            entity_type, entity_id = link.source_type, link.source_id
        row: dict[str, Any] = {
            "entity_type": entity_type.value,
            "entity_id": entity_id,
            "relationship_type": link.relationship_type.value,
            "direction": walked,
        }
        if link.preview is not None:
            row["preview"] = link.preview
        rows.append(row)
        if limit is not None and len(rows) >= limit:
            break
    return json.dumps(rows)


#: Text fields read to score a suggested link, per entity type. An entity type
#: with no useful text is left out of the mapping and out of candidacy: the
#: source must carry text to compare against, and the target must carry text to
#: score. Every closed entity type carries at least one text field here.
ENTITY_TEXT_FIELDS: dict[EntityType, tuple[str, ...]] = {
    EntityType.JOB: ("name", "description"),
    EntityType.STEP: ("name",),
    EntityType.OUTCOME: ("statement",),
    EntityType.EVIDENCE: ("name", "content"),
    EntityType.SEGMENT: ("name", "rationale"),
    EntityType.STRATEGY: ("thesis",),
}

#: A suggestion below this confidence is never returned.
_SUGGEST_MIN_CONFIDENCE = 0.35

#: Hard cap on how many suggestions a caller may request.
_SUGGEST_MAX = 20


def _entity_text(entity_type: EntityType, entity: Any) -> str:
    """Join the text fields an entity exposes, for scoring suggestions."""
    fields = ENTITY_TEXT_FIELDS.get(entity_type, ())
    parts = [str(getattr(entity, field, "") or "") for field in fields]
    return " ".join(parts)


@mcp.tool
def links_suggest(
    source_type: str,
    source_id: str,
    relationship_type: str | None = None,
    max_suggestions: int = 5,
) -> str:
    """Propose the most likely typed links for one entity.

    Candidates are the entities the source's link rules allow, scored by Jaccard
    overlap of their normalised text and ordered by descending confidence then
    target id, so the same store always returns the same list. Read-only: no
    link is written and nothing is persisted.
    """
    try:
        source_entity_type = EntityType(source_type)
    except ValueError:
        return _fail(
            ValueError(f"unknown source_type {source_type!r}"),
            f"Error: unknown source_type {source_type!r}.",
        )

    try:
        max_suggestions = min(max(int(max_suggestions), 1), _SUGGEST_MAX)
    except (TypeError, ValueError):
        max_suggestions = _SUGGEST_MAX

    resolved_relationship: RelationshipType | None = None
    if relationship_type is not None:
        try:
            resolved_relationship = RelationshipType(relationship_type)
        except ValueError:
            return _fail(
                ValueError(f"unknown relationship_type {relationship_type!r}"),
                f"Error: unknown relationship_type {relationship_type!r}.",
            )

    repository = get_repository()
    getters = {
        EntityType.JOB: repository.get_job,
        EntityType.STEP: repository.get_step,
        EntityType.OUTCOME: repository.get_outcome,
        EntityType.EVIDENCE: repository.get_evidence,
        EntityType.SEGMENT: repository.get_segment,
        EntityType.STRATEGY: repository.get_strategy,
    }
    source = getters[source_entity_type](source_id)
    if source is None:
        return _fail(
            ValueError(f"{source_type} {source_id} not found"),
            f"Error: {source_type} {source_id} not found.",
        )

    source_text = _entity_text(source_entity_type, source)

    rules: list[tuple[RelationshipType, frozenset[EntityType]]] = []
    if resolved_relationship is not None:
        allowed_sources, allowed_targets = LINK_PAIR_RULES[resolved_relationship]
        if source_entity_type not in allowed_sources:
            return json.dumps([])
        rules.append((resolved_relationship, allowed_targets))
    else:
        rules = [
            (kind, targets)
            for kind, (allowed_sources, targets) in LINK_PAIR_RULES.items()
            if source_entity_type in allowed_sources
        ]

    listers: dict[EntityType, Any] = {
        EntityType.JOB: repository.list_jobs,
        EntityType.STEP: repository.list_steps,
        EntityType.OUTCOME: lambda: list(repository.outcomes.values()),
        EntityType.EVIDENCE: repository.list_evidence,
        EntityType.SEGMENT: repository.list_segments,
        EntityType.STRATEGY: repository.list_strategies,
    }

    linked: set[tuple[EntityType, str]] = set()
    for link in repository.list_links(source_type=source_type, source_id=source_id):
        linked.add((link.target_type, link.target_id))
    for link in repository.list_links(target_type=source_type, target_id=source_id):
        linked.add((link.source_type, link.source_id))

    seen: set[tuple[EntityType, str]] = set()
    suggestions: list[dict[str, Any]] = []
    for kind, allowed_targets in rules:
        for target_type in allowed_targets:
            for entity in listers[target_type]():
                key = (target_type, entity.id)
                if key == (source_entity_type, source_id) or key in seen or key in linked:
                    #: An entity is never suggested as a link to itself, and a
                    #: pair already linked in either direction is not suggested.
                    continue
                seen.add(key)
                score, shared = token_overlap(source_text, _entity_text(target_type, entity))
                if score < _SUGGEST_MIN_CONFIDENCE:
                    continue
                suggestions.append(
                    {
                        "target_type": target_type.value,
                        "target_id": entity.id,
                        "relationship_type": kind.value,
                        "confidence": round(score, 2),
                        "reason": "shared terms: " + ", ".join(shared[:3]),
                    }
                )

    suggestions.sort(key=lambda item: (-item["confidence"], item["target_id"]))
    return json.dumps(suggestions[:max_suggestions])


@mcp.tool
def get_outcome_alignments(outcome_id: str | None = None) -> str:
    """List the V2MOM links recorded on Outcomes, optionally for one outcome."""
    return json.dumps(get_service().list_alignments(outcome_id))


@mcp.tool
def get_traceability_report() -> str:
    """Report orphans, unfunded objectives, and links the vision dropped.

    Orphans are outcomes that advance nothing; unfunded objectives are V2MOM
    methods and measures no outcome advances; drift is a link whose objective
    text is no longer in the vision. Read-only, and with no objectives defined
    it says so rather than returning three empty sections.
    """
    return json.dumps(get_service().traceability_report().as_dict())


@mcp.tool
def add_theme(
    name: str,
    job_id: str | None = None,
    parent_id: str | None = None,
    description: str | None = None,
    ordinal: int = 0,
) -> str:
    """Name a group of related desired outcomes (M2-01).

    A theme is a folder over the outcome library: two levels at most, and scoped
    to one job — omit job_id for a workspace theme that outcomes of any job may
    join.
    """
    try:
        theme = get_service().add_theme(
            name=name,
            job_id=job_id,
            parent_id=parent_id,
            description=description,
            ordinal=ordinal,
        )
    except JobNotFoundError as exc:
        return _fail(exc, job_not_found(job_id or ""))
    except OdiError as exc:
        return _fail(exc)
    return json.dumps(theme.model_dump(mode="json"))


@mcp.tool
def rename_theme(
    theme_id: str,
    name: str | None = None,
    description: str | None = None,
    ordinal: int | None = None,
    parent_id: str | None = None,
) -> str:
    """Rename a theme, edit its description or ordinal, or move it under another parent.

    Omitted arguments stay unchanged; a theme that still has children cannot be
    moved under a new parent, because that would bury them a third level down.
    """
    try:
        theme = get_service().rename_theme(
            theme_id, name=name, description=description, ordinal=ordinal, parent_id=parent_id
        )
    except OdiError as exc:
        return _fail(exc)
    return json.dumps(theme.model_dump(mode="json"))


@mcp.tool
def delete_theme(theme_id: str) -> str:
    """Delete a theme; its children move up and outcomes keep their other memberships."""
    try:
        return json.dumps(get_service().delete_theme(theme_id))
    except OdiError as exc:
        return _fail(exc)


@mcp.tool
def list_themes(job_id: str | None = None) -> str:
    """List themes for a job, plus workspace themes that span jobs."""
    themes = get_service().list_themes(job_id=job_id)
    return json.dumps([theme.model_dump(mode="json") for theme in themes])


@mcp.tool
def get_theme_rollup(theme_id: str) -> str:
    """Count what a theme and the themes filed under it hold (M2-01.2).

    A theme stands for its whole branch: ``outcomes`` is one set of outcome ids
    across the theme and its children, never the sum of their separate counts,
    because an outcome filed in both would be counted twice. ``measured`` is the
    subset with both scores recorded. When nothing in the branch is scored the
    top fields come back null rather than a zero — an unscored theme has no
    opportunity to name, and inventing one is the failure this rule exists to
    prevent.
    """
    try:
        rollup = get_service().theme_rollup(theme_id)
    except OdiError as exc:
        return _fail(exc)
    return json.dumps(rollup.as_dict())


@mcp.tool
def list_theme_rollups(job_id: str | None = None) -> str:
    """Roll up every theme in scope, a parent before the themes under it (M2-01.2).

    One read for a whole tree: a screen that needs every theme's counts takes
    this rather than looping ``get_theme_rollup``, and the counts are computed
    here, not in whatever is drawing the picture.
    """
    try:
        rollups = get_service().list_theme_rollups(job_id=job_id)
    except OdiError as exc:
        return _fail(exc)
    return json.dumps([rollup.as_dict() for rollup in rollups])


@mcp.tool
def assign_theme(outcome_ids: list[str], theme_id: str) -> str:
    """File outcomes under a theme; the whole call is refused if any outcome is unknown.

    Every outcome must belong to the theme's job, unless the theme is a
    workspace theme with no job of its own.
    """
    try:
        outcomes = get_service().assign_theme(outcome_ids, theme_id)
    except OdiError as exc:
        return _fail(exc)
    return json.dumps([outcome.model_dump(mode="json") for outcome in outcomes])


@mcp.tool
def unassign_theme(outcome_ids: list[str], theme_id: str) -> str:
    """Remove a theme from outcomes; their other memberships stay."""
    try:
        outcomes = get_service().unassign_theme(outcome_ids, theme_id)
    except OdiError as exc:
        return _fail(exc)
    return json.dumps([outcome.model_dump(mode="json") for outcome in outcomes])


@mcp.tool
def search_outcomes(
    text: str | None = None,
    stage: str | None = None,
    theme_ids: list[str] | None = None,
    confidence: str | None = None,
    tags: list[str] | None = None,
    min_score: float | None = None,
    max_score: float | None = None,
    job_id: str | None = None,
    sort: str = "opportunity_score",
    include_children: bool = False,
    limit: int | None = None,
    offset: int = 0,
) -> str:
    """Narrow the outcome library; the reply also carries the facet counts.

    ``include_children`` makes each selected theme stand for its whole branch,
    so a parent's results match the count beside it. The ``theme`` facet keeps
    counting each theme's own memberships either way — a facet row is that
    theme's own tally, which is why it does not widen with the list.
    """
    try:
        result = get_service().search_outcomes(
            text=text,
            stage=stage,
            theme_ids=theme_ids,
            confidence=confidence,
            tags=tags,
            min_score=min_score,
            max_score=max_score,
            job_id=job_id,
            sort=sort,
            limit=limit,
            offset=offset,
            include_children=include_children,
        )
    except OdiError as exc:
        return _fail(exc)
    return json.dumps(result)


DEFAULT_PORT = 8000


def resolve_port(cli_port: int | None = None) -> int:
    """Return the HTTP port for the server: flag, then env var, then default."""
    if cli_port is not None:
        return cli_port
    raw = os.environ.get("AGENTIC_ODI_MCP_PORT")
    if raw is None or not raw.strip():
        return DEFAULT_PORT
    try:
        return int(raw)
    except ValueError as exc:
        raise ValueError(f"AGENTIC_ODI_MCP_PORT must be an integer, got {raw!r}") from exc


def validate_tool_specs(
    specs: Mapping[str, Any] | None = None,
    tools: Sequence[Any] | None = None,
) -> list[str]:
    """Return every mismatch between the contract and the live tool registry.

    ``tools`` is FastMCP's registry; omitting it checks the contract alone.
    """
    specs = TOOL_SPECS if specs is None else specs
    errors: list[str] = []
    enum_names = {member.value for member in ToolName}
    for name in sorted(enum_names - set(specs)):
        errors.append(f"{name}: ToolName member has no TOOL_SPECS entry")
    for name in sorted(set(specs) - enum_names):
        errors.append(f"{name}: TOOL_SPECS entry is not a ToolName member")
    declared = [spec.name for spec in specs.values()]
    for name in sorted({item for item in declared if declared.count(item) > 1}):
        errors.append(f"{name}: duplicate TOOL_SPECS name")
    if tools is None:
        return errors
    by_name: dict[str, Any] = {}
    for tool in tools:
        if tool.name in by_name:
            errors.append(f"{tool.name}: duplicate tool registration")
        by_name[tool.name] = tool
    for name in sorted(set(specs) - set(by_name)):
        errors.append(f"{name}: contract tool has no registered handler")
    for name in sorted(set(by_name) - set(specs)):
        errors.append(f"{name}: registered tool is not in TOOL_SPECS")
    for name in sorted(set(specs) & set(by_name)):
        spec = specs[name]
        tool = by_name[name]
        schema = getattr(tool, "parameters", None) or {}
        arguments = set(schema.get("properties", {}))
        if arguments != set(spec.arguments):
            errors.append(
                f"{name}: contract arguments {sorted(spec.arguments)} do not match "
                f"handler arguments {sorted(arguments)}"
            )
        required = set(schema.get("required", []))
        if required != set(spec.required):
            errors.append(
                f"{name}: contract required {sorted(spec.required)} do not match "
                f"handler required {sorted(required)}"
            )
        handler = getattr(tool, "fn", None)
        if handler is not None and not callable(handler):
            errors.append(f"{name}: registered handler is not callable")
    return errors


def validate_at_startup() -> None:
    """Refuse to serve when the registry disagrees with the contract."""
    errors = validate_tool_specs(tools=asyncio.run(mcp.list_tools()))
    if not errors:
        return
    for error in errors:
        print(f"Error: {error}", file=sys.stderr)
    sys.exit(1)


def _http_app() -> _AuthMiddleware:
    """The HTTP app, gated on the per-install token from the first boot.

    The token is issued-or-loaded here, by whichever local process starts
    first (the trust-boundaries contract), so the endpoint answers 401 to
    unauthenticated callers even when this server is the first process a
    fresh install starts — the documented launcher starts MCP before the
    sidecar mints its own copy of the same file.
    """
    return _AuthMiddleware(mcp.http_app(), _studio_token())


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Run the Agentic ODI MCP server over HTTP.")
    parser.add_argument(
        "--port",
        type=int,
        default=None,
        help=f"Port to listen on (default: $AGENTIC_ODI_MCP_PORT or {DEFAULT_PORT}).",
    )
    args = parser.parse_args(argv)
    configure()
    configure_logging()
    validate_at_startup()
    setup_graceful_shutdown()
    uvicorn.run(_http_app(), host="127.0.0.1", port=resolve_port(args.port))


def setup_graceful_shutdown() -> None:
    """Flush the event store when the process is asked to stop.

    The handler chains to whatever was installed before it, so the server's own
    graceful-shutdown behaviour (drain in-flight requests, then exit) is
    preserved. The store is flushed on the way out either way.
    """

    def _chain(previous: Any) -> Any:
        def _handle(signum: int, frame: Any) -> None:
            shutdown_store()
            if callable(previous):
                previous(signum, frame)

        return _handle

    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, _chain(signal.getsignal(sig)))


if __name__ == "__main__":
    main()
