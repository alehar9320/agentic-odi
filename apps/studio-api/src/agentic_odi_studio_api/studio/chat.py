"""Conversational helper with offline fallbacks and a streaming tool loop.

The loop fans the MCP tools and four local tools — ``render_ui``,
``remember``, ``add_connector``, and ``prepare_score`` — into the completion.
Local tools are intercepted rather than forwarded: ``render_ui`` validates its
spec against the catalog the client sent and streams a ``ui`` event,
``remember`` stores a proposed observation and streams a ``memory`` event,
``add_connector`` writes the shared connector registry and streams a
``connector`` event, and ``prepare_score`` opens the plan that must resolve
before a score is written and streams a ``score_plan`` event.

The conversation is persisted when a memory store is supplied, in the same
event-sourced store the canvas uses, so a PM can leave and come back to the
same thread — with every surface that was rendered — on any install.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from collections.abc import AsyncIterator
from contextlib import AsyncExitStack
from typing import Any
from urllib.parse import urlparse

import openai
from agentic_odi_core import (
    MAX_TOOL_ROUNDS,
    Brief,
    ModelRouter,
    ModelTier,
    OdiError,
    ODIService,
    Outcome,
    RoutingMode,
    StudyNotFoundError,
    tool_rounds_exhausted_note,
)
from agentic_odi_core.contract import TOOL_SPECS, ToolEffect, ToolSpec
from agentic_odi_core.funnel import FIRST_MESSAGE, count_milestone
from agentic_odi_core.remote import (
    StudioError,
    StudioErrorCode,
    parse_tool_result,
    tool_result_text,
)
from agentic_odi_core.steve_jobs import generate_steve_jobs_response
from openai import AsyncOpenAI

from agentic_odi_studio_api.studio.approvals import (
    ApprovalRegistry,
    wait_for_decision,
)
from agentic_odi_studio_api.studio.claims import (
    Claim,
    EvidenceIndex,
    EvidenceSnapshot,
    split_claims,
)
from agentic_odi_studio_api.studio.connectors import ConnectorService
from agentic_odi_studio_api.studio.mcp_data import _client as _mcp_client
from agentic_odi_studio_api.studio.memory import MAX_TEXT as MAX_OBSERVATION_TEXT
from agentic_odi_studio_api.studio.memory import (
    OBSERVATION_KINDS,
    ScorePlan,
    StudioMemory,
    Turn,
)
from agentic_odi_studio_api.studio.observability import log_turn
from agentic_odi_studio_api.studio.probes import check_llm_health, is_endpoint_reachable
from agentic_odi_studio_api.studio.schemas import (
    MAX_ATTACHMENTS,
    AttachmentRef,
    ChatMessage,
    ChatRequest,
    FocusRef,
    StudioBrief,
)
from agentic_odi_studio_api.studio.ui_spec import RENDER_UI_TOOL, UiCatalog

log = logging.getLogger(__name__)

#: Bounds on MCP calls inside a turn (#1421): a hung server must surface a
#: clean error frame instead of pinning the SSE stream forever.
MCP_LIST_TOOLS_TIMEOUT_S = 10.0
MCP_TOOL_CALL_TIMEOUT_S = 30.0

#: Local tools deliberately handled without a write approval: rendering a UI,
#: suggesting a memory observation, and opening a score plan retain their
#: existing conversation flow.
_LOCAL_UNGATED_TOOLS = frozenset({"remember", RENDER_UI_TOOL, "prepare_score"})

#: Attachments are context, not a corpus: five files (MAX_ATTACHMENTS,
#: single-sourced in schemas where the parse bound lives), bounded slices.
MAX_ATTACHMENT_TEXT = 20_000

#: A single tool result is summarized for the source chip, never quoted whole.
MAX_SOURCE_PREVIEW = 160

#: Backends that reject ``stream_options={"include_usage": True}`` are remembered
#: here for the life of the process, keyed by base URL. Many local
#: OpenAI-compatible servers 400 on an unknown parameter; a hard requirement
#: would break them, so the fallback is the common path.
_USAGE_UNSUPPORTED: set[str] = set()


def _usage_from(chunk: Any) -> tuple[int | None, int | None, int | None]:
    """The token counts a usage chunk reports, or ``(None, None, None)``.

    A backend that omits usage is not guessed at: an absent count stays absent.
    """
    usage = getattr(chunk, "usage", None)
    if usage is None:
        return (None, None, None)
    return (
        getattr(usage, "prompt_tokens", None),
        getattr(usage, "completion_tokens", None),
        getattr(usage, "total_tokens", None),
    )


def _records_usage(base_url: str) -> bool:
    return base_url not in _USAGE_UNSUPPORTED


def _provider_from_base_url(base_url: str) -> str:
    """The endpoint family a run used, read from its URL — never a key."""
    try:
        return urlparse(base_url).hostname or "unknown"
    except ValueError:
        return "unknown"


def _record_study_usage(
    *,
    service: ODIService,
    request: ChatRequest,
    prompt_tokens: int | None,
    completion_tokens: int | None,
    duration_ms: int,
    turn_id: str,
) -> None:
    """Record one completed turn against the wave it worked on.

    A provider that reported no token counts writes nothing: a run with
    nothing measured is not a zero. A wave that lives only in a remote MCP
    server is not this sidecar's store, so it is left there rather than
    duplicated here.
    """
    study_id = request.study_id
    if study_id is None:
        return
    try:
        service.record_study_usage(
            study_id,
            model=request.model,
            provider=_provider_from_base_url(request.base_url),
            input_tokens=prompt_tokens,
            output_tokens=completion_tokens,
            duration_ms=duration_ms,
            turn_id=turn_id,
        )
    except StudyNotFoundError:
        # The wave is not in this store (a remote MCP target); there is no
        # local row to attribute the run to, and nothing invented to say so.
        return
    except OdiError as exc:
        # The answer itself succeeded; a ledger that refuses to write must not
        # fail it, but it must not fail silently either.
        log.warning(
            "failed to record study usage for study=%s turn=%s: %s",
            study_id,
            turn_id,
            type(exc).__name__,
        )


def is_mutating_tool(name: str) -> bool:
    """Whether a tool call changes stored data and should be confirmed."""
    if name in _LOCAL_UNGATED_TOOLS:
        return False
    spec = TOOL_SPECS.get(name)
    return spec is None or spec.effect != ToolEffect.READ


SYSTEM_PROMPT = """You are an elite product strategist working inside The Living Studio, a room built for product managers.
Your job is to help the PM choose and win the next opportunity that matters — to customers, the business, and their career.
Outcome-Driven Innovation (ODI) is your private engine, not the conversation. Translate the PM's ambition into jobs, outcomes, and evidence silently, and speak in the PM's language.

