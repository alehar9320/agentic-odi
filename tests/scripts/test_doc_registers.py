"""Ratchet: generated documentation registers cannot be hand-edited (issue #1045).

Covers:

* every generated block in README.md and docs/living-studio.md carries
  BEGIN/END GENERATED markers and a non-empty body;
* no Markdown outside docs/superpowers/ hides a hand-written inventory table;
* the docs CI job runs ``scripts/docs_index.py --check`` without
  continue-on-error;
* a fake row inside a generated block makes the check fail (the canary).
"""

from __future__ import annotations

import re
from pathlib import Path

import doc_check
import docs_index
import pytest

ROOT = Path(__file__).resolve().parents[2]
README = ROOT / "README.md"
LIVING_STUDIO = ROOT / "docs" / "living-studio.md"
CI = ROOT / ".github" / "workflows" / "ci.yml"

_BEGIN = re.compile(r"<!-- BEGIN GENERATED: (\S+) -->")
_END = re.compile(r"<!-- END GENERATED: (\S+) -->")


def _generated_blocks(text: str) -> dict[str, str]:
    """Map generated-block name to the body between its markers."""
    blocks: dict[str, str] = {}
    for match in _BEGIN.finditer(text):
        name = match.group(1)
        end_match = _END.search(text, match.end())
        if end_match is None or end_match.group(1) != name:
            continue
        blocks[name] = text[match.end() : end_match.start()]
    return blocks


# --- Test 1: markers present and bodies non-empty ---


def test_generated_blocks_have_markers_and_nonempty_bodies() -> None:
    for path in (README, LIVING_STUDIO):
        text = path.read_text(encoding="utf-8")
        begins = _BEGIN.findall(text)
        ends = _END.findall(text)
        assert begins == ends, (
            f"{path.relative_to(ROOT)}: unmatched GENERATED markers begins={begins!r} ends={ends!r}"
        )
        for name, body in _generated_blocks(text).items():
            assert body.strip(), f"{path.relative_to(ROOT)}: GENERATED block {name!r} is empty"


# --- Test 2: no hand-written inventory tables ---


def _looks_like_inventory_row(cells: list[str]) -> bool:
    if not cells:
        return False
    first = cells[0].strip().strip("*").strip("`").strip()
    parts = first.split("/", 1)
    if len(parts) == 2 and parts[0] in doc_check.KNOWN_TOP_LEVEL and parts[1]:
        return True
    if first.endswith((".py", ".ts", ".tsx")) and "test" in first.lower():
        return True
    return False


_CATALOG_FIRST_CELL = {
    "path",
    "guide",
    "test",
    "file",
    "member",
    "distribution",
    "contents",
    "covers",
}


def test_no_hand_written_inventory_tables() -> None:
    docs = doc_check.documentation()
    for relative, text in docs.items():
        stripped = re.sub(
            r"<!-- BEGIN GENERATED: \S+ -->.*?<!-- END GENERATED: \S+ -->",
            "",
            text,
            flags=re.DOTALL,
        )
        rows = doc_check._table_rows(stripped.splitlines())
        if not rows:
            continue
        # The first row is the table header. A genuine inventory table lists
        # workspace members / guides / test files; its header names the thing
        # being listed. Architecture/reference tables use other headers.
        header_first = rows[0][0].strip().strip("*").strip("`").lower()
        if header_first not in _CATALOG_FIRST_CELL:
            continue
        inventory_rows = [c for c in rows[1:] if _looks_like_inventory_row(c)]
        # A single path reference is not an inventory; flag only tables that
        # list multiple members/guides/tests.
        if len(inventory_rows) >= 2:
            pytest.fail(
                f"{relative} contains a hand-written inventory table starting "
                f"with {inventory_rows[0][0]!r}; register it in a generated "
                "block with scripts/docs_index.py --write"
            )


# --- Test 3: docs CI job runs docs_index.py --check without continue-on-error ---

_JOB_HEADER = re.compile(r"^  ([A-Za-z0-9_-]+):\s*$")


def _job(text: str, name: str) -> str:
    lines = text.splitlines()
    start = next((i for i, line in enumerate(lines) if line == f"  {name}:"), None)
    assert start is not None, f"no `{name}` job"
    for end in range(start + 1, len(lines)):
        header = _JOB_HEADER.match(lines[end])
        if header and header.group(1) != name:
            return "\n".join(lines[start:end])
    return "\n".join(lines[start:])


def test_docs_job_runs_docs_index_check() -> None:
    job = _job(CI.read_text(encoding="utf-8"), "docs")
    assert "scripts/docs_index.py --check" in job, (
        "the docs CI job must run scripts/docs_index.py --check"
    )
    assert "continue-on-error" not in job, "the docs CI job must not carry continue-on-error"


# --- Test 4: canary ---


def test_injected_row_makes_check_fail(tmp_path: Path) -> None:
    readme_copy = tmp_path / "README.md"
    readme_copy.write_text(README.read_text(encoding="utf-8"), encoding="utf-8")

    text = readme_copy.read_text(encoding="utf-8")
    begin = "<!-- BEGIN GENERATED: packages -->"
    end_marker = "<!-- END GENERATED: packages -->"
    start = text.find(begin)
    stop = text.find(end_marker, start)
    assert start != -1 and stop != -1
    fake_row = "| **`packages/fake/`** | `fake-pkg` | A fake distribution. |"
    new_text = text[: start + len(begin)] + "\n" + fake_row + "\n" + text[stop:]
    readme_copy.write_text(new_text, encoding="utf-8")

    issues = docs_index.check(root=tmp_path)
    assert issues, "injecting a fake row into a generated block must fail the check"
