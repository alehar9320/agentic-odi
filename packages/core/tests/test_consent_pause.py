"""The agent must not act on the workspace before the PM agrees."""

from __future__ import annotations

import pytest
from agentic_odi_core.consent import ACTING_TOOLS, READ_ONLY_TOOLS, ConsentGate
from agentic_odi_core.contract import TOOL_SPECS, ToolEffect, ToolName
from agentic_odi_core.errors import ConsentRequired
from agentic_odi_core.models import Job
from agentic_odi_core.repository import InMemoryRepository


def _repo_with_job() -> InMemoryRepository:
    repo = InMemoryRepository()
    repo.add_job(Job(id="job-1", name="Onboard customers"))
    return repo


def test_an_acting_call_mutates_nothing_until_consent() -> None:
    repo = _repo_with_job()
    gate = ConsentGate()
    proposal = gate.request(ToolName.DELETE_JOB.value, {"job_id": "job-1"})

    def delete(arguments):
        return repo.delete_job(arguments["job_id"])

    with pytest.raises(ConsentRequired):
        gate.execute(proposal, delete)
    assert repo.get_job("job-1") is not None

    gate.approve(proposal)
    assert gate.execute(proposal, delete) is True
    assert repo.get_job("job-1") is None


def test_a_declined_proposal_never_runs() -> None:
    repo = _repo_with_job()
    gate = ConsentGate()
    proposal = gate.request(ToolName.DELETE_JOB.value, {"job_id": "job-1"})

    assert gate.decline(proposal) is True

    with pytest.raises(ValueError):
        gate.execute(proposal, lambda arguments: repo.delete_job(arguments["job_id"]))
    assert repo.get_job("job-1") is not None


def test_an_approval_runs_only_once() -> None:
    gate = ConsentGate()
    proposal = gate.request(ToolName.ADD_JOB.value, {"name": "Onboard customers"})
    gate.approve(proposal)

    gate.execute(proposal, lambda arguments: arguments["name"])

    with pytest.raises(ValueError):
        gate.execute(proposal, lambda arguments: arguments["name"])


def test_read_only_tools_do_not_need_consent() -> None:
    gate = ConsentGate()

    with pytest.raises(ValueError):
        gate.request(ToolName.GET_JOBS.value)


def test_every_contract_tool_is_classified() -> None:
    assert set(TOOL_SPECS) == READ_ONLY_TOOLS | ACTING_TOOLS
    assert READ_ONLY_TOOLS.isdisjoint(ACTING_TOOLS)


def test_the_gate_agrees_with_the_contract_on_what_needs_consent() -> None:
    """The gate is derived from the contract, so the two cannot drift.

    A tool that changes the store must be acting, and a tool the contract
    declares read must not be. This is the assertion that would have caught the
    gate's hand-maintained set falling out of sync with ``TOOL_SPECS``.
    """
    contract_read = {name for name, spec in TOOL_SPECS.items() if spec.effect is ToolEffect.READ}
    assert READ_ONLY_TOOLS == contract_read
    assert ACTING_TOOLS == set(TOOL_SPECS) - contract_read
    # A read-only tool the contract knows about is never treated as acting.
    for name in contract_read:
        assert name not in ACTING_TOOLS


def test_every_tool_maps_to_a_consent_class_without_name_matching() -> None:
    from agentic_odi_core.consent import ConsentClass, consent_class

    for name, spec in TOOL_SPECS.items():
        assert consent_class(name) is ConsentClass(spec.effect.value), name


def test_an_unknown_tool_is_write_never_read() -> None:
    from agentic_odi_core.consent import ConsentClass, consent_class

    assert consent_class("definitely_not_a_tool") is ConsentClass.WRITE


def test_needs_approval_table_across_modes_and_classes() -> None:
    from agentic_odi_core.consent import ConsentClass, ConsentMode, needs_approval

    by_class: dict[ConsentClass, str] = {}
    for name, spec in TOOL_SPECS.items():
        by_class.setdefault(ConsentClass(spec.effect.value), name)
    # Every class the contract declares must be represented in the table, and
    # the two vocabularies must stay one-to-one: a new ToolEffect with no
    # ConsentClass would raise at call time, not at import time.
    assert set(by_class) == set(ConsentClass)
    assert {effect.value for effect in ToolEffect} == {member.value for member in ConsentClass}

    for tool_class, tool in by_class.items():
        assert needs_approval(tool, {}, ConsentMode.OFF).needs_approval is False
        assert needs_approval(tool, {}, ConsentMode.WRITES).needs_approval is (
            tool_class is not ConsentClass.READ
        )
        # ALL asks for every class, reads included.
        assert needs_approval(tool, {}, ConsentMode.ALL).needs_approval is True

    read_tool = by_class[ConsentClass.READ]
    assert needs_approval(read_tool, {}, ConsentMode.ALL).needs_approval is True
    assert needs_approval(read_tool, {}, ConsentMode.WRITES).needs_approval is False
    # Unknown tools are writes: they ask under WRITES and ALL, never under OFF.
    assert needs_approval("definitely_not_a_tool", {}, ConsentMode.WRITES).needs_approval is True
    assert needs_approval("definitely_not_a_tool", {}, ConsentMode.OFF).needs_approval is False


def test_the_gate_asks_whatever_the_decision_says() -> None:
    """The decision function is the gate's brain, in every mode."""
    from agentic_odi_core.consent import ConsentMode

    read_tool = ToolName.GET_JOBS.value
    write_tool = ToolName.ADD_JOB.value

    # Default (WRITES): a read does not ask, a write does.
    with pytest.raises(ValueError, match="needs no consent"):
        ConsentGate().request(read_tool)
    assert ConsentGate().request(write_tool).tool == write_tool

    # ALL: a read asks too.
    assert ConsentGate(ConsentMode.ALL).request(read_tool).tool == read_tool

    # OFF: nothing asks.
    with pytest.raises(ValueError, match="under the off mode"):
        ConsentGate(ConsentMode.OFF).request(write_tool)
