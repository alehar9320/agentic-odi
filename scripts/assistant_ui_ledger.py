"""Load, validate, tally, and render the assistant-ui capability ledger.

Each assistant-ui capability lives in its own JSON file under
``docs/assistant-ui-ledger/<slug>.json`` so concurrent PRs touching different
capabilities never collide on a shared markdown table or generated count block.

Run it locally with::

    uv run python scripts/assistant_ui_ledger.py --score       # print the live tally
    uv run python scripts/assistant_ui_ledger.py --render      # print the full markdown ledger
    uv run python scripts/assistant_ui_ledger.py --projection  # print the Living Studio table
    uv run python scripts/assistant_ui_ledger.py --check       # validate all entries
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LEDGER_DIR_REL = "docs/assistant-ui-ledger"
STATUSES = ("Adopted", "Partial", "Planned", "Decision", "Rejected")
STATUS_SET = frozenset(STATUSES)
CITATION_RE = re.compile(r"#(\d+)")
PRIMITIVE_SOURCE_GLOB = "apps/studio/src/**/*.ts*"

# Ordered sections of the rendered ledger: (group_slug, heading, intro_prose).
GROUPS: tuple[tuple[str, str, str], ...] = (
    (
        "runtime-store-and-adapters",
        "Runtime, store, and adapters",
        "The external store is the whole bridge. Every capability below is switched on\n"
        "by the presence of one handler.",
    ),
    ("thread", "Thread", ""),
    ("message-and-parts", "Message and parts", ""),
    (
        "markdown-rendering",
        "Markdown rendering",
        "The Studio renders prose through `@assistant-ui/react-markdown`. `MarkdownTextPrimitive`\n"
        "renders the transcript's prose and reasoning parts with `mdPrimitiveComponents`\n"
        "(`memoizeMarkdownComponents`, `useIsMarkdownCodeBlock`, and the vendored `CodeHeader`),\n"
        "while the shared `mdComponents` map in `apps/studio/src/components/chat/Markdown.tsx`\n"
        "serves standalone `Markdown({ source })` callers and `ClaimText` keeps its own block\n"
        "renderer so claim chips stay in place. The hand-written parser was deleted in #394.",
    ),
    (
        "copy-in-elements",
        "Copy-in Elements",
        "The library ships roughly 151 copy-in Elements — shadcn and Tailwind components over\n"
        "the primitives (`markdown-text`, `thread`, `composer`, `attachment`, `tool-fallback`, and\n"
        "the rest). Copying one in is a `src/vendor/` decision under `docs/architecture/vendor.md`,\n"
        "so a page that audits the library must say which were considered. The honest default for\n"
        "an unexamined element is *Decision* with a named vendor question, not silence; an element\n"
        "that was looked at and declined is *Rejected* with the reason.",
    ),
    (
        "templates",
        "Templates",
        "The library ships templates (`default`, `minimal`, `cloud`, `cloud-clerk`, `cloud-harness`,\n"
        "`langchain`, `mcp`, `eve`, `nuxt`, `vscode`) and more. Some are clearly irrelevant — the\n"
        "cloud runtimes are already rejected — and some are not, notably the `default` thread layout.\n"
        "Right now they are not declined; they are unmentioned, and a page that audits the library\n"
        "must not leave them so.",
    ),
    ("composer", "Composer", ""),
    ("action-bar", "Action bar", ""),
    ("branch-picker", "Branch picker", ""),
    ("attachments", "Attachments", ""),
    (
        "thread-list",
        "Thread list",
        "The whole group exists in the sidecar already (`conversations` with `head_id`);\n"
        "only the surface is missing.",
    ),
    ("queue", "Queue", ""),
    ("reasoning-and-work", "Reasoning and work", ""),
    ("selection-and-quote", "Selection and quote", ""),
    ("errors-and-honesty", "Errors and honesty", ""),
    ("assistant-modal", "Assistant modal", ""),
    ("state-hooks-and-utilities", "State hooks and utilities", ""),
    ("model-context", 'Model context — "the assistant sees the app"', ""),
    ("tools-and-toolkits", "Tools and toolkits", ""),
    ("generative-ui-and-mcp-apps", "Generative UI and MCP Apps", ""),
    ("observability", "Observability", ""),
)

GROUP_SLUGS = frozenset(slug for slug, _, _ in GROUPS)
GROUP_ORDER = {slug: index for index, (slug, _, _) in enumerate(GROUPS)}


@dataclass(frozen=True)
class LedgerEntry:
    """One assistant-ui capability record loaded from ``docs/assistant-ui-ledger/<slug>.json``."""

    slug: str
    capability: str
    group: str
    status: str
    file: str | None
    delivered: str | None
    notes: str


def ledger_dir(root: Path = ROOT) -> Path:
    """Directory holding per-capability JSON files."""
    return root / LEDGER_DIR_REL


def parse_entry(path: Path) -> LedgerEntry:
    """Parse one capability JSON file into a :class:`LedgerEntry`."""
    raw = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(raw, dict):
        raise ValueError(f"{path.name}: expected a JSON object")

    def _req_str(key: str) -> str:
        val = raw.get(key)
        if not isinstance(val, str) or not val.strip():
            raise ValueError(f"{path.name}: {key!r} must be a non-empty string")
        return val.strip()

    def _opt_str(key: str) -> str | None:
        val = raw.get(key)
        if val is None:
            return None
        if not isinstance(val, str) or not val.strip():
            raise ValueError(f"{path.name}: {key!r} must be a non-empty string or null")
        return val.strip()

    return LedgerEntry(
        slug=path.stem,
        capability=_req_str("capability"),
        group=_req_str("group"),
        status=_req_str("status"),
        file=_opt_str("file"),
        delivered=_opt_str("delivered"),
        notes=_req_str("notes"),
    )


def load_entries(root: Path = ROOT) -> tuple[list[LedgerEntry], list[str]]:
    """Load all capability JSON files under ``docs/assistant-ui-ledger/``."""
    directory = ledger_dir(root)
    if not directory.is_dir():
        return [], []
    entries: list[LedgerEntry] = []
    errors: list[str] = []
    for path in sorted(directory.glob("*.json")):
        try:
            entries.append(parse_entry(path))
        except (OSError, json.JSONDecodeError, ValueError) as exc:
            errors.append(f"invalid ledger file {path.name}: {exc}")
    return entries, errors


def _sorted_entries(entries: Sequence[LedgerEntry]) -> list[LedgerEntry]:
    """Sort entries by canonical group order, then case-insensitively by capability."""
    return sorted(
        entries,
        key=lambda e: (
            GROUP_ORDER.get(e.group, len(GROUPS)),
            e.capability.strip("`").lower(),
            e.slug,
        ),
    )


def tallies(entries: Sequence[LedgerEntry]) -> dict[str, int]:
    """Compute status counts and summary totals from loaded entries."""
    counts = {status: 0 for status in STATUSES}
    for entry in entries:
        if entry.status in counts:
            counts[entry.status] += 1
    total = sum(counts.values())
    counts["Total"] = total
    counts["Usable"] = counts["Adopted"] + counts["Partial"]
    return counts


def render_count_markdown(entries: Sequence[LedgerEntry]) -> str:
    """Render the ``## The count`` table and summary sentence."""
    counts = tallies(entries)
    return (
        "## The count\n"
        "\n"
        "| Status | Rows |\n"
        "|---|---|\n"
        f"| Adopted | {counts['Adopted']} |\n"
        f"| Partial | {counts['Partial']} |\n"
        f"| Planned | {counts['Planned']} |\n"
        f"| Decision | {counts['Decision']} |\n"
        f"| Rejected | {counts['Rejected']} |\n"
        f"| Total | {counts['Total']} |\n"
        "\n"
        f"Read it as: **{counts['Usable']}** of the library's {counts['Total']} relevant capabilities already deliver\n"
        "something a person can use, "
        f"**{counts['Planned']}** more are carried by open issues, **{counts['Decision']}** rows\n"
        "wait on a named decision, and "
        f"**{counts['Rejected']}** are rejected with a reason. Every row is\n"
        "accounted for — that is the whole point of the page."
    )


