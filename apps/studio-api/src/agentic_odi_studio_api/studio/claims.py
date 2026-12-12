"""The claim contract: every declarative sentence carries evidence or says so.

A declarative sentence ends with ``[[ev:<id>]]``, ``[[ev:<id>,<id>]]`` (at most
three records), or ``[[hypothesis]]`` when no record supports it. Questions,
imperatives, headings, and code are exempt, and a marker inside code stays
literal.

This module is the one parser. The sidecar validates a marker against the
evidence the turn actually received, persists the result beside the turn, and
the Studio renders the labels this returns — so a chip always names a record,
never the tool that happened to run.
"""

from __future__ import annotations

import json
import logging
import re
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from typing import Any, Literal

log = logging.getLogger(__name__)

ClaimStatus = Literal["cited", "hypothesis", "uncited"]

#: One sentence may rest on a few records, never on a pile of them.
MAX_EVIDENCE_PER_CLAIM = 3

#: Why a cited claim was downgraded. Stable, so the client can explain it.
UNKNOWN_EVIDENCE_ID = "unknown_evidence_id"

#: A sentence named more records than it may carry; the first three stand.
TOO_MANY_EVIDENCE_IDS = "too_many_evidence_ids"

#: Tools whose arguments or results name a record the reply may cite.
EVIDENCE_TOOLS: frozenset[str] = frozenset(
    {"list_evidence", "get_evidence", "add_evidence", "promote_evidence"}
)

_MARKER_RE = re.compile(r"\[\[(ev|hypothesis)(?::([^\]]*))?\]\]", re.IGNORECASE)
_LIST_PREFIX = re.compile(r"^\s*(?:[-*+]|\d+[.)])\s+")
_HEADING_PREFIX = re.compile(r"^\s*#{1,6}\s+")

#: A period after one of these is punctuation inside the word, not a sentence end.
#: Every entry is a word after which a period does not end a sentence. A wrongly-added
#: entry merges two claims, which is worse than splitting one.
_ABBREVIATIONS: frozenset[str] = frozenset(
    {
        "ag",
        "al",
        "approx",
        "assn",
        "bv",
        "co",
        "corp",
        "dept",
        "dr",
        "e.g",
        "esq",
        "etc",
        "fig",
        "gmbh",
        "i.e",
        "inc",
        "jr",
        "llc",
        "ltd",
        "mr",
        "mrs",
        "ms",
        "no",
        "plc",
        "prof",
        "pty",
        "sa",
        "sr",
        "st",
        "univ",
        "vs",
    }
)

#: A sentence that starts with one of these asks for an action, not a fact.
_IMPERATIVE_VERBS: frozenset[str] = frozenset(
    {
        "add",
        "ask",
        "capture",
        "check",
        "choose",
        "click",
        "compare",
        "confirm",
        "connect",
        "copy",
        "create",
        "delete",
        "edit",
        "focus",
        "follow",
        "label",
        "link",
        "mark",
        "note",
        "open",
        "pick",
        "press",
        "rate",
        "read",
        "record",
        "review",
        "run",
        "save",
        "search",
        "select",
        "sort",
        "start",
        "stop",
        "tag",
        "tell",
        "try",
        "type",
        "use",
        "verify",
        "write",
    }
)

