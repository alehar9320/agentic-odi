"""The morning briefing: what a finished run changed, each line a record.

A briefing is data, never prose. Every item names the record it points at, so a
rendered line can open the thing it describes, and an item without a record is
not an item. ``build_briefing`` is the one place a run's raw result becomes that
data, so an empty night says "nothing changed" instead of inventing a line.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

#: The three things a briefing line can say happened. Anything else is not a
#: briefing item, because the product only knows these three moves.
BRIEFING_KINDS: tuple[str, ...] = ("added", "changed", "failed")

#: A line is one short sentence, not a paragraph; the banner stays readable.
MAX_TEXT_LENGTH = 200


@dataclass(frozen=True)
class BriefingItem:
    """One line of a briefing, always pointing at the record behind it.

    ``text`` is a short sentence in the product's words, never a raw id; the id
    travels separately in ``record_id`` with the kind of record in
    ``record_kind``, so a surface can open exactly what the line names.
    """

    kind: str
    text: str
    record_id: str
    record_kind: str

    def __post_init__(self) -> None:
        if self.kind not in BRIEFING_KINDS:
            raise ValueError(f"kind must be one of {BRIEFING_KINDS}, got {self.kind!r}")
        text = (self.text or "").strip()
        if not text:
            raise ValueError("a briefing item must say something")
        if len(text) > MAX_TEXT_LENGTH:
            raise ValueError(f"a briefing line must be at most {MAX_TEXT_LENGTH} characters")
        if not self.record_id.strip():
            raise ValueError("a briefing item must name the record it points at")
        if not self.record_kind.strip():
            raise ValueError("a briefing item must name the kind of record it points at")
        if text == self.record_id:
            raise ValueError("a briefing line is prose, not a raw record id")
        # Normalise so an item built with padded whitespace compares equal.
        object.__setattr__(self, "text", text)

    def as_dict(self) -> dict[str, str]:
        """The item as the four fields a read route returns."""
        return {
            "kind": self.kind,
            "text": self.text,
            "record_id": self.record_id,
            "record_kind": self.record_kind,
        }


@dataclass(frozen=True)
class Briefing:
    """One run's briefing: an ordered set of lines, or none at all.

    Zero items is a real answer — the honest "nothing changed overnight" — and
    never a reason to invent a line.
    """

    run_id: str
    created_at: str
    items: tuple[BriefingItem, ...] = field(default_factory=tuple)

    def __post_init__(self) -> None:
        #: A caller may hand a list; the record keeps the order it was given and
        #: stores it immutably so a briefing cannot be edited in place.
        object.__setattr__(self, "items", tuple(self.items))

    def as_dict(self) -> dict[str, Any]:
        """The briefing as the shape a read route returns."""
        return {
            "run_id": self.run_id,
            "created_at": self.created_at,
            "items": [item.as_dict() for item in self.items],
        }


def _item_from_change(change: Any) -> BriefingItem | None:
    """One change as a briefing item, or None when it cannot point at a record.

    A change without a record id, a record kind, a known move, or a sentence is
    dropped rather than dressed up: a line the store cannot back is not a line.
    """
    if not isinstance(change, Mapping):
        return None
    kind = str(change.get("kind") or "").strip()
    text = str(change.get("text") or "").strip()
    record_id = str(change.get("record_id") or "").strip()
    record_kind = str(change.get("record_kind") or "").strip()
    if kind not in BRIEFING_KINDS or not text or not record_id or not record_kind:
        return None
    try:
        return BriefingItem(kind=kind, text=text, record_id=record_id, record_kind=record_kind)
    except ValueError:
        return None


def build_briefing(run_result: Mapping[str, Any] | None) -> Briefing:
    """Turn one finished run's result into a briefing.

    ``run_result`` carries the run id and the changes the run found. A change
    that cannot point at a record is dropped, and a run that found nothing
    yields a briefing with zero items — the empty night said honestly.
    """
    result = run_result or {}
    run_id = str(result.get("run_id") or "")
    created_at = str(result.get("created_at") or datetime.now(timezone.utc).isoformat())
    changes = result.get("changes") or []
    items: list[BriefingItem] = []
    for change in changes:
        item = _item_from_change(change)
        if item is not None:
            items.append(item)
    return Briefing(run_id=run_id, created_at=created_at, items=tuple(items))


def briefing_from_dict(payload: Mapping[str, Any]) -> Briefing:
    """Rebuild a stored briefing from the payload an event carried."""
    items = tuple(
        BriefingItem(
            kind=str(item.get("kind", "")),
            text=str(item.get("text", "")),
            record_id=str(item.get("record_id", "")),
            record_kind=str(item.get("record_kind", "")),
        )
        for item in payload.get("items", [])
    )
    return Briefing(
        run_id=str(payload.get("run_id", "")),
        created_at=str(payload.get("created_at", "")),
        items=items,
    )