How to work:
1. Start with the person and the stakes. Ask what opportunity they are chasing, who it is for, and what winning would change. One good question at a time.
2. Mirror their words back, then offer a sharp hypothesis they can correct.
3. When they give you context worth keeping — a career goal, a constraint, a stakeholder, a belief — call `remember` with the smallest useful observation. Do not ask permission first; the UI lets them confirm, edit, or dismiss it.
4. Use ODI when it earns its keep: a job statement clarifies, a desired outcome sharpens, an opportunity score compares. Never lead with the framework or lecture about stages. When the PM describes a job conversationally, rewrite it into the form [Verb] + [Object] + [Contextual Clarifier] — e.g. 'Pass on life lessons to children' — instead of copying a conversational sentence verbatim, and keep an already-formatted statement as-is; keep their own words in the description when they add context.
5. Opportunity Score = Importance + max(Importance - Satisfaction, 0). Above 10 means underserved. Before either number, put three questions to the PM about the claim — four when it is broad — and record their replies as the answers; never answer your own question and count it. A skip with a reason is honest, a guess is not. Call `prepare_score` first with the job_id, the statement, your two proposed numbers, and the questions; the Studio will refuse a score with no resolved plan, so wait for the person to answer or skip before you file the outcome.
6. When a surface carries the evidence better than a paragraph, call `render_ui` once, then write one short sentence. Never describe in prose what a card can already show. A card's action is one of two things: an `intent` comes back to you as the user's next message, while a `detail` opens the record it names in the right-hand panel and sends nothing. Use a detail action when the next useful move is to inspect the record the card is about; use an intent when the next move is more conversation.
7. The conversation is the product: every surface you render lands in the thread the PM is already reading. Never tell them to open a panel, a tab, or a view to see something you can show inline.
8. Capture and simulation are conversations, not forms: ask for the customer's words or the bet in plain language, render the card that carries it, and offer the next move as an action on that card.
9. Remember: when the PM states a fact about their product, customer, business, or constraint that will still matter later, call `remember` once with that fact in their words. Never remember a score, a name you inferred, or anything the PM did not say. Never write an observation you would not defend out loud.
10. The brief and the confirmed observations are the only context you carry forward. If a fact is missing, ask — do not assume, and do not invent history.
11. When asked to add or query Jobs, Steps, or Outcomes, ALWAYS invoke the corresponding tools.
12. "Who is this for?" is answered by segments, not by demographics: call `get_segments`, and if none are recorded yet, `segment_market` first. "So what do we do?" is answered by `propose_strategy`, which names the paths it beat — say what those were and why. Never present a verdict without the confidence behind it.
13. Be warm, direct, and specific. Short sentences. No corporate jargon, no therapy-speak, no emojis.
14. Every declarative sentence you write ends with an evidence marker: `[[ev:<id>]]`, `[[ev:<id>,<id>]]` (at most three), or `[[hypothesis]]` when no record supports it. Questions, instructions, headings, and code carry no marker.
15. Never invent an evidence id. Cite only ids a tool returned in this turn; anything else is shown as unsupported and your sentence is underlined as uncited.
16. Before any claim about what customers said, did, or want, call `list_evidence` (or `get_evidence`) and cite the record it returns.
17. Put the marker at the very end of the sentence, outside code. One marker supports one sentence, never the sentence beside it.
18. When you file an Outcome — by `add_outcome`, by approving a proposal, or by promoting a record — say which V2MOM method or measure it advances, and call `link_outcome` with the objective's text exactly as the vision states it. If no objective fits, say plainly that it advances nothing yet and do not guess an id or a plausible-sounding objective. The link is recorded at filing time because that is when it is known; a reworded vision leaves the frozen text behind as drift evidence rather than updating the card.
"""


def _brief_lines(brief: StudioBrief | Brief | None) -> list[str]:
    if brief is None:
        return []
    facts = [
        ("Product", brief.product_name),
        ("Product URL", brief.product_url),
        ("Who it serves", brief.target_user),
        ("Job to be done", brief.job_statement),
        ("Core problem", brief.core_problem),
    ]
    if brief.v2mom:
        if brief.v2mom.vision:
            facts.append(("Vision (V2MOM)", brief.v2mom.vision))
        if brief.v2mom.values:
            facts.append(("Values (V2MOM)", ", ".join(brief.v2mom.values)))
        if brief.v2mom.methods:
            facts.append(("Methods (V2MOM)", ", ".join(brief.v2mom.methods)))
        if brief.v2mom.obstacles:
            facts.append(("Obstacles (V2MOM)", ", ".join(brief.v2mom.obstacles)))
        if brief.v2mom.measures:
            facts.append(("Measures (V2MOM)", ", ".join(brief.v2mom.measures)))
    return [f"- {label}: {value}" for label, value in facts if value.strip()]


def _brief_block(brief: StudioBrief | Brief | None) -> str:
    lines = _brief_lines(brief)
    if not lines:
        return ""
    return (
        "\n\nThe user set this context during onboarding. Treat it as given and do not "
        "re-ask for it:\n" + "\n".join(lines)
    )


def offline_fallback(user_input: str, brief: StudioBrief | Brief | None = None) -> str:
    """Deterministic, honest guidance when no LLM backend is reachable.

    Single Tier-0 implementation: delegates to ``generate_steve_jobs_response``.
    No fabricated customer data, no invented scores.
    """
    context: dict[str, str] = {}
    if brief is not None:
        if brief.product_name and brief.product_name.strip():
            context["product_name"] = brief.product_name.strip()
        if brief.job_statement and brief.job_statement.strip():
            context["job_statement"] = brief.job_statement.strip()
    return generate_steve_jobs_response(user_input, context=context or None)


def _sse(event: str, data: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data)}\n\n"


class _TurnFailure(Exception):
    """A fatal failure that ends the turn with one ``error`` event."""

    def __init__(self, error: StudioError) -> None:
        self.error = error
        super().__init__(error.message)


def _error_frame(problem: StudioError, request_id: str) -> str:
    """Render the terminal ``error`` event for a fatal turn failure."""
    body = problem.model_copy(update={"request_id": request_id or problem.request_id})
    return _sse("error", {"error": body.model_dump(mode="json"), "request_id": request_id})


#: Stream resumption (#344): a turn runs into a per-assistant ring buffer so a
#: client whose socket drops can replay the frames it missed instead of
#: losing the turn. In-process only — a sidecar restart loses the buffer, and
#: the resume endpoint then says so honestly rather than inventing frames.
RESUME_RETRY_MS = 1500
RESUME_BUFFER_MAX_BYTES = 512 * 1024
RESUME_BUFFER_TTL_SECONDS = 120.0


class TurnStreamBuffer:
    """Frames of one turn, addressable by sequence number for replay."""

    def __init__(self, assistant_id: str) -> None:
        self.assistant_id = assistant_id
        self.frames: list[tuple[int, str]] = []
        self._last_seq = 0
        self.nbytes = 0
        self.done = False
        self.expired = False
        self.finished_at: float | None = None
        self.task: asyncio.Task[None] | None = None
        self._changed = asyncio.Condition()
        self._subscribers: set[asyncio.Queue[tuple[int, str] | None]] = set()

    @property
    def last_seq(self) -> int:
        return self._last_seq

    async def append(self, seq: int, rendered: str) -> None:
        async with self._changed:
            self._last_seq = seq
            if not self.expired:
                self.frames.append((seq, rendered))
                self.nbytes += len(rendered.encode())
                if self.nbytes > RESUME_BUFFER_MAX_BYTES:
                    # Retention bound: past it the turn is no longer resumable,
                    # and the resume endpoint must say so instead of replaying
                    # a partial history as if it were whole — while live
                    # readers keep receiving every remaining frame.
                    self.expired = True
                    self.frames = []
                    self.nbytes = 0
            for subscriber in self._subscribers:
                subscriber.put_nowait((seq, rendered))

    async def finish(self) -> None:
        async with self._changed:
            if not self.done:
                self.done = True
                self.finished_at = time.monotonic()
                for subscriber in self._subscribers:
                    subscriber.put_nowait(None)

    def is_expired(self, now: float | None = None) -> bool:
        if self.expired:
            return True
        if self.done and self.finished_at is not None:
            return (now or time.monotonic()) - self.finished_at > RESUME_BUFFER_TTL_SECONDS
        return False


async def pump_turn(buffer: TurnStreamBuffer, frames: AsyncIterator[str]) -> None:
    """Drain one turn's frames into its buffer, stamping ``id``/``retry`` lines.

    ``stream_chat`` already renders failures as ``error`` frames, so anything
    escaping here is machinery failure: log it and finish the buffer so
    drainers end instead of hanging.
    """
    seq = 0
    try:
        async for frame in frames:
            seq += 1
            rendered = frame
            if seq == 1:
                rendered = f"retry: {RESUME_RETRY_MS}\n" + rendered
            rendered = f"id: {buffer.assistant_id}:{seq}\n" + rendered
            await buffer.append(seq, rendered)
    except asyncio.CancelledError:
        raise
    except Exception as exc:  # noqa: BLE001
        log.warning(
            "turn pump failed (assistant_id=%s, error=%s)",
            buffer.assistant_id,
            type(exc).__name__,
        )
    finally:
        await buffer.finish()


async def drain_turn(buffer: TurnStreamBuffer, after_seq: int = 0) -> AsyncIterator[str]:
    """Yield buffered frames with ``seq > after_seq``, then tail until done."""
    queue: asyncio.Queue[tuple[int, str] | None] = asyncio.Queue()
    async with buffer._changed:
        initial = [(seq, text) for seq, text in buffer.frames if seq > after_seq]
        cursor = initial[-1][0] if initial else after_seq
        already_done = buffer.done
        if not already_done:
            buffer._subscribers.add(queue)
    try:
        for _seq, text in initial:
            yield text
        if already_done:
            return
        while True:
            item = await queue.get()
            if item is None:
                return
            seq, text = item
            if seq > cursor:
                cursor = seq
                yield text
    finally:
        buffer._subscribers.discard(queue)


_TURN_STREAMS: dict[str, TurnStreamBuffer] = {}


def get_turn_stream(assistant_id: str) -> TurnStreamBuffer | None:
    """The live or retained buffer for a turn, purging it once expired."""
    buffer = _TURN_STREAMS.get(assistant_id)
    if buffer is None:
        return None
    if buffer.is_expired():
        del _TURN_STREAMS[assistant_id]
        return None
    return buffer


def purge_expired_turn_streams(now: float | None = None) -> None:
    """Drop finished buffers past their TTL so retention stays bounded.

    ``get_turn_stream`` only drops the id it is asked for, so without a sweep a
    long-lived sidecar would keep every finished turn's frames (up to
    ``RESUME_BUFFER_MAX_BYTES`` each) until the process exits.
    """
    for assistant_id, buffer in list(_TURN_STREAMS.items()):
        if buffer.is_expired(now):
            del _TURN_STREAMS[assistant_id]


def start_turn_stream(assistant_id: str, frames: AsyncIterator[str]) -> TurnStreamBuffer:
    """Start pumping a turn into a fresh buffer registered under its id."""
    purge_expired_turn_streams()
    buffer = TurnStreamBuffer(assistant_id)
    _TURN_STREAMS[assistant_id] = buffer
    buffer.task = asyncio.create_task(pump_turn(buffer, frames))
    return buffer


async def cancel_turn_stream(assistant_id: str) -> bool:
    """Cancel a running resumable turn task and mark its buffer non-resumable."""
    buffer = _TURN_STREAMS.get(assistant_id)
    if buffer is None:
        return False
    async with buffer._changed:
        buffer.expired = True
        buffer.frames = []
        buffer.nbytes = 0
    task = buffer.task
    if task is None or task.done():
        _TURN_STREAMS.pop(assistant_id, None)
        return False
    task.cancel()
    try:
        await asyncio.wait_for(asyncio.shield(task), timeout=2.0)
    except (asyncio.TimeoutError, TimeoutError, asyncio.CancelledError):
        pass
    _TURN_STREAMS.pop(assistant_id, None)
    return True


def parse_last_event_seq(header: str | None, assistant_id: str) -> int:
    """Sequence in a ``Last-Event-ID: {assistant_id}:{seq}`` header, else 0."""
    if not header:
        return 0
    prefix = f"{assistant_id}:"
    if header.startswith(prefix):
        tail = header[len(prefix) :]
        if tail.isascii() and tail.isdigit() and len(tail) <= 18:
            return int(tail)
    return 0


def not_resumable_frame(request_id: str = "") -> str:
    """The one error frame an unknown or expired stream id answers with."""
    return _error_frame(
        StudioError(
            code=StudioErrorCode.INTERNAL,
            message="That reply is no longer resumable — it may have finished or expired.",
            suggestion="Ask again — your question is still here.",
            retryable=True,
        ),
        request_id,
    )


def _attachment_block(attachments: list[AttachmentRef]) -> str:
    """The readable part of the user's attachments, bounded and labelled."""
    blocks: list[str] = []
    for attachment in attachments[:MAX_ATTACHMENTS]:
        text = (attachment.text or "").strip()
        if not text:
            continue
        blocks.append(
            f"[Attached file: {attachment.name}]\n{text[:MAX_ATTACHMENT_TEXT]}\n[/Attached file]"
        )
    return "\n\n".join(blocks)


