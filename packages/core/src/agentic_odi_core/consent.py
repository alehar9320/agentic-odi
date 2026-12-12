"""Pause acting tool calls until the person using the studio has agreed.

The agent reads freely, but anything that changes the PM's workspace is a
proposal first. :class:`ConsentGate` keeps that rule in one place: a call is
requested, the person approves or declines it, and only then may it run.
Read-only tools pass straight through and never need a gate.

The acting set is derived from the tool contract: every tool whose declared
effect is :attr:`~agentic_odi_core.contract.ToolEffect.READ` passes through,
and every other tool is acting. The contract is the single source of truth, so
a tool cannot be read-only in one place and acting in another; a tool added to
the contract is acting until its effect is declared read.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from copy import deepcopy
from dataclasses import dataclass, field
from typing import Any, TypeVar

from agentic_odi_core.contract import TOOL_SPECS, ToolEffect
from agentic_odi_core.errors import ConsentRequired

T = TypeVar("T")

#: Tools the contract declares read-only. Derived, never hand-maintained, so the
#: gate and the contract cannot disagree about what needs consent.
READ_ONLY_TOOLS: frozenset[str] = frozenset(
    name for name, spec in TOOL_SPECS.items() if spec.effect is ToolEffect.READ
)

#: Every other declared tool. A write or a delete changes the workspace, so it is
#: a proposal until a person agrees.
ACTING_TOOLS: frozenset[str] = frozenset(TOOL_SPECS) - READ_ONLY_TOOLS


@dataclass(frozen=True)
class Proposal:
    """An acting tool call waiting for the PM's decision."""

    id: int
    tool: str
    arguments: Mapping[str, Any] = field(default_factory=dict)


class ConsentGate:
    """Hold acting calls until they are approved, one proposal at a time."""

    def __init__(self) -> None:
        self._pending: dict[int, Proposal] = {}
        # Approvals hold the pending snapshot itself, not just its id: the
        # person consented to that exact (tool, arguments), and anything
        # else presented under the same id is a forgery, not the approved call.
        self._approved: dict[int, Proposal] = {}
        self._next_id = 1

    def request(self, tool: str, arguments: Mapping[str, Any] | None = None) -> Proposal:
        """Queue an acting call. Nothing is executed here."""
        if tool not in ACTING_TOOLS:
            raise ValueError(f"{tool} is read-only and does not need consent")
        # Deep-copy so later caller mutation of (nested) argument values
        # cannot rewrite the call the person is shown and approves.
        proposal = Proposal(id=self._next_id, tool=tool, arguments=deepcopy(dict(arguments or {})))
        self._next_id += 1
        self._pending[proposal.id] = proposal
        return proposal

    def pending(self) -> list[Proposal]:
        return list(self._pending.values())

    def approve(self, proposal: Proposal) -> None:
        pending = self._pending.get(proposal.id)
        if pending is None:
            raise ValueError(f"proposal {proposal.id} is not waiting for consent")
        if proposal != pending:
            # Refuse without consuming the genuine proposal: a forged
            # approval must not approve, replace, or drop the real call.
            raise ValueError(
                f"proposal {proposal.id} does not match the waiting proposal; "
                "approvals are bound to the exact tool and arguments shown"
            )
        del self._pending[proposal.id]
        self._approved[proposal.id] = pending

    def decline(self, proposal: Proposal) -> bool:
        """Drop a pending proposal. Returns whether it was still waiting."""
        if self._pending.get(proposal.id) != proposal:
            return False
        del self._pending[proposal.id]
        return True

    def execute(self, proposal: Proposal, action: Callable[[Mapping[str, Any]], T]) -> T:
        """Run an approved acting call exactly once."""
        if proposal.id in self._pending:
            raise ConsentRequired(
                f"{self._pending[proposal.id].tool} is waiting for consent; "
                "approve or decline it first"
            )
        approved = self._approved.get(proposal.id)
        if approved is None:
            raise ValueError(f"proposal {proposal.id} is not waiting for consent")
        if proposal != approved:
            # Refuse without consuming the approval: the genuine call can
            # still run, but this swapped one never does.
            raise ValueError(
                f"proposal {proposal.id} does not match the approved proposal; "
                "only the exact call that was approved may execute"
            )
        del self._approved[proposal.id]
        return action(approved.arguments)