#: An opener that is also a noun ("record", "run", "review") looks like an
#: instruction, but only is one when the sentence carries no finite verb. A
#: declarative reads "<noun> <finite verb>" ("Review latency is …"); an
#: instruction reads "<verb> <object>" ("Check the invoice …"). The finite
#: verbs are the auxiliaries and modals plus the common irregular past forms
#: and the regular ``-ed`` ending, checked across the first six words.
_IMPERATIVE_OPENERS = re.compile(
    r"^(?:" + "|".join(sorted(_IMPERATIVE_VERBS)) + r")\b", re.IGNORECASE
)
_DECLARATIVE_CONTINUATION = re.compile(
    r"\b(?:"
    r"is|are|was|were|am|be|been|being|"
    r"has|have|had|do|does|did|"
    r"will|would|shall|should|can|could|may|might|must|"
    r"fell|felt|found|gave|goes|went|grown|grew|ran|rise|rose|"
    r"saw|seen|sent|took|taken|came|come|made|said|told|"
    r"thought|brought|bought|caught|taught|kept|left|lost|met|"
    r"paid|put|read|sold|spent|stood|understood|won|wrote|written|"
    r"[a-z]{4,}ed"
    r")\b",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class EvidenceSnapshot:
    """The label stored with a claim, so a later delete leaves a name, not a hole."""

    id: str
    name: str
    source_name: str

    def to_dict(self) -> dict[str, str]:
        return {"id": self.id, "name": self.name, "source_name": self.source_name}


@dataclass(frozen=True)
class Claim:
    """One declarative sentence, and what stands behind it."""

    index: int
    text: str
    status: ClaimStatus
    evidence: tuple[EvidenceSnapshot, ...] = ()
    reason: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "index": self.index,
            "text": self.text,
            "status": self.status,
            "evidence": [snapshot.to_dict() for snapshot in self.evidence],
            "reason": self.reason,
        }


def _fence_spans(text: str) -> list[tuple[int, int]]:
    """(start, stop) spans of triple-backtick/tilde fenced blocks, delimiters included.

    An unterminated fence runs to EOF, matching ``_mask_code``'s masking.
    """
    spans: list[tuple[int, int]] = []
    index = 0
    while index < len(text):
        marker = text[index : index + 3]
        if marker in ("```", "~~~"):
            end = text.find(marker, index + 3)
            stop = len(text) if end == -1 else end + 3
            spans.append((index, stop))
            index = stop
            continue
        index += 1
    return spans


def _mask_code(text: str) -> str:
    """Blank out code spans, keeping every offset and newline in place.

    Markers inside code are literal, and a terminator inside code is not a
    sentence end. Masking keeps indices aligned with the original text.
    """
    chars = list(text)
    index = 0
    length = len(text)
    while index < length:
        if text.startswith(("```", "~~~"), index):
            marker = text[index : index + 3]
            end = text.find(marker, index + 3)
            stop = length if end == -1 else end + 3
            for position in range(index, stop):
                if chars[position] != "\n":
                    chars[position] = " "
            index = stop
            continue
        if text[index] == "`":
            line_end = text.find("\n", index)
            limit = length if line_end == -1 else line_end
            end = text.find("`", index + 1, limit)
            stop = limit if end == -1 else end + 1
            for position in range(index, stop):
                if chars[position] != "\n":
                    chars[position] = " "
            index = stop
            continue
        index += 1
    return "".join(chars)


def _last_word(text: str) -> str:
    match = re.search(r"([A-Za-z][A-Za-z.]*)\.$", text.strip())
    return match.group(1).lower() if match else ""


def _sentences(line: str, masked: str) -> list[str]:
    """Split one prose line into sentences, ignoring terminators inside code."""
    sentences: list[str] = []
    start = 0
    index = 0
    length = len(line)
    while index < length:
        if masked[index] not in ".!?":
            index += 1
            continue
        end = index + 1
        while end < length and line[end] in "\"')]}”’":
            end += 1
        # A marker follows the terminator it annotates, so it belongs to this
        # sentence rather than to a marker-only fragment of its own.
        scan = end
        while True:
            probe = scan
            while probe < length and line[probe].isspace():
                probe += 1
            marker = _MARKER_RE.match(line, probe)
            if marker is None:
                break
            scan = marker.end()
            end = scan
        if end < length and not line[end].isspace():
            index += 1
            continue
        candidate = line[start:end].strip()
        if masked[index] == "." and _last_word(line[start : index + 1]) in _ABBREVIATIONS:
            index += 1
            continue
        if candidate:
            sentences.append(candidate)
        start = end
        index = end
    tail = line[start:].strip()
    if tail:
        sentences.append(tail)
    return sentences