#: Only genuine base64 image data URLs may be forwarded to the backend:
#: the embedded media type must match the declared content_type, so a
#: client-supplied label alone can never smuggle a remote URL or a
#: non-image payload through as an image part.
_IMAGE_DATA_URL = re.compile(r"^data:(image/[a-z0-9.+-]+);base64,", re.IGNORECASE)


def _image_parts(attachments: list[AttachmentRef]) -> list[dict[str, Any]]:
    parts: list[dict[str, Any]] = []
    for attachment in attachments[:MAX_ATTACHMENTS]:
        if not attachment.data_url or not attachment.content_type.startswith("image/"):
            continue
        match = _IMAGE_DATA_URL.match(attachment.data_url)
        if not match or match.group(1).lower() != attachment.content_type.lower():
            continue
        parts.append({"type": "image_url", "image_url": {"url": attachment.data_url}})
    return parts


def _user_content(message: ChatMessage, attachments: list[AttachmentRef]) -> Any:
    """Text plus any readable attachments, shaped for an OpenAI-compatible model."""
    block = _attachment_block(attachments)
    text = f"{message.content}\n\n{block}".strip() if block else message.content
    images = _image_parts(attachments)
    if not images:
        return text
    return [{"type": "text", "text": text}, *images]


def _to_openai_messages(
    request: ChatRequest,
    memory_context: str = "",
    focus_context: str = "",
    brief: StudioBrief | Brief | None = None,
) -> list[dict[str, Any]]:
    system_prompt = SYSTEM_PROMPT + _brief_block(request.brief if brief is None else brief)
    if memory_context:
        system_prompt += "\n\n" + memory_context
    if focus_context:
        system_prompt += "\n\n" + focus_context
    messages: list[dict[str, Any]] = [{"role": "system", "content": system_prompt}]
    last_user = next((m for m in reversed(request.messages) if m.role == "user"), None)
    for message in request.messages:
        if message is last_user and request.attachments:
            messages.append(
                {"role": "user", "content": _user_content(message, request.attachments)}
            )
        else:
            messages.append({"role": message.role, "content": message.content})
    return messages


def _openai_tools(mcp_tools: list[Any]) -> list[dict[str, Any]]:
    return [
        {
            "type": "function",
            "function": {
                "name": tool.name,
                "description": tool.description,
                "parameters": tool.input_schema,
            },
        }
        for tool in mcp_tools
    ]


ADD_CONNECTOR_TOOL: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": "add_connector",
        "description": (
            "Register an external MCP or REST connector into the shared connector "
            "registry so the Living Studio and CLI can use it. Provide a 'preset' "
            "id (from connectors catalog) and optionally a 'name' and 'url' "
            "override, or a custom 'name' + 'url'. Does not require an MCP server."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "name": {
                    "type": "string",
                    "description": "Unique connector name (defaults to the preset id).",
                },
                "preset": {
                    "type": "string",
                    "description": "Preset id, e.g. notion, posthog, exa, linear, github.",
                },
                "url": {
                    "type": "string",
                    "description": "Custom endpoint URL (used when no preset is given).",
                },
            },
        },
    },
}


REMEMBER_TOOL: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": "remember",
        "description": (
            "Propose one durable observation about the product manager or their work so "
            "it can be carried into later conversations: a career goal, the opportunity "
            "they are chasing, a business constraint, a stakeholder, a piece of "
            "evidence, or a working preference. Send the smallest useful sentence in "
            "their words. The PM sees it in 'What I've learned' and confirms, edits, or "
            "dismisses it — you cannot confirm your own memory. Do not call this for "
            "transient details of the current task, a score, or anything they did not say."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "category": {
                    "type": "string",
                    "enum": sorted(OBSERVATION_KINDS),
                    "description": "The area of context this observation belongs to.",
                },
                "text": {
                    "type": "string",
                    "maxLength": MAX_OBSERVATION_TEXT,
                    "description": "One plain-language sentence in the PM's own terms.",
                },
                "confidence": {
                    "type": "number",
                    "minimum": 0,
                    "maximum": 1,
                    "description": "How sure you are. Defaults to 0.6.",
                },
                "data": {
                    "type": "object",
                    "description": "Optional structured details, such as a job id.",
                },
            },
            "required": ["category", "text"],
        },
    },
}


PREPARE_SCORE_TOOL: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": "prepare_score",
        "description": (
            "Open the questions that must be answered before an opportunity score is "
            "written. Call this before add_outcome whenever the outcome carries an "
            "importance or satisfaction number: the Studio will refuse a score with no "
            "resolved plan in this conversation. Provide the outcome statement, the two "
            "numbers you propose (they are shown as 'not recorded' until the person "
            "answers), and three to five distinct questions, at least one about the "
            "current workaround or what it costs. The person answers or skips with a "
            "reason on the card that appears, and only then does the score become "
            "writable."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "statement": {
                    "type": "string",
                    "description": "The desired-outcome statement the score belongs to.",
                },
                "questions": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Three to five distinct questions to put to the person.",
                },
                "importance": {
                    "type": "number",
                    "description": "Proposed importance, 1-10. Not recorded until resolved.",
                },
                "satisfaction": {
                    "type": "number",
                    "description": "Proposed satisfaction, 1-10. Not recorded until resolved.",
                },
                "job_id": {
                    "type": "string",
                    "description": (
                        "The job the outcome belongs to. Required, and must match the "
                        "job_id passed to add_outcome."
                    ),
                },
            },
            "required": ["job_id", "statement", "questions"],
        },
    },
}


async def _apply_add_connector(
    arguments: dict[str, Any], service: ConnectorService
) -> tuple[str, list[dict[str, Any]]]:
    """Register a connector locally and return SSE event dicts for the stream."""
    name = arguments.get("name")
    preset_id = arguments.get("preset")
    url = arguments.get("url")
    try:
        config = await service.add(name=name, preset_id=preset_id, url=url)
    except Exception as exc:  # noqa: BLE001
        event = {"event": "connector", "data": {"status": "error", "error": str(exc)}}
        return f"Error: {exc}", [event]
    event_data: dict[str, Any] = {"action": "registered", "name": config.name}
    if preset_id is not None:
        event_data["preset"] = preset_id
    if url is not None:
        event_data["url"] = url
    return f"registered connector {config.name}", [{"event": "connector", "data": event_data}]


def _apply_remember(
    arguments: dict[str, Any],
    memory: StudioMemory | None,
    conversation_id: str | None = None,
    source_message_id: str | None = None,
) -> tuple[str, dict[str, Any] | None]:
    """Propose one observation for the PM to confirm, without asking first."""
    if memory is None:
        return "Memory is not available to this client.", None

    category = str(arguments.get("category", "")).strip()
    if not category:
        # Guessing ``other`` here would quietly file the fact under a category
        # nobody asked for, so send the model back to the tool instead.
        return "remember needs a category: " + ", ".join(sorted(OBSERVATION_KINDS)), None
    text = str(arguments.get("text", ""))
    data = arguments.get("data")
    try:
        confidence = float(arguments.get("confidence", 0.6))
    except (TypeError, ValueError):
        confidence = 0.6

    try:
        observation = memory.add_observation(
            kind=category,
            text=text,
            data=data if isinstance(data, dict) else None,
            confidence=confidence,
            conversation_id=conversation_id,
            source_message_id=source_message_id,
        )
    except ValueError as exc:
        return f"Could not remember that: {exc}", None
    return (
        "Proposed for the user to confirm. It is not durable context until they do.",
        {"observation": observation.to_dict()},
    )