def _cell(text: str) -> str:
    """Make one ledger field safe for a markdown table cell.

    A literal ``|`` would forge extra columns and a newline would forge
    extra rows/headings in the published page, so pipes are escaped and
    line breaks collapse to spaces. Legitimate single-line cells (every
    shipped entry) are byte-identical after this.
    """
    return text.replace("\r\n", " ").replace("\r", " ").replace("\n", " ").replace("|", "\\|")


def _format_file_cell(file_path: str | None) -> str:
    return f"`{_cell(file_path)}`" if file_path else "—"


def _format_delivered_cell(delivered: str | None) -> str:
    return _cell(delivered) if delivered else "—"


def render_ledger_markdown(entries: Sequence[LedgerEntry]) -> str:
    """Render all grouped capability tables plus ``## The count``."""
    by_group: dict[str, list[LedgerEntry]] = {slug: [] for slug, _, _ in GROUPS}
    for entry in _sorted_entries(entries):
        by_group.setdefault(entry.group, []).append(entry)

    sections: list[str] = []
    for slug, heading, intro in GROUPS:
        group_entries = by_group.get(slug, [])
        if not group_entries:
            continue
        parts = [f"## {heading}"]
        if intro:
            parts.append(intro)
        table_lines = [
            "| Capability | Status | File | Delivered | Where / why |",
            "|---|---|---|---|---|",
        ]
        for entry in group_entries:
            table_lines.append(
                f"| {_cell(entry.capability)} | {_cell(entry.status)} | {_format_file_cell(entry.file)} "
                f"| {_format_delivered_cell(entry.delivered)} | {_cell(entry.notes)} |"
            )
        parts.append("\n".join(table_lines))
        sections.append("\n\n".join(parts))

    sections.append(render_count_markdown(entries))
    return "\n\n".join(sections) + "\n"