def _strip_markers(text: str) -> tuple[str, list[tuple[str, tuple[str, ...]]]]:
    """Remove markers from the display text and report what they asked for."""
    masked = _mask_code(text)
    markers: list[tuple[str, tuple[str, ...]]] = []
    spans: list[tuple[int, int]] = []
    for match in _MARKER_RE.finditer(masked):
        start, end = match.span()
        found = _MARKER_RE.match(text[start:end])
        if found is None:  # pragma: no cover - masked and original agree
            continue
        kind = found.group(1).lower()
        if kind == "hypothesis":
            markers.append(("hypothesis", ()))
        else:
            ids = tuple(
                value.strip() for value in (found.group(2) or "").split(",") if value.strip()
            )
            markers.append(("ev", ids))
        spans.append((start, end))
    for start, end in reversed(spans):
        text = text[:start] + text[end:]
    return " ".join(text.split()).strip(), markers


def _is_exempt(text: str) -> bool:
    """Questions and instructions make no claim, so they carry no marker.

    A declarative that merely opens with a verb that is also a noun is not an
    instruction: it makes a claim and must carry a marker like any other.
    """
    if not text:
        return True
    if text.endswith("?"):
        return True
    if not _IMPERATIVE_OPENERS.match(text):
        return False
    head = " ".join(text.split()[:6])
    return _DECLARATIVE_CONTINUATION.search(head) is None


def _records(value: Any) -> Iterable[dict[str, Any]]:
    """Yield evidence-shaped records from a tool result, at any nesting."""
    if isinstance(value, list):
        for item in value:
            yield from _records(item)
        return
    if not isinstance(value, dict):
        return
    if "result" in value:
        yield from _records(value["result"])
        return
    if "evidence" in value and isinstance(value["evidence"], (dict, list)):
        yield from _records(value["evidence"])
        return
    if isinstance(value.get("id"), str):
        yield value


def _snapshot_from_record(record: dict[str, Any]) -> EvidenceSnapshot | None:
    identifier = record.get("id")
    if not isinstance(identifier, str) or not identifier:
        return None
    name = record.get("name")
    source_name = record.get("source_name")
    return EvidenceSnapshot(
        id=identifier,
        name=name if isinstance(name, str) and name.strip() else identifier,
        source_name=source_name if isinstance(source_name, str) else "",
    )


@dataclass
class EvidenceIndex:
    """The ids a turn actually received, with the labels that came with them.

    A resolver lets the local backend accept an id from its own store, so a
    citation is validated against a record even when no tool returned it.
    """

    resolver: Callable[[str], EvidenceSnapshot | None] | None = None
    snapshots: dict[str, EvidenceSnapshot] = field(default_factory=dict)

    def remember(self, snapshot: EvidenceSnapshot) -> None:
        self.snapshots.setdefault(snapshot.id, snapshot)

    def ingest(
        self,
        tool_name: str,
        arguments: dict[str, Any] | None = None,
        result_text: str | None = None,
    ) -> None:
        """Collect the ids one evidence tool call used or returned."""
        if tool_name not in EVIDENCE_TOOLS:
            return
        # The result carries the record's label; the arguments only carry an id.
        # Reading the result first keeps the better snapshot.
        if result_text:
            try:
                payload = json.loads(result_text)
            except (TypeError, ValueError):
                payload = None
            if payload is not None:
                for record in _records(payload):
                    snapshot = _snapshot_from_record(record)
                    if snapshot is not None:
                        self.remember(snapshot)
        if arguments:
            for key in ("evidence_id", "id"):
                value = arguments.get(key)
                if isinstance(value, str) and value.strip():
                    self.remember(EvidenceSnapshot(value.strip(), value.strip(), ""))
            raw_ids = arguments.get("evidence_ids")
            if isinstance(raw_ids, list):
                for value in raw_ids:
                    if isinstance(value, str) and value.strip():
                        self.remember(EvidenceSnapshot(value.strip(), value.strip(), ""))

    def resolve(self, evidence_id: str) -> EvidenceSnapshot | None:
        known = self.snapshots.get(evidence_id)
        if known is not None:
            return known
        if self.resolver is not None:
            try:
                return self.resolver(evidence_id)
            except Exception as exc:  # noqa: BLE001 - a resolver is optional context
                log.warning(
                    "evidence resolver failed (evidence_id=%s, error=%s)",
                    evidence_id,
                    type(exc).__name__,
                )
                return None
        return None