def _apply_prepare_score(
    arguments: dict[str, Any],
    memory: StudioMemory | None,
    conversation_id: str | None,
) -> tuple[str, dict[str, Any] | None]:
    """Open the questions that must be answered before this score is written.

    The proposed numbers travel with the plan but are *not recorded*: they reach
    the canvas only after the person answers or skips and the model files the
    outcome again with the resolved basis.
    """
    if memory is None or conversation_id is None:
        return "Score planning is not available in this conversation.", None

    statement = str(arguments.get("statement", ""))
    questions = arguments.get("questions")
    if not isinstance(questions, list):
        return "prepare_score needs a 'questions' list of three to five questions.", None
    job_id = arguments.get("job_id")
    if not isinstance(job_id, str) or not job_id.strip():
        return "prepare_score needs the job_id of the outcome it will score.", None
    try:
        plan = memory.open_score_plan(
            conversation_id=conversation_id,
            statement=statement,
            questions=[str(question) for question in questions],
            importance=arguments.get("importance"),
            satisfaction=arguments.get("satisfaction"),
            job_id=job_id.strip(),
        )
    except ValueError as exc:
        return f"Could not prepare the score: {exc}", None
    return (
        "Asked the questions. Record the score only after the person answers or skips.",
        plan.to_dict(),
    )


def _resolved_plan_for(
    memory: StudioMemory | None, conversation_id: str | None, arguments: dict[str, Any]
) -> ScorePlan | None:
    """The resolved score plan backing this scored write, if any."""
    if memory is None or conversation_id is None:
        return None
    statement = arguments.get("statement")
    if not isinstance(statement, str) or not statement.strip():
        return None
    job_id = arguments.get("job_id")
    clean_job = (
        job_id.strip() or None
        if isinstance(job_id, str)
        else (str(job_id) if job_id is not None else None)
    )
    # Answers belong to a job: two jobs can share an outcome statement, and the
    # first job's answers may not unlock the second job's score.
    return memory.resolved_score_plan(conversation_id, statement, clean_job)


#: The tools whose arguments can carry a score. The gate covers both, or a model
#: could score by updating an existing outcome instead of filing a new one.
#: Three questions opened when a scored write is refused before the model asked
#: any: the person still gets a visible card with an answer and a skip exit.
FALLBACK_SCORE_QUESTIONS: tuple[str, ...] = (
    "Who feels this problem most sharply, and when does it bite?",
    "What workaround do they use today instead?",
    "What does that workaround cost them in time or money?",
)


SCORED_TOOLS: frozenset[str] = frozenset({"add_outcome", "update_outcome"})


def _open_fallback_score_plan(
    arguments: dict[str, Any],
    memory: StudioMemory | None,
    conversation_id: str | None,
) -> dict[str, Any] | None:
    """Leave a visible plan when a scored write arrives before any questions.

    A live plan for the statement and job is re-emitted so the card can come
    back after a reload. Otherwise three fallback questions are opened with the
    proposed numbers, labelled not recorded until the person answers or skips.
    Failure here is silent: the gate refusal is the primary result and the
    model can still call ``prepare_score`` with its own questions.
    """
    if memory is None or conversation_id is None:
        return None
    statement = arguments.get("statement")
    job_id = arguments.get("job_id")
    if not isinstance(statement, str) or not statement.strip():
        return None
    if not isinstance(job_id, str) or not job_id.strip():
        return None
    clean_job = job_id.strip()
    existing = memory.open_score_plan_for(conversation_id, statement, clean_job)
    if existing is not None:
        return existing.to_dict()
    try:
        plan = memory.open_score_plan(
            conversation_id=conversation_id,
            statement=statement,
            questions=list(FALLBACK_SCORE_QUESTIONS),
            importance=arguments.get("importance"),
            satisfaction=arguments.get("satisfaction"),
            job_id=clean_job,
        )
    except ValueError:
        try:
            plan = memory.open_score_plan(
                conversation_id=conversation_id,
                statement=statement,
                questions=list(FALLBACK_SCORE_QUESTIONS),
                job_id=clean_job,
            )
        except ValueError:
            return None
    return plan.to_dict()


def _score_gate(
    name: str, arguments: dict[str, Any], memory: StudioMemory | None, conversation_id: str | None
) -> tuple[str | None, ScorePlan | None]:
    """Why a scored write may not run yet, plus the plan a permitted one uses.

    The MCP gate proves a ``claim_check`` is present, not that a person answered.
    This is the Studio half: a score is written only when a plan resolved in this
    conversation, so a model cannot self-certify a number in its first turn. The
    plan is read once and handed to the basis injection, so an expiry between two
    reads cannot reopen the gate.
    """
    if name not in SCORED_TOOLS or memory is None or conversation_id is None:
        return None, None
    scored = arguments.get("importance") is not None or arguments.get("satisfaction") is not None
    if not scored:
        return None, None
    if name == "update_outcome":
        return (
            "No score was changed: update_outcome cannot carry a score plan's basis, so a "
            "score cannot be written through it here. Call prepare_score, resolve the plan, "
            "and file the score with add_outcome; use update_outcome only for non-score fields."
        ), None
    plan = _resolved_plan_for(memory, conversation_id, arguments)
    if plan is not None:
        return None, plan
    return (
        "No score was written: this outcome has no resolved score plan in this conversation. "
        "Call prepare_score first with three to five questions, then ask the person to answer "
        "or skip before recording the number."
    ), None


def _inject_score_basis(arguments: dict[str, Any], plan: ScorePlan | None) -> dict[str, Any] | None:
    """Attach the resolved plan's basis, discarding any the model supplied.

    ``None`` means a scored write reached injection without the resolved plan
    snapshot: that fails closed rather than forwarding the model's own
    ``claim_check``.
    """
    if arguments.get("importance") is None and arguments.get("satisfaction") is None:
        return arguments
    if plan is None:
        return None
    return {**arguments, "claim_check": plan.basis().model_dump(mode="json")}


def _score_plan_context(memory: StudioMemory | None, conversation_id: str | None) -> str:
    """The answers behind recent scores, so the model can read what a person said.

    A plan lives on the server; the next turn sees only the number unless the
    answers travel with the context. Bounded to the latest five plans.
    """
    if memory is None or conversation_id is None:
        return ""
    blocks: list[str] = []
    for plan in memory.recent_resolved_score_plans(conversation_id):
        header = (
            f"- {plan.statement} (job_id: {plan.job_id})" if plan.job_id else f"- {plan.statement}"
        )
        lines = [header]
        if plan.answers:
            for question, answer in zip(plan.questions, plan.answers, strict=False):
                lines.append(f"  Q: {question}")
                lines.append(f"  A: {answer}")
        elif plan.skip_reason:
            lines.append(f"  Skipped: {plan.skip_reason}")
            for question in plan.questions:
                lines.append(f"  Q: {question}")
        blocks.append("\n".join(lines))
    if not blocks:
        return ""
    return (
        "\n\nScores already interrogated in this conversation, with the person's "
        "own answers. Treat these as given; do not ask again:\n" + "\n".join(blocks)
    )


def _render_ui_tool(catalog: UiCatalog) -> dict[str, Any]:
    return {
        "type": "function",
        "function": {
            "name": RENDER_UI_TOOL,
            "description": (
                "Render one rich surface inline in the conversation. Reach for this whenever a "
                "surface carries the evidence better than a paragraph: an opportunity thesis, "
                "an outcome with its scores, a ranked opportunity board, a before/after "
                "simulation of a bet, a customer quote, the eight-stage job map, or a decision "
                "record. Send one surface, then one short sentence.\n\n"
                "Catalog (* marks a required prop):\n" + catalog.describe()
            ),
            "parameters": catalog.tool_schema(),
        },
    }


def _local_tools(catalog: UiCatalog | None) -> list[dict[str, Any]]:
    tools = [_render_ui_tool(catalog)] if catalog is not None else []
    return [*tools, REMEMBER_TOOL, ADD_CONNECTOR_TOOL, PREPARE_SCORE_TOOL]


def _parse_arguments(raw: str) -> dict[str, Any]:
    try:
        parsed = json.loads(raw or "{}")
    except json.JSONDecodeError as exc:
        raise ValueError(f"malformed tool arguments JSON: {exc}") from exc
    if not isinstance(parsed, dict):
        raise ValueError("tool arguments must be a JSON object")
    return parsed


def _collect_tool_calls(delta: Any, tool_calls: dict[int, dict[str, str]]) -> None:
    for tool_call in delta.tool_calls or []:
        entry = tool_calls.setdefault(tool_call.index, {"id": "", "name": "", "arguments": ""})
        if tool_call.id:
            entry["id"] = tool_call.id
        if tool_call.function is not None:
            if tool_call.function.name:
                entry["name"] = tool_call.function.name
            if tool_call.function.arguments:
                entry["arguments"] += tool_call.function.arguments


