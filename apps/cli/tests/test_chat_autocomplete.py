"""Tests for the CLI chat autocomplete adapter."""

from __future__ import annotations

from typing import Any

import pytest
from agentic_odi_cli.backend import Backend, BackendError
from agentic_odi_cli.chat_autocomplete import build_prompt_reader, load_journey_state
from agentic_odi_core.autocomplete import JourneyState


class _FakeBackend(Backend):
    def __init__(
        self,
        *,
        jobs: list[dict[str, Any]] | None = None,
        outcomes_by_job: dict[str, list[dict[str, Any]]] | None = None,
        evidence: list[dict[str, Any]] | None = None,
        error: Exception | None = None,
    ) -> None:
        self._jobs = jobs or []
        self._outcomes_by_job = outcomes_by_job or {}
        self._evidence = evidence or []
        self._error = error

    def call(self, tool_name: str, args: dict[str, Any]) -> Any:
        if self._error is not None:
            raise self._error
        if tool_name == "get_jobs":
            return self._jobs
        if tool_name == "get_outcomes":
            return self._outcomes_by_job.get(args["job_id"], [])
        if tool_name == "list_evidence":
            return self._evidence
        raise AssertionError(f"unexpected tool: {tool_name}")


@pytest.mark.asyncio
async def test_load_journey_state_extracts_counts_and_names() -> None:
    backend = _FakeBackend(
        jobs=[{"id": "j1", "name": "Onboard a customer"}],
        outcomes_by_job={
            "j1": [
                {"statement": "Minimize time to value", "opportunity_score": 14.0},
                {"statement": "Minimize setup errors", "opportunity_score": 10.0},
                {"statement": "Increase clarity", "opportunity_score": None},
            ]
        },
        evidence=[{"id": "e1"}],
    )
    state = await load_journey_state(backend)
    assert state == JourneyState(
        job_count=1,
        outcome_count=3,
        scored_outcome_count=2,
        underserved_count=1,
        evidence_count=1,
        job_names=("Onboard a customer",),
        outcome_statements=(
            "Minimize time to value",
            "Minimize setup errors",
            "Increase clarity",
        ),
    )


@pytest.mark.asyncio
async def test_load_journey_state_returns_none_on_backend_error() -> None:
    backend = _FakeBackend(error=BackendError("unreachable"))
    assert await load_journey_state(backend) is None


@pytest.mark.asyncio
async def test_non_tty_reader_uses_builtin_input(monkeypatch: pytest.MonkeyPatch) -> None:
    prompts: list[str] = []

    def fake_input(prompt: str = "") -> str:
        prompts.append(prompt)
        return "hello"

    monkeypatch.setattr("builtins.input", fake_input)
    reader = build_prompt_reader(lambda: JourneyState(), is_tty=lambda: False)
    assert await reader() == "hello"
    assert prompts == ["you › "]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("keys", "expected"),
    [
        ("Min\t\r", "Minimize the time it takes to "),
        ("\t\r", "Help me draft desired outcomes for my job in ODI form."),
        ("/st\t\r", "/status"),
        ("zz\t\r", "zz"),
    ],
)
async def test_tty_reader_tab_acceptance(keys: str, expected: str) -> None:
    from prompt_toolkit.input import create_pipe_input
    from prompt_toolkit.output import DummyOutput

    state = JourneyState(job_count=1, job_names=("Onboard a customer",))
    with create_pipe_input() as pipe_input:
        pipe_input.send_text(keys)
        reader = build_prompt_reader(
            lambda: state,
            is_tty=lambda: True,
            input_=pipe_input,
            output=DummyOutput(),
        )
        result = await reader()
    assert result == expected