def render_projection_markdown(entries: Sequence[LedgerEntry]) -> str:
    """Render the Living Studio projection table (Adopted + Partial entries)."""
    lines = [
        "| Capability | Status | What it means here | Delivered |",
        "|---|---|---|---|",
    ]
    for entry in _sorted_entries(entries):
        if entry.status in {"Adopted", "Partial"}:
            lines.append(
                f"| {_cell(entry.capability)} | {_cell(entry.status)} | {_cell(entry.notes)} "
                f"| {_format_delivered_cell(entry.delivered)} |"
            )
    return "\n".join(lines)


def _primitive_tokens(capability: str) -> list[str]:
    """Literal primitive names a ledger entry is about."""
    tokens: list[str] = []
    for part in capability.split(" / "):
        token = part.strip().strip("`").rstrip(")").strip()
        if not token:
            continue
        if (
            "Primitive" in token
            or ("." in token and not token.startswith("."))
            or token.startswith("unstable_")
        ):
            tokens.append(token)
    return tokens


def planned_entries_cite_installed_primitives(
    entries: Sequence[LedgerEntry], root: Path = ROOT
) -> list[str]:
    """A *Planned* entry may not name a primitive the code already imports."""
    files = sorted(root.glob(PRIMITIVE_SOURCE_GLOB))
    contents = {path.relative_to(root): path.read_text(encoding="utf-8") for path in files}
    issues: list[str] = []
    for entry in entries:
        if entry.status != "Planned":
            continue
        for token in _primitive_tokens(entry.capability):
            for rel, text in contents.items():
                if token in text:
                    issues.append(
                        f"planned row cites an installed primitive: {entry.capability} ({token} in {rel})"
                    )
                    break
            else:
                continue
            break
    return issues


def validate_entries(
    entries: Sequence[LedgerEntry],
    root: Path = ROOT,
    delivered: set[str] | None = None,
) -> list[str]:
    """Validate structural and historical honesty of ledger entries."""
    issues: list[str] = []
    seen: set[str] = set()
    for entry in entries:
        if entry.capability in seen:
            issues.append(f"duplicate ledger row: {entry.capability}")
        seen.add(entry.capability)

        if entry.group not in GROUP_SLUGS:
            issues.append(f"unknown ledger group {entry.group!r} for {entry.capability}")

        if entry.status not in STATUS_SET:
            issues.append(f"unknown ledger status {entry.status!r} for {entry.capability}")
            continue

        if entry.status == "Adopted":
            citation = CITATION_RE.fullmatch(entry.delivered or "")
            if citation is None:
                issues.append(f"adopted row without a merged citation: {entry.capability}")
            elif delivered is not None and citation.group(1) not in delivered:
                issues.append(
                    f"adopted row cites #{citation.group(1)}, which history does not prove merged: {entry.capability}"
                )
            if not entry.file:
                issues.append(f"adopted row names no file: {entry.capability}")
            elif not (root / entry.file).exists():
                issues.append(f"adopted row names a file that does not exist: {entry.file}")
        elif entry.status == "Planned":
            citation = CITATION_RE.fullmatch(entry.delivered or "")
            if citation is None:
                issues.append(f"planned row names no owning issue: {entry.capability}")
            elif delivered is not None and citation.group(1) in delivered:
                issues.append(
                    f"planned row cites #{citation.group(1)}, which already merged: promote or reopen"
                )
        elif entry.delivered is not None:
            issues.append(
                f"{entry.status.lower()} row must not cite a delivery: {entry.capability}"
            )

    return issues


def validate_directory(
    root: Path = ROOT,
    delivered: set[str] | None = None,
) -> list[str]:
    """Load and validate all entries under ``docs/assistant-ui-ledger/``."""
    entries, load_errors = load_entries(root)
    issues = list(load_errors)
    issues.extend(validate_entries(entries, root=root, delivered=delivered))
    issues.extend(planned_entries_cite_installed_primitives(entries, root=root))
    return issues


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--score", action="store_true", help="print the live tally (default)")
    mode.add_argument("--render", action="store_true", help="print the full rendered markdown")
    mode.add_argument(
        "--projection", action="store_true", help="print the Living Studio projection table"
    )
    mode.add_argument("--check", action="store_true", help="validate all ledger entries")
    args = parser.parse_args(argv)

    entries, load_errors = load_entries(ROOT)
    # Every mode validates before rendering: --check is "validate only",
    # not the only validating mode. An invalid ledger must never reach a
    # rendered table (or the website build that mirrors this gate).
    issues = list(load_errors)
    issues.extend(validate_entries(entries, root=ROOT, delivered=None))
    issues.extend(planned_entries_cite_installed_primitives(entries, root=ROOT))
    if args.check:
        for issue in issues:
            print(f"assistant-ui ledger: {issue}", file=sys.stderr)
        if issues:
            return 1
        print(f"assistant-ui ledger: {len(entries)} entries valid.")
        return 0

    if issues:
        for issue in issues:
            print(f"assistant-ui ledger: {issue}", file=sys.stderr)
        return 1

    if args.render:
        print(render_ledger_markdown(entries), end="")
    elif args.projection:
        print(render_projection_markdown(entries))
    else:
        print(render_count_markdown(entries))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