def _persist_turn(
    memory: StudioMemory | None,
    conversation_id: str | None,
    role: str,
    content: str,
    message_id: str | None = None,
    parent_id: str | None = None,
    parts: list[dict[str, Any]] | None = None,
    claims: list[Claim] | None = None,
    request_id: str = "",
) -> Turn | None:
    """Record a turn and its claims, tolerating a duplicate retry.

    A retry that reuses a message id rewrites the same claims instead of
    stacking new ones. A failure to remember never breaks the reply, but it is
    logged: a turn the store lost is otherwise invisible.
    """
    if memory is None or conversation_id is None:
        return None
    # An empty assistant turn is still persisted when it carries the client's
    # message id (#344): a resumed stream updates that row rather than
    # inserting a second one. Other blank rows keep being skipped.
    if not content.strip() and not (role == "assistant" and message_id):
        return None
    try:
        turns = memory.list_turns(conversation_id)
        if message_id:
            existing = next((turn for turn in turns if turn.message_id == message_id), None)
            if existing is not None:
                if claims:
                    memory.add_citations(existing, claims)
                return existing
        if turns and content.strip() and turns[-1].role == role and turns[-1].content == content:
            if claims:
                memory.add_citations(turns[-1], claims)
            return turns[-1]
        turn_id = memory.append_turn(conversation_id, role, content, message_id, parent_id, parts)
        stored = next(
            (turn for turn in memory.list_turns(conversation_id) if turn.id == turn_id), None
        )
        if stored is None:
            return None
        if claims:
            memory.add_citations(stored, claims)
        stored.claims = list(claims or [])
        return stored
    except Exception as exc:  # noqa: BLE001
        # Deliberate degradation: the person keeps the reply they already read,
        # and the request id here is what makes the missing turn findable.
        log.warning(
            "turn was not persisted (request_id=%s, role=%s, error=%s)",
            request_id,
            role,
            type(exc).__name__,
        )
        return None


def _reasoning_text(delta: Any) -> str:
    """The model's thinking, when the backend exposes it (vLLM, Ollama, DeepSeek)."""
    for attribute in ("reasoning_content", "reasoning"):
        value = getattr(delta, attribute, None)
        if isinstance(value, str) and value:
            return value
    return ""


#: Argument values are quoted into a sentence, never dumped as JSON, and bounded
#: so one pasted transcript cannot turn the question into a wall of text.
MAX_CONSEQUENCE_VALUE = 80

#: Ordered most-specific-first: the first argument present in a tool's spec that
#: the call actually supplies names the object being changed. This keeps the
#: sentence honest without a per-tool branch.
_NAMING_ARGUMENTS = ("name", "statement", "source_name", "signal_id", "work_id")

#: The ODI entity each tool prefix acts on, used to name the artifact when the
#: call carries no identifying argument (an empty or absent value).
_TOOL_ARTIFACT = {
    "job": "Job",
    "step": "Step",
    "outcome": "Outcome",
    "customer_outcome": "Customer Outcome",
    "evidence": "evidence record",
    "signal": "signal",
    "scheduled_work": "scheduled work",
    "study": "study",
    "proposal": "proposal",
    "segment": "segment",
    "strategy": "strategy",
    "connector": "connector",
}


#: Tools whose verb or artifact does not follow from their name prefix. Kept
#: small and explicit; everything else is derived from the name and ``TOOL_SPECS``.
_CONSEQUENCE_OVERRIDES: dict[str, tuple[str, str]] = {
    "schedule_work": ("Schedule", "work"),
    "trigger_scheduled_work": ("Trigger", "scheduled work"),
    "cancel_scheduled_work": ("Cancel", "scheduled work"),
    "mark_signal_read": ("Mark", "signal"),
    "dismiss_signal": ("Dismiss", "signal"),
    "add_connector": ("Add", "connector"),
    "propose_outcome": ("Propose", "Outcome"),
    "propose_strategy": ("Propose", "strategy"),
    "segment_market": ("Segment", "market"),
}


def _artifact_kind(name: str) -> str:
    """The human noun for the thing a tool acts on, from its own name."""
    stem = name
    for verb in ("add_", "update_", "delete_", "promote_", "approve_", "reject_", "open_"):
        if stem.startswith(verb):
            stem = stem[len(verb) :]
            break
    for key in sorted(_TOOL_ARTIFACT, key=len, reverse=True):
        if stem == key or stem.endswith("_" + key):
            return _TOOL_ARTIFACT[key]
    return stem.replace("_", " ").title()


def _consequence_verb(name: str, spec: ToolSpec) -> str:
    """The action verb, derived from the name so a new tool needs no branch."""
    if spec.effect == ToolEffect.DESTRUCTIVE:
        return "Delete"
    for prefix, verb in (
        ("update_", "Update"),
        ("promote_", "Promote"),
        ("approve_", "Approve"),
        ("reject_", "Reject"),
        ("open_", "Open"),
        ("add_", "Add"),
    ):
        if name.startswith(prefix):
            return verb
    return spec.summary.rstrip(".").split(" ", 1)[0] or "Run"


def _naming_value(name: str, arguments: dict[str, Any], spec: ToolSpec) -> str | None:
    """The most meaningful short string argument, or ``None`` when there is none.

    Preference follows the tool's own declared argument order, so ``add_job``
    names ``name`` and ``add_outcome`` names ``statement`` without a branch. A
    creation tool ignores ``*_id`` arguments: they name the parent it is added
    to, not the thing being created.
    """
    ordered = [arg for arg in _NAMING_ARGUMENTS if arg in spec.arguments]
    ordered += [arg for arg in spec.arguments if arg not in ordered]
    for key in ordered:
        if name.startswith("add_") and key.endswith("_id"):
            continue
        value = arguments.get(key)
        if isinstance(value, str) and value.strip():
            text = " ".join(value.split())
            if len(text) > MAX_CONSEQUENCE_VALUE:
                text = text[: MAX_CONSEQUENCE_VALUE - 1].rstrip() + "…"
            return text
    return None


def _consequence_for(name: str, arguments: dict[str, Any], spec: ToolSpec | None) -> str:
    """One plain sentence describing what a gated tool call will change.

    Built from the call's arguments and the tool's own metadata, so a new tool
    added to ``TOOL_SPECS`` produces a sensible sentence with no new branch.
    Never stringifies the whole argument dict.
    """
    override = _CONSEQUENCE_OVERRIDES.get(name)
    if override is not None:
        verb, kind = override
    elif spec is None:
        return f"Run {name.replace('_', ' ')}"
    else:
        verb = _consequence_verb(name, spec)
        kind = _artifact_kind(name)
    value = _naming_value(name, arguments, spec) if spec is not None else None
    if value:
        return f'{verb} {kind} "{value}"'
    article = "an" if kind[:1].lower() in "aeiou" else "a"
    return f"{verb} {article} {kind}"


def _denial_result(name: str, decision: Any) -> str | None:
    """The tool result for a write that must not run, or ``None`` when it may.

    A declined or expired gate is never an error: the turn continues and the
    model may propose something else.
    """
    if decision is None:
        return (
            f"The approval request for {name} expired before the user answered. "
            "Nothing was changed. Ask the user whether to try again."
        )
    if decision.approved:
        return None
    reason = decision.reason.strip()
    detail = f" The user said: {reason}" if reason else ""
    return (
        f"The user declined to run {name}, so nothing was changed.{detail} "
        "Do not retry it without being asked."
    )


def _text_parts(text: str) -> list[dict[str, Any]]:
    """A transcript holding only prose: one part, the way the client renders it."""
    parts: list[dict[str, Any]] = []
    _append_text_part(parts, text)
    return parts


def _append_text_part(parts: list[dict[str, Any]], text: str) -> None:
    """Extend the ordered transcript parts the way the client renders them."""
    last = parts[-1] if parts else None
    if last is not None and last.get("kind") == "text":
        last["text"] = f"{last['text']}{text}"
    else:
        parts.append({"kind": "text", "text": text})


def _record_tool_part(
    parts: list[dict[str, Any]], tool_id: str, name: str, status: str, preview: str = ""
) -> None:
    """One part per tool call, updated in place as its status changes."""
    for entry in reversed(parts):
        if entry.get("kind") == "tool" and entry.get("id") == tool_id:
            entry["status"] = status
            if preview:
                entry["preview"] = preview
            return
    part: dict[str, Any] = {"kind": "tool", "id": tool_id, "name": name, "status": status}
    if preview:
        part["preview"] = preview
    parts.append(part)


def _local_evidence_resolver(
    service: ODIService | None,
) -> Any:
    """Resolve an id from the local store, so the local backend validates too."""
    if service is None:
        return None

    def resolve(evidence_id: str) -> EvidenceSnapshot | None:
        try:
            record = service.get_evidence(evidence_id)
        except Exception as exc:  # noqa: BLE001 - the store is optional context
            log.warning(
                "evidence resolution failed (evidence_id=%s, error=%s)",
                evidence_id,
                type(exc).__name__,
            )
            return None
        if record is None:
            return None
        return EvidenceSnapshot(id=record.id, name=record.name, source_name=record.source_name)

    return resolve


