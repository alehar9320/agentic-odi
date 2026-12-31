"""What a scheduled run changed, as data a person can read and check.

Nothing here opens a store. ``build_briefing`` turns the records one run touched
into the few sentences shown before anyone opens a panel, and every sentence
carries the id and kind of the record behind it: a line without a record is not
a line. An empty night stays empty, so "nothing changed overnight" is a fact the
caller renders rather than a sentence invented here.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal, cast

BriefingKind = Literal["added", "changed", "failed"]
ChangeKind = Literal["added", "changed"]

_BRIEFING_KINDS: frozenset[str] = frozenset({"added", "changed", "failed"})


@dataclass(frozen=True, slots=True)
class BriefingItem:
    """One line of a briefing, tied to the record it points at."""

    kind: BriefingKind
    text: str
    record_id: str
    record_kind: str

    def __post_init__(self) -> None:
        if self.kind not in _BRIEFING_KINDS:
            raise ValueError(f"unknown briefing kind: {self.kind!r}")
        if not self.record_id.strip():
            raise ValueError("a briefing item must name the record it points at")
        if not self.record_kind.strip():
            raise ValueError("a briefing item must name the kind of record it points at")
        if not self.text.strip():
            raise ValueError("a briefing item must say what happened")
        if self.text.strip() == self.record_id.strip():
            raise ValueError("a briefing item's text must be words, not a raw id")

    def as_dict(self) -> dict[str, str]:
        """The item as the four fields a stored or returned line carries."""
        return {
            "kind": self.kind,
            "text": self.text,
            "record_id": self.record_id,
            "record_kind": self.record_kind,
        }


@dataclass(frozen=True, slots=True)
class Briefing:
    """Every item one run produced, in the order the run found them."""

    run_id: str
    created_at: datetime
    items: tuple[BriefingItem, ...] = ()

    @property
    def is_empty(self) -> bool:
        return not self.items

    def as_dict(self) -> dict[str, Any]:
        """The briefing as the shape a stored event or a read route carries."""
        return {
            "run_id": self.run_id,
            "created_at": self.created_at.isoformat(),
            "items": [item.as_dict() for item in self.items],
        }


@dataclass(frozen=True, slots=True)
class RecordChange:
    """A record a run added or changed, with the human words for it."""

    kind: ChangeKind
    record_id: str
    record_kind: str
    subject: str

    def __post_init__(self) -> None:
        if self.kind not in ("added", "changed"):
            raise ValueError(f"a change is added or changed, not {self.kind!r}")
        if not self.record_id.strip():
            raise ValueError("a change must name the record it touched")
        if not self.record_kind.strip():
            raise ValueError("a change must name the kind of record it touched")
        if not self.subject.strip():
            raise ValueError("a change must carry the words for what changed")
        if self.subject.strip() == self.record_id.strip():
            raise ValueError("a change's subject is words, not a raw id")


@dataclass(frozen=True, slots=True)
class RunResult:
    """What a finished run reports: the records it touched, and its failure."""

    run_id: str
    created_at: datetime
    changes: tuple[RecordChange, ...] = ()
    failure: BriefingItem | None = None

    def __post_init__(self) -> None:
        if self.failure is not None:
            if self.failure.kind != "failed":
                raise ValueError(
                    f"a run failure item must have kind 'failed', not {self.failure.kind!r}"
                )
            if self.failure.record_kind != "scheduled_work":
                raise ValueError(
                    "a run failure item must point at 'scheduled_work', "
                    f"not {self.failure.record_kind!r}"
                )


def _sentence(change: RecordChange) -> str:
    noun = change.record_kind.replace("_", " ")
    if change.kind == "added":
        return f"New {noun}: {change.subject}"
    return f"Changed {noun}: {change.subject}"


def build_briefing(result: RunResult) -> Briefing:
    """Build the briefing for one run; no records means no items."""
    if not result.run_id.strip():
        raise ValueError("a briefing belongs to one run")
    items: list[BriefingItem] = [
        BriefingItem(
            kind=change.kind,
            text=_sentence(change),
            record_id=change.record_id,
            record_kind=change.record_kind,
        )
        for change in result.changes
    ]
    if result.failure is not None:
        items.append(result.failure)
    return Briefing(run_id=result.run_id, created_at=result.created_at, items=tuple(items))


def briefing_from_dict(payload: Mapping[str, Any]) -> Briefing:
    """Rebuild a stored briefing from the payload its event carried."""
    items = tuple(
        BriefingItem(
            # The event payload is untrusted data; the constructor re-checks the
            # kind against the three moves and refuses anything else.
            kind=cast(BriefingKind, str(item["kind"])),
            text=str(item["text"]),
            record_id=str(item["record_id"]),
            record_kind=str(item["record_kind"]),
        )
        for item in payload.get("items", ())
    )
    return Briefing(
        run_id=str(payload["run_id"]),
        created_at=datetime.fromisoformat(str(payload["created_at"])),
        items=items,
    )
