"""Journey-aware inline autocomplete adapter for the CLI interactive chat."""

from __future__ import annotations

import asyncio
import logging
import sys
from collections.abc import Awaitable, Callable
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from agentic_odi_core.autocomplete import JourneyState

    from agentic_odi_cli.backend import Backend

log = logging.getLogger(__name__)

CHAT_SLASH_COMMANDS: tuple[str, ...] = (
    "/help",
    "/status",
    "/connect",
    "/model",
    "/mcp",
    "/clear",
    "/tools",
    "/exit",
    "/quit",
)

_MAX_JOBS_FOR_OUTCOMES = 10


async def load_journey_state(backend: Backend) -> JourneyState | None:
    """Load the current ODI journey state via the Backend seam, or None if unavailable."""
    from agentic_odi_core.autocomplete import JourneyState  # noqa: PLC0415

    try:
        jobs = await asyncio.to_thread(backend.call, "get_jobs", {})
        if not isinstance(jobs, list):
            return None

        job_names = tuple(
            str(job.get("name") or job.get("id") or "")
            for job in jobs
            if isinstance(job, dict) and (job.get("name") or job.get("id"))
        )

        outcomes: list[dict[str, Any]] = []
        for job in jobs[:_MAX_JOBS_FOR_OUTCOMES]:
            if not isinstance(job, dict) or not job.get("id"):
                continue
            batch = await asyncio.to_thread(
                backend.call, "get_outcomes", {"job_id": job["id"]}
            )
            if isinstance(batch, list):
                outcomes.extend(o for o in batch if isinstance(o, dict))

        evidence = await asyncio.to_thread(backend.call, "list_evidence", {})
        evidence_count = len(evidence) if isinstance(evidence, list) else 0

        scored = [o for o in outcomes if o.get("opportunity_score") is not None]
        underserved = [o for o in scored if float(o["opportunity_score"]) > 10.0]
        outcome_statements = tuple(
            str(o["statement"]) for o in outcomes if o.get("statement")
        )

        return JourneyState(
            job_count=len(jobs),
            outcome_count=len(outcomes),
            scored_outcome_count=len(scored),
            underserved_count=len(underserved),
            evidence_count=evidence_count,
            job_names=job_names,
            outcome_statements=outcome_statements,
        )
    except Exception as exc:  # noqa: BLE001
        log.warning("journey state unavailable: %s", type(exc).__name__)
        return None


def _default_is_tty() -> bool:
    return sys.stdin.isatty() and sys.stdout.isatty()


def build_prompt_reader(
    get_state: Callable[[], JourneyState | None],
    *,
    is_tty: Callable[[], bool] | None = None,
    input_: Any = None,
    output: Any = None,
) -> Callable[[], Awaitable[str]]:
    """Build an async prompt reader with inline ghost text on TTYs and input() otherwise."""
    tty_check = is_tty or _default_is_tty
    if not tty_check():

        async def _plain_reader() -> str:
            return input("you › ")

        return _plain_reader

    from agentic_odi_core.autocomplete import suggest_completion  # noqa: PLC0415
    from prompt_toolkit import PromptSession  # noqa: PLC0415
    from prompt_toolkit.auto_suggest import AutoSuggest, Suggestion  # noqa: PLC0415
    from prompt_toolkit.formatted_text import FormattedText  # noqa: PLC0415
    from prompt_toolkit.key_binding import KeyBindings  # noqa: PLC0415

    class _ODIAutoSuggest(AutoSuggest):
        def get_suggestion(self, buffer: Any, document: Any) -> Suggestion | None:
            draft = document.text
            if not draft:
                return None
            if draft.startswith("/"):
                lowered = draft.lower()
                for cmd in CHAT_SLASH_COMMANDS:
                    if len(cmd) > len(draft) and cmd.startswith(lowered):
                        return Suggestion(cmd[len(draft) :])
                return None
            result = suggest_completion(draft, get_state())
            return Suggestion(result.suffix) if result is not None else None

    def _placeholder() -> FormattedText | str:
        result = suggest_completion("", get_state())
        if result is None:
            return ""
        return FormattedText([("class:placeholder", f"{result.full_text}  (Tab)")])

    bindings = KeyBindings()

    _auto_suggest = _ODIAutoSuggest()

    @bindings.add("tab")
    def _accept_tab(event: Any) -> None:
        buf = event.current_buffer
        if buf.text == "":
            result = suggest_completion("", get_state())
            if result is not None:
                buf.insert_text(result.full_text)
            return
        suggestion = buf.suggestion or _auto_suggest.get_suggestion(buf, buf.document)
        if suggestion is not None:
            buf.insert_text(suggestion.text)

    session_kwargs: dict[str, Any] = {
        "auto_suggest": _auto_suggest,
        "placeholder": _placeholder,
        "key_bindings": bindings,
    }
    if input_ is not None:
        session_kwargs["input"] = input_
    if output is not None:
        session_kwargs["output"] = output

    session: PromptSession[str] = PromptSession(**session_kwargs)

    async def _tty_reader() -> str:
        return await session.prompt_async("you › ")

    return _tty_reader