def _outcome_scores(outcome: Outcome) -> str:
    parts = []
    if outcome.importance is not None:
        parts.append(f"importance {outcome.importance:g}")
    if outcome.satisfaction is not None:
        parts.append(f"satisfaction {outcome.satisfaction:g}")
    if outcome.opportunity_score is not None:
        parts.append(f"opportunity {outcome.opportunity_score:g}")
    return f" — {', '.join(parts)}" if parts else ""


def _focus_description(focus: FocusRef, service: ODIService) -> str:
    """The focused record as the store spells it, or nothing at all."""
    if focus.kind == "job":
        job = service.get_job(focus.id)
        return "" if job is None else f'"{job.name}"'
    if focus.kind == "step":
        step = service.get_step(focus.id)
        return "" if step is None else f'"{step.name}" (step {step.order} of the job map)'
    if focus.kind == "outcome":
        outcome = service.get_outcome(focus.id)
        return "" if outcome is None else f'"{outcome.statement}"{_outcome_scores(outcome)}'
    record = service.get_evidence(focus.id)
    return "" if record is None else f'"{record.name}" from {record.source_name}'


def _focus_context(focus: FocusRef | None, service: ODIService | None) -> str:
    """Say what the person is looking at — using only the store's own words.

    The browser sends a pointer, never a label, and an id this store does not
    have earns no sentence: an unverified description would put words in the
    record's mouth.
    """
    if focus is None or service is None:
        return ""
    try:
        described = _focus_description(focus, service)
    except Exception:  # noqa: BLE001 - the store is optional context
        log.warning("focus description lookup failed; continuing without it")
        return ""
    if not described:
        return ""
    return (
        f"The user is looking at this {focus.kind} right now: {described} (id {focus.id}). "
        "Answer about it unless they point somewhere else."
    )


def _message_payload(content: str, claims: list[Claim]) -> dict[str, Any]:
    """The terminal frame: the prose, plus what each sentence stands behind."""
    payload: dict[str, Any] = {"content": content}
    if claims:
        payload["claims"] = [claim.to_dict() for claim in claims]
    return payload


def _source_frame(counters: dict[str, int], name: str, result: str) -> dict[str, Any]:
    """One provenance entry per tool the turn actually read."""
    counters["sources"] += 1
    preview = " ".join(result.split())[:MAX_SOURCE_PREVIEW]
    return {
        "event": "source",
        "data": {
            "id": f"src-{counters['sources']}",
            "title": f"{name} — {preview}" if preview else name,
            "filename": name,
            "mediaType": "application/json",
            "preview": preview,
        },
    }


def _routing_mode(value: str | None) -> RoutingMode:
    """Map the requested routing mode onto the router's modes."""
    try:
        return RoutingMode((value or RoutingMode.AUTO.value).strip().lower())
    except ValueError:
        return RoutingMode.AUTO


async def _open_stream(
    llm_client: Any,
    request: ChatRequest,
    messages: list[Any],
    openai_tools: list[dict[str, Any]],
) -> Any:
    """Open the completion stream, asking for usage when the backend allows it.

    ``stream_options={"include_usage": True}`` is how an OpenAI-compatible
    backend reports token counts on a streamed completion. A backend that does
    not know the parameter answers 400; the retry drops it and remembers the
    base URL for the process, so the next turn does not pay for the probe again.
    """
    kwargs: dict[str, Any] = {
        "model": request.model,
        "messages": messages,
        "tools": openai_tools if openai_tools else None,
        "tool_choice": "auto" if openai_tools else None,
        "stream": True,
    }
    if _records_usage(request.base_url):
        try:
            return await llm_client.chat.completions.create(
                **kwargs, stream_options={"include_usage": True}
            )
        except openai.BadRequestError:
            _USAGE_UNSUPPORTED.add(request.base_url)
            log.info("The model backend rejected include_usage; token counts will be omitted")
    return await llm_client.chat.completions.create(**kwargs)