def split_claims(text: str, index: EvidenceIndex | None = None) -> list[Claim]:
    """Every declarative sentence in a reply, with its status and evidence.

    Without an index the markers are taken at face value; with one every cited id
    must have reached the turn, and an unknown id becomes an uncited claim.
    """
    claims: list[Claim] = []
    if not text.strip():
        return claims

    masked = _mask_code(text)
    fence_spans = _fence_spans(text)
    offset = 0
    for line in text.split("\n"):
        line_start = offset
        offset += len(line) + 1
        stripped = line.strip()
        if any(
            start <= line_start + len(line) and stop > line_start for start, stop in fence_spans
        ):
            continue
        if not stripped:
            continue
        if _HEADING_PREFIX.match(line):
            continue

        masked_line = masked[line_start : line_start + len(line)]
        if _LIST_PREFIX.match(line):
            body = _LIST_PREFIX.sub("", line, count=1)
            masked_body = masked_line[len(line) - len(body) :]
            units = _sentences(body, masked_body) or [body]
        else:
            body = line
            masked_body_end = len(masked_line)
            units = _sentences(body, masked_line[masked_body_end - len(body) :])

        for unit in units:
            display, markers = _strip_markers(unit)
            if not display:
                continue
            hypothesis = any(kind == "hypothesis" for kind, _ in markers)
            evidence_ids = [
                evidence_id for kind, ids in markers if kind == "ev" for evidence_id in ids
            ]
            status: ClaimStatus
            evidence: tuple[EvidenceSnapshot, ...] = ()
            reason: str | None = None

            if hypothesis:
                status = "hypothesis"
            elif evidence_ids:
                unique_ids = list(dict.fromkeys(evidence_ids))
                overflow = len(unique_ids) > MAX_EVIDENCE_PER_CLAIM
                resolved: list[EvidenceSnapshot] = []
                unknown = False
                for evidence_id in unique_ids[:MAX_EVIDENCE_PER_CLAIM]:
                    snapshot = index.resolve(evidence_id) if index is not None else None
                    if snapshot is None:
                        if index is None:
                            snapshot = EvidenceSnapshot(evidence_id, evidence_id, "")
                        else:
                            unknown = True
                            break
                    resolved.append(snapshot)
                if unknown:
                    status = "uncited"
                    reason = UNKNOWN_EVIDENCE_ID
                else:
                    status = "cited"
                    evidence = tuple(resolved)
                    if overflow:
                        reason = TOO_MANY_EVIDENCE_IDS
            else:
                if _is_exempt(display):
                    continue
                status = "uncited"

            claims.append(
                Claim(
                    index=len(claims),
                    text=display,
                    status=status,
                    evidence=evidence,
                    reason=reason,
                )
            )
    return claims


__all__ = [
    "EVIDENCE_TOOLS",
    "MAX_EVIDENCE_PER_CLAIM",
    "UNKNOWN_EVIDENCE_ID",
    "TOO_MANY_EVIDENCE_IDS",
    "Claim",
    "ClaimStatus",
    "EvidenceIndex",
    "EvidenceSnapshot",
    "split_claims",
]
