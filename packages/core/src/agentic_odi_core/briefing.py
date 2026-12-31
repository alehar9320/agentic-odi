"""What a scheduled run changed, as data a person can read and check.

Nothing here opens a store. ``build_briefing`` turns the records one run touched
into the few sentences shown before anyone opens a panel, and every sentence
carries the id and kind of the record behind it: a line without a record is not
a line. An empty night stays empty, so "nothing changed overnight" is a fact the
caller renders rather than a sentence invented here.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Literal

BriefingKind = Literal["added", "changed", "failed"]
BriefingItemKind = BriefingKind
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

    def to_dict(self) -> dict[str, Any]:
        return {
            "kind": self.kind,
            "text": self.text,
            "record_id": self.record_id,
            "record_kind": self.record_kind,
        }

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> BriefingItem:
        return cls(
            kind=data["kind"],
            text=data["text"],
            record_id=data["record_id"],
            record_kind=data["record_kind"],
        )

    @classmethod
    def try_from_dict(cls, data: Mapping[str, Any]) -> BriefingItem | None:
        kind = data.get("kind")
        text = data.get("text")
        record_id = data.get("record_id")
        record_kind = data.get("record_kind")
        if (
            not isinstance(kind, str)
            or not isinstance(text, str)
            or not isinstance(record_id, str)
            or not isinstance(record_kind, str)
        ):
            return None
        try:
            return cls(
                kind=kind,  # type: ignore[arg-type]
                text=text,
                record_id=record_id,
                record_kind=record_kind,
            )
        except ValueError:
            return None


@dataclass(frozen=True, slots=True)
class Briefing:
    """Every item one run produced, in the order the run found them."""

    run_id: str
    created_at: datetime
    items: tuple[BriefingItem, ...] = ()

    @property
    def is_empty(self) -> bool:
        return not self.items

    @property
    def has_items(self) -> bool:
        return len(self.items) > 0

    def to_dict(self) -> dict[str, Any]:
        return {
            "run_id": self.run_id,
            "created_at": self.created_at.isoformat(),
            "items": [item.to_dict() for item in self.items],
        }

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> Briefing:
        created_at = data["created_at"]
        if isinstance(created_at, str):
            created_at = datetime.fromisoformat(created_at)
        return cls(
            run_id=data["run_id"],
            created_at=created_at,
            items=tuple(BriefingItem.from_dict(item) for item in data.get("items", ())),
        )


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
class RunChange:
    """One change a run produced, already phrased as a briefing line."""

    kind: BriefingKind
    text: str
    record_id: str
    record_kind: str


@dataclass(frozen=True, slots=True)
class RunResult:
    """What a finished run reports: the records it touched, and its failure."""

    run_id: str
    created_at: datetime | None = None
    changes: tuple[RecordChange | RunChange, ...] = ()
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
    if not (result.run_id or "").strip():
        raise ValueError("a briefing belongs to one run: run_id is required")
    created_at = result.created_at or datetime.now(timezone.utc)
    items: list[BriefingItem] = []
    for change in result.changes:
        if isinstance(change, RecordChange):
            items.append(
                BriefingItem(
                    kind=change.kind,
                    text=_sentence(change),
                    record_id=change.record_id,
                    record_kind=change.record_kind,
                )
            )
        else:
            items.append(
                BriefingItem(
                    kind=change.kind,
                    text=change.text,
                    record_id=change.record_id,
                    record_kind=change.record_kind,
                )
            )
    if result.failure is not None:
        items.append(result.failure)
    return Briefing(run_id=result.run_id, created_at=created_at, items=tuple(items))


def changes_from_summary(summary: Sequence[Mapping[str, Any]] | None) -> tuple[RunChange, ...]:
    """Read structured changes a run recorded, if any."""
    if not summary:
        return ()
    changes: list[RunChange] = []
    for change in summary:
        if not isinstance(change, Mapping):
            continue
        item = BriefingItem.try_from_dict(change)
        if item is None:
            continue
        changes.append(
            RunChange(
                kind=item.kind,
                text=item.text,
                record_id=item.record_id,
                record_kind=item.record_kind,
            )
        )
    return tuple(changes)