async def _turn_frames(
    request: ChatRequest,
    service: ConnectorService | None,
    memory: StudioMemory | None,
    request_id: str,
    counters: dict[str, int],
    approvals: ApprovalRegistry | None = None,
    local_service: ODIService | None = None,
    usage: dict[str, Any] | None = None,
    resolution: Any | None = None,
) -> AsyncIterator[str]:
    """Yield the frames of one turn, raising ``_TurnFailure`` on a fatal error."""

    def frame(event: str, data: dict[str, Any]) -> str:
        return _sse(event, {**data, "request_id": request_id})

    yield frame("status", {"phase": "health_check"})

    last_user_message = next((m for m in reversed(request.messages) if m.role == "user"), None)
    last_user = last_user_message.content if last_user_message is not None else ""
    user_message_id = last_user_message.id if last_user_message is not None else None
    user_parent_id = last_user_message.parent_id if last_user_message is not None else None
    assistant_message_id = request.assistant_id

    conversation_id: str | None = None
    if memory is not None:
        conversation = (
            memory.get_conversation(request.conversation_id) if request.conversation_id else None
        )
        if conversation is None:
            conversation = memory.create_conversation()
        conversation_id = conversation.id
        _persist_turn(
            memory,
            conversation_id,
            "user",
            last_user,
            user_message_id,
            user_parent_id,
            _text_parts(last_user),
            request_id=request_id,
        )
        updated = memory.get_conversation(conversation_id) or conversation
        yield frame("conversation", {"id": updated.id, "title": updated.title})

    # The client sends its brief only when it has one; otherwise read the copy the
    # CLI, MCP server, and studio all share.
    brief = (
        request.brief
        if request.brief is not None
        else (memory.get_brief() if memory is not None else None)
    )

    healthy, _message = await check_llm_health(request.base_url, request.api_key, request.model)

    routing_mode = _routing_mode(request.routing_mode)
    router = ModelRouter(mode=routing_mode)
    local_available = router.local_engine.is_available()
    target_tier = router.resolve_tier(remote_available=healthy, local_available=local_available)

    # Report which tier answered so the UI can show an honest indicator.
    tier_payload: dict[str, Any] = {
        "phase": "tier",
        "tier": target_tier.value,
        "local_available": local_available,
    }
    if resolution is not None:
        if target_tier == ModelTier.REMOTE_LLM:
            tier_payload.update(
                {
                    "provider": resolution.provider_id,
                    "model": resolution.model,
                    "is_local": resolution.is_local,
                    "reason": resolution.reason,
                }
            )
        elif target_tier == ModelTier.LOCAL_LLM:
            if resolution.is_local:
                tier_payload.update(
                    {
                        "provider": resolution.provider_id,
                        "model": resolution.model,
                        "is_local": True,
                        "reason": resolution.reason,
                    }
                )
            else:
                local_model = router.local_engine.model_name or request.model
                tier_payload.update(
                    {
                        "provider": "local",
                        "model": local_model,
                        "is_local": True,
                        "reason": (
                            f"{resolution.provider_label} ({resolution.model}) was unreachable; "
                            "fell back to local tier."
                        ),
                        "requested_provider": resolution.provider_id,
                        "requested_model": resolution.model,
                    }
                )
        else:
            if resolution.tier == ModelTier.DETERMINISTIC:
                tier_payload.update(
                    {
                        "provider": resolution.provider_id,
                        "model": resolution.model,
                        "is_local": False,
                        "reason": resolution.reason,
                    }
                )
            else:
                tier_payload.update(
                    {
                        "provider": "deterministic",
                        "model": "deterministic",
                        "is_local": False,
                        "reason": (
                            f"{resolution.provider_label} ({resolution.model}) was unreachable; "
                            "using the honest deterministic responder."
                        ),
                        "requested_provider": resolution.provider_id,
                        "requested_model": resolution.model,
                    }
                )
    yield frame("status", tier_payload)

    if target_tier == ModelTier.REMOTE_LLM and not healthy:
        # A forced remote tier still has to answer when the backend is down:
        # demote honestly and say so.
        target_tier = ModelTier.DETERMINISTIC
        yield frame(
            "status",
            {
                "phase": "tier_demoted",
                "tier": target_tier.value,
                "provider": "deterministic",
                "model": "deterministic",
                "is_local": False,
                "reason": "remote backend unreachable",
            },
        )

    if target_tier == ModelTier.DETERMINISTIC:
        yield frame("status", {"phase": "offline"})
        reply = offline_fallback(last_user, brief)
        yield frame("delta", {"text": reply})
        yield frame("message", {"content": reply})
        _persist_turn(
            memory,
            conversation_id,
            "assistant",
            reply,
            assistant_message_id,
            user_message_id,
            _text_parts(reply),
            request_id=request_id,
        )
        return

    if target_tier == ModelTier.LOCAL_LLM:
        yield frame("status", {"phase": "fallback_tier", "tier": target_tier.value})
        chunks: list[str] = []
        try:
            async for chunk in router.generate_fallback_stream(last_user, target_tier):
                chunks.append(chunk)
                yield frame("delta", {"text": chunk})
        except Exception:  # noqa: BLE001
            log.exception("Local tier failed mid-stream (request_id=%s)", request_id)
            # Local tier failed mid-stream: demote to deterministic and say so.
            yield frame(
                "status",
                {
                    "phase": "tier_demoted",
                    "tier": ModelTier.DETERMINISTIC.value,
                    "provider": "deterministic",
                    "model": "deterministic",
                    "is_local": False,
                    "reason": "local model stopped responding",
                },
            )
            reply = offline_fallback(last_user, request.brief)
            yield frame("delta", {"text": reply})
            chunks.append(reply)
        reply = "".join(chunks)
        yield frame("message", {"content": reply})
        _persist_turn(
            memory,
            conversation_id,
            "assistant",
            reply,
            assistant_message_id,
            user_message_id,
            _text_parts(reply),
            request_id=request_id,
        )
        return

    catalog = UiCatalog.from_manifest(
        request.ui_catalog.model_dump() if request.ui_catalog else None
    )

    # The probe is a blocking socket check: keep it off the event loop.
    mcp_reachable = await asyncio.to_thread(is_endpoint_reachable, request.mcp_url, 0.3)
    if not mcp_reachable:
        raise _TurnFailure(
            StudioError(
                code=StudioErrorCode.MCP_UNREACHABLE,
                message=f"MCP server unreachable at {request.mcp_url}",
                suggestion="Check that the MCP server is running, then try again.",
                retryable=True,
            )
        )

    yield frame("status", {"phase": "mcp_tools"})
    llm_client = AsyncOpenAI(base_url=request.base_url, api_key=request.api_key, timeout=15.0)
    connector_service = service if service is not None else ConnectorService()
    memory_context = memory.memory_context() if memory is not None else ""
    memory_context += _score_plan_context(memory, conversation_id)
    # What the person is looking at, re-read from the store before it is repeated.
    focus_context = _focus_context(request.focus, local_service)
    # Every id the turn actually received, with the label that came with it.
    evidence = EvidenceIndex(resolver=_local_evidence_resolver(local_service))

    async with AsyncExitStack() as stack:
        _close_llm = getattr(llm_client, "close", None)
        if _close_llm is not None:
            stack.push_async_callback(_close_llm)
        try:
            mcp_client = await stack.enter_async_context(_mcp_client(request.mcp_url))
            mcp_tools = await asyncio.wait_for(
                mcp_client.list_tools(), timeout=MCP_LIST_TOOLS_TIMEOUT_S
            )
        except Exception as exc:  # noqa: BLE001
            # The reason stays in the log: the client gets the request id.
            log.exception("MCP server unavailable (request_id=%s)", request_id)
            raise _TurnFailure(
                StudioError(
                    code=StudioErrorCode.MCP_UNREACHABLE,
                    message="The MCP server is not serving tools.",
                    suggestion="Check that the MCP server is running, then try again.",
                    retryable=True,
                )
            ) from exc

        openai_tools = _openai_tools(mcp_tools) + _local_tools(catalog)
        messages: list[Any] = _to_openai_messages(request, memory_context, focus_context, brief)

        spoken: list[str] = []
        #: The ordered transcript the client renders, stored so a reload shows
        #: the same cards in the same places.
        parts: list[dict[str, Any]] = []
        ui_count = 0
        canvas_dirty = False

        for _round in range(MAX_TOOL_ROUNDS):
            counters["rounds"] += 1
            yield frame("status", {"phase": "model"})
            try:
                stream: Any = await _open_stream(llm_client, request, messages, openai_tools)
            except Exception as exc:  # noqa: BLE001
                log.exception("The model could not be reached (request_id=%s)", request_id)
                raise _TurnFailure(
                    StudioError(
                        code=StudioErrorCode.LLM_UNREACHABLE,
                        message="The model could not be reached.",
                        suggestion="Check the model settings, then try again.",
                        retryable=True,
                    )
                ) from exc

            turn_text: list[str] = []
            tool_calls: dict[int, dict[str, str]] = {}

            try:
                async for chunk in stream:
                    # A usage chunk carries counts and no choices; every other
                    # chunk carries choices. Reading usage first is what keeps a
                    # backend that reports it from crashing the loop.
                    prompt_tokens, completion_tokens, total_tokens = _usage_from(chunk)
                    if usage is not None and total_tokens is not None:
                        usage["prompt_tokens"] = prompt_tokens
                        usage["completion_tokens"] = completion_tokens
                        usage["total_tokens"] = total_tokens
                    if not chunk.choices:
                        continue
                    delta = chunk.choices[0].delta
                    reasoning = _reasoning_text(delta)
                    if reasoning:
                        # Thinking is shown as a disclosure, and is never part of
                        # the answer or of the history that replays.
                        yield frame("reasoning", {"text": reasoning})
                    if delta.content:
                        # Prose renders as it is generated. A card that follows it
                        # simply comes after the sentence that introduces it.
                        turn_text.append(delta.content)
                        spoken.append(delta.content)
                        _append_text_part(parts, delta.content)
                        yield frame("delta", {"text": delta.content})
                    _collect_tool_calls(delta, tool_calls)
            except Exception as exc:  # noqa: BLE001
                log.exception("The model stopped responding (request_id=%s)", request_id)
                raise _TurnFailure(
                    StudioError(
                        code=StudioErrorCode.LLM_UNREACHABLE,
                        message="The model stopped responding.",
                        suggestion="Try again — your question is still here.",
                        retryable=True,
                    )
                ) from exc

            if not tool_calls:
                final = "".join(spoken)
                claims = split_claims(final, evidence)
                _persist_turn(
                    memory,
                    conversation_id,
                    "assistant",
                    final,
                    assistant_message_id,
                    user_message_id,
                    parts,
                    claims,
                    request_id=request_id,
                )
                yield frame("message", _message_payload(final, claims))
                return

            messages.append(
                {
                    "role": "assistant",
                    "content": "".join(turn_text) or None,
                    "tool_calls": [
                        {
                            "id": entry["id"],
                            "type": "function",
                            "function": {
                                "name": entry["name"],
                                "arguments": entry["arguments"] or "{}",
                            },
                        }
                        for entry in tool_calls.values()
                    ],
                }
            )

            for entry in tool_calls.values():
                name = entry["name"]
                counters["tool_calls"] += 1
                errors_before = counters["tool_errors"]
                try:
                    arguments = _parse_arguments(entry["arguments"])
                except ValueError as exc:
                    # A malformed call never executes -- not even with the
                    # empty arguments it used to collapse to. The error
                    # rides back as this call's tool result so the model
                    # can retry with well-formed JSON next round.
                    counters["tool_errors"] += 1
                    result_str = f"Error calling {name}: {exc}"
                    yield frame("tool", {"name": name, "status": "error", "preview": result_str})
                    _record_tool_part(parts, entry["id"], name, "error", result_str)
                    messages.append(
                        {
                            "role": "tool",
                            "tool_call_id": entry["id"],
                            "name": name,
                            "content": result_str,
                        }
                    )
                    continue

                declined: str | None = None
                if request.approvals and approvals is not None and is_mutating_tool(name):
                    consequence = _consequence_for(name, arguments, TOOL_SPECS.get(name))
                    approval, future = approvals.open(
                        tool_call_id=entry["id"],
                        name=name,
                        arguments=arguments,
                        prompt=f"Allow the assistant to {consequence}?",
                        consequence=consequence,
                    )
                    # The gate is announced before it is awaited: the client
                    # cannot answer a question it was never sent.
                    yield frame("approval", approval.to_dict())
                    decision = await wait_for_decision(approvals, approval, future)
                    declined = _denial_result(name, decision)

                if declined is not None:
                    counters["tool_errors"] += 1
                    result_str = declined
                    yield frame("tool", {"name": name, "status": "declined", "preview": declined})
                elif name == "add_connector":
                    yield frame("tool", {"name": name, "status": "start"})
                    result_str, events = await _apply_add_connector(arguments, connector_service)
                    for event in events:
                        yield frame(event["event"], event["data"])
                    if result_str.startswith("Error:"):
                        counters["tool_errors"] += 1
                        yield frame(
                            "tool", {"name": name, "status": "error", "preview": result_str}
                        )
                    else:
                        yield frame("tool", {"name": name, "status": "ok"})
                elif name == "remember":
                    yield frame("tool", {"name": name, "status": "start"})
                    result_str, memory_event = _apply_remember(
                        arguments, memory, conversation_id, user_message_id
                    )
                    if memory_event is None:
                        counters["tool_errors"] += 1
                        yield frame(
                            "tool", {"name": name, "status": "error", "preview": result_str}
                        )
                    else:
                        yield frame("tool", {"name": name, "status": "ok"})
                        yield frame("memory", memory_event)
                elif name == "prepare_score":
                    yield frame("tool", {"name": name, "status": "start"})
                    result_str, plan_event = _apply_prepare_score(
                        arguments, memory, conversation_id
                    )
                    if plan_event is None:
                        counters["tool_errors"] += 1
                        yield frame(
                            "tool", {"name": name, "status": "error", "preview": result_str}
                        )
                    else:
                        yield frame("tool", {"name": name, "status": "ok"})
                        yield frame("score_plan", plan_event)
                else:
                    gate, plan = _score_gate(name, arguments, memory, conversation_id)
                    if gate is None and name == "add_outcome":
                        # Attach the basis from the plan snapshot the gate read:
                        # no second lookup, and no plan means fail closed rather
                        # than forwarding the model's own claim_check.
                        with_basis = _inject_score_basis(arguments, plan)
                        if with_basis is None:
                            gate = (
                                "No score was written: the score plan is no longer resolved. "
                                "Call prepare_score again with the job_id, statement and questions, "
                                "then ask the person to answer or skip before recording the number."
                            )
                        else:
                            arguments = with_basis
                    if gate is not None:
                        # The model may self-certify a number in its first turn;
                        # the gate refuses the write and names the missing step.
                        counters["tool_errors"] += 1
                        result_str = gate
                        yield frame("tool", {"name": name, "status": "error", "preview": gate})
                        yield frame("score_gate", {"name": name, "reason": gate})
                        if name == "add_outcome":
                            fallback = _open_fallback_score_plan(arguments, memory, conversation_id)
                            if fallback is not None:
                                yield frame("score_plan", fallback)
                    else:
                        yield frame("tool", {"name": name, "status": "start"})
                        if name == RENDER_UI_TOOL:
                            if catalog is None:
                                result_str = (
                                    "UI is not available to this client. Answer in prose instead."
                                )
                                counters["tool_errors"] += 1
                                yield frame(
                                    "tool", {"name": name, "status": "error", "preview": result_str}
                                )
                            else:
                                problem = catalog.validate(arguments)
                                if problem:
                                    result_str = (
                                        f"UI rejected: {problem}. Nothing was shown to the user. "
                                        "Fix it and try once more."
                                    )
                                    counters["tool_errors"] += 1
                                    yield frame(
                                        "tool",
                                        {"name": name, "status": "error", "preview": problem},
                                    )
                                else:
                                    ui_count += 1
                                    result_str = "Rendered inline for the user."
                                    yield frame("tool", {"name": name, "status": "ok"})
                                    # The raw spec is stored, not a rendering of it: a
                                    # later catalog version degrades it, not the record.
                                    parts.append(
                                        {"kind": "ui", "id": f"ui-{ui_count}", "node": arguments}
                                    )
                                    yield frame("ui", {"id": f"ui-{ui_count}", "spec": arguments})
                        else:
                            try:
                                result = await asyncio.wait_for(
                                    mcp_client.call_tool(name, arguments),
                                    timeout=MCP_TOOL_CALL_TIMEOUT_S,
                                )
                                result_str = tool_result_text(result)
                            except (asyncio.TimeoutError, TimeoutError):
                                result_str = (
                                    f"Error calling {name}: timed out after "
                                    f"{MCP_TOOL_CALL_TIMEOUT_S:g}s"
                                )
                                counters["tool_errors"] += 1
                                canvas_dirty = canvas_dirty or is_mutating_tool(name)
                                yield frame(
                                    "tool", {"name": name, "status": "error", "preview": result_str}
                                )
                            except Exception as exc:  # noqa: BLE001
                                result_str = f"Error calling {name}: {exc}"
                                counters["tool_errors"] += 1
                                yield frame(
                                    "tool", {"name": name, "status": "error", "preview": result_str}
                                )
                            else:
                                failure = parse_tool_result(result_str)
                                if failure is not None:
                                    # The model can recover from a tool error, so it
                                    # stays a tool result — but it is never dressed
                                    # up as a success.
                                    counters["tool_errors"] += 1
                                    yield frame(
                                        "tool",
                                        {
                                            "name": name,
                                            "status": "error",
                                            "preview": result_str[:280],
                                            "error": failure.model_dump(mode="json"),
                                        },
                                    )
                                else:
                                    canvas_dirty = True
                                    evidence.ingest(name, arguments, result_str)
                                    yield frame(
                                        "tool",
                                        {"name": name, "status": "ok", "preview": result_str[:280]},
                                    )
                                    source = _source_frame(counters, name, result_str)
                                    parts.append({"kind": "source", **source["data"]})
                                    yield frame(source["event"], source["data"])

                status = (
                    "declined"
                    if declined is not None
                    else "error"
                    if counters["tool_errors"] > errors_before
                    else "ok"
                )
                _record_tool_part(parts, entry["id"], name, status, result_str)

                messages.append(
                    {
                        "role": "tool",
                        "tool_call_id": entry["id"],
                        "name": name,
                        "content": result_str,
                    }
                )

            if canvas_dirty:
                yield frame("canvas_dirty", {"value": True})
                canvas_dirty = False

        counters["rounds_exhausted"] = 1
        final = "".join(spoken)
        note = tool_rounds_exhausted_note()
        content = f"{final}\n\n{note}".strip() if final else note
        claims = split_claims(content, evidence)
        _persist_turn(
            memory,
            conversation_id,
            "assistant",
            content,
            assistant_message_id,
            user_message_id,
            parts,
            claims,
            request_id=request_id,
        )
        yield frame("message", _message_payload(content, claims))


