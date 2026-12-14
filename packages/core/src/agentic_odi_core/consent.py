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

:func:`consent_class` names that effect as a :class:`ConsentClass` (``read``,
``write``, ``destructive``), and :func:`needs_approval` turns a tool, its
arguments and a :class:`ConsentMode` into a :class:`ConsentDecision`. A tool
the contract does not know is a write, so an unclassified name asks before it
acts. The gate asks the same function, so one place decides.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from enum import Enum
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


class ConsentClass(str, Enum):
    """How much a tool call may change, derived from the contract (#554)."""

    READ = "read"
    WRITE = "write"
    DESTRUCTIVE = "destructive"


class ConsentMode(str, Enum):
    """When approval is asked: never, for writes and above, or for anything."""

    OFF = "off"
    WRITES = "writes"
    ALL = "all"


def consent_class(tool: str) -> ConsentClass:
    """The consent class of a tool, from its declared effect — never its name.

    An unclassified tool is a write: default-deny is the only safe
    direction for a name the contract does not know.
    """
    spec = TOOL_SPECS.get(tool)
    if spec is None:
        return ConsentClass.WRITE
    return ConsentClass(spec.effect.value)


@dataclass(frozen=True)
class ConsentDecision:
    """Whether one tool call may run under one consent mode."""

    tool: str
    consent_class: ConsentClass
    mode: ConsentMode
    needs_approval: bool


def needs_approval(
    tool: str,
    arguments: Mapping[str, Any] | None = None,
    mode: ConsentMode = ConsentMode.WRITES,
) -> ConsentDecision:
    """Decide one call: reads run, writes ask, ``ALL`` asks for reads too.

    ``arguments`` is accepted so callers pass the whole call; the decision
    currently depends only on the tool's declared class.
    """
    cls = consent_class(tool)
    if mode is ConsentMode.OFF:
        required = False
    elif mode is ConsentMode.ALL:
        required = True
    else:  # WRITES: reads pass, writes and destructives ask
        required = cls is not ConsentClass.READ
    return ConsentDecision(tool=tool, consent_class=cls, mode=mode, needs_approval=required)


@dataclass(frozen=True)
class Proposal:
    """An acting tool call waiting for the PM's decision."""

    id: int
    tool: str
    arguments: Mapping[str, Any] = field(default_factory=dict)


class ConsentGate:
    """Hold acting calls until they are approved, one proposal at a time."""

    def __init__(self, mode: ConsentMode = ConsentMode.WRITES) -> None:
        #: The gate asks about every call ``needs_approval`` says needs it, so a
        #: caller that already holds blanket consent can construct it with
        #: :attr:`ConsentMode.OFF`, and one that wants reads approved too uses
        #: :attr:`ConsentMode.ALL`.
        self.mode = mode
        self._pending: dict[int, Proposal] = {}
        self._approved: set[int] = set()
        self._next_id = 1

    def request(self, tool: str, arguments: Mapping[str, Any] | None = None) -> Proposal:
        """Queue an acting call. Nothing is executed here."""
        decision = needs_approval(tool, arguments, self.mode)
        if not decision.needs_approval:
            raise ValueError(
                f"{tool} is {decision.consent_class.value} and needs no consent "
                f"under the {self.mode.value} mode"
            )
        proposal = Proposal(id=self._next_id, tool=tool, arguments=dict(arguments or {}))
        self._next_id += 1
        self._pending[proposal.id] = proposal
        return proposal

    def pending(self) -> list[Proposal]:
        return list(self._pending.values())

    def approve(self, proposal: Proposal) -> None:
        if self._pending.pop(proposal.id, None) is None:
            raise ValueError(f"proposal {proposal.id} is not waiting for consent")
        self._approved.add(proposal.id)

    def decline(self, proposal: Proposal) -> bool:
        """Drop a pending proposal. Returns whether it was still waiting."""
        return self._pending.pop(proposal.id, None) is not None

    def execute(self, proposal: Proposal, action: Callable[[Mapping[str, Any]], T]) -> T:
        """Run an approved acting call exactly once."""
        if proposal.id in self._pending:
            raise ConsentRequired(
                f"{proposal.tool} is waiting for consent; approve or decline it first"
            )
        if proposal.id not in self._approved:
            raise ValueError(f"proposal {proposal.id} is not waiting for consent")
        self._approved.discard(proposal.id)
        return action(proposal.arguments)