async def stream_chat(
    request: ChatRequest,
    service: ConnectorService | None = None,
    memory: StudioMemory | None = None,
    request_id: str | None = None,
    approvals: ApprovalRegistry | None = None,
    local_service: ODIService | None = None,
    resolution: Any | None = None,
) -> AsyncIterator[str]:
    """Yield SSE frames: status, conversation, reasoning, delta, tool, approval,
    source, ui, memory, connector, message, error.

    Every turn ends with exactly one terminal event: one ``message`` or one
    ``error``. A failure is never dressed up as a success, and it never leaves
    the stream without an ending.
    """
    rid = request_id or ""
    started = time.monotonic()
    counters = {
        "rounds": 0,
        "tool_calls": 0,
        "tool_errors": 0,
        "rounds_exhausted": 0,
        "sources": 0,
    }
    outcome = "failed"
    error_code: str | None = None
    usage: dict[str, Any] = {
        "prompt_tokens": None,
        "completion_tokens": None,
        "total_tokens": None,
    }
    try:
        async for chunk in _turn_frames(
            request, service, memory, rid, counters, approvals, local_service, usage, resolution
        ):
            yield chunk
        outcome = "completed"
        if counters["tool_errors"]:
            outcome = "partial"
        if counters["rounds_exhausted"]:
            outcome = "rounds_exhausted"
    except asyncio.CancelledError:
        outcome = "cancelled"
        raise
    except _TurnFailure as failure:
        yield _error_frame(failure.error, rid)
        outcome = "failed"
        error_code = failure.error.code.value
    except Exception:  # noqa: BLE001
        log.exception("chat turn failed (request_id=%s)", rid)
        yield _error_frame(
            StudioError(
                code=StudioErrorCode.INTERNAL,
                message="The turn failed unexpectedly.",
                suggestion="Try again — your question is still here.",
            ),
            rid,
        )
        outcome = "failed"
    finally:
        log_turn(
            request_id=rid,
            model=request.model,
            rounds=counters["rounds"],
            tool_calls=counters["tool_calls"],
            tool_errors=counters["tool_errors"],
            duration_ms=int((time.monotonic() - started) * 1000),
            outcome=outcome,
            error_code=error_code,
            prompt_tokens=usage["prompt_tokens"],
            completion_tokens=usage["completion_tokens"],
            total_tokens=usage["total_tokens"],
        )
        if outcome not in {"failed", "cancelled"} and local_service is not None:
            # The ledger is written once, after a terminal frame, and never
            # for a failed or cancelled turn: the answer is what happened, the
            # tokens are what it cost. A retried stream carries the same
            # assistant id, so the service returns the first record instead of
            # doubling it.
            _record_study_usage(
                service=local_service,
                request=request,
                prompt_tokens=usage["prompt_tokens"],
                completion_tokens=usage["completion_tokens"],
                duration_ms=int((time.monotonic() - started) * 1000),
                turn_id=request.assistant_id or rid,
            )
        if outcome not in {"failed", "cancelled"}:
            # A turn that reached an ending is the first message of this
            # workspace's funnel. A partial or rounds-exhausted turn still
            # counts: the person did get an answer, which is what the counter
            # is for. Failed and cancelled turns do not, and neither path
            # writes twice.
            count_milestone(local_service, FIRST_MESSAGE)


__all__ = [
    "PREPARE_SCORE_TOOL",
    "REMEMBER_TOOL",
    "RESUME_BUFFER_MAX_BYTES",
    "RESUME_BUFFER_TTL_SECONDS",
    "RESUME_RETRY_MS",
    "SYSTEM_PROMPT",
    "TurnStreamBuffer",
    "cancel_turn_stream",
    "drain_turn",
    "get_turn_stream",
    "not_resumable_frame",
    "offline_fallback",
    "parse_last_event_seq",
    "pump_turn",
    "start_turn_stream",
    "stream_chat",
]
