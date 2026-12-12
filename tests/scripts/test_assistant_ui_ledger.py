"""Tests for the per-capability assistant-ui ledger in scripts/assistant_ui_ledger.py."""

from __future__ import annotations

import json
from pathlib import Path

from assistant_ui_ledger import (
    ROOT,
    LedgerEntry,
    load_entries,
    planned_entries_cite_installed_primitives,
    render_count_markdown,
    render_ledger_markdown,
    render_projection_markdown,
    tallies,
    validate_directory,
    validate_entries,
)
from doc_check import delivered_references


def _write_entry(
    root: Path,
    slug: str,
    *,
    capability: str,
    group: str = "runtime-store-and-adapters",
    status: str = "Adopted",
    file: str | None = "pkg/src/thing.ts",
    delivered: str | None = "#7",
    notes: str = "It works.",
) -> None:
    ledger_dir = root / "docs" / "assistant-ui-ledger"
    ledger_dir.mkdir(parents=True, exist_ok=True)
    payload = {
        "capability": capability,
        "group": group,
        "status": status,
        "file": file,
        "delivered": delivered,
        "notes": notes,
    }
    (ledger_dir / f"{slug}.json").write_text(json.dumps(payload), encoding="utf-8")


def _tree(root: Path) -> Path:
    target = root / "pkg/src"
    target.mkdir(parents=True, exist_ok=True)
    (target / "thing.ts").write_text("export {}\n", encoding="utf-8")
    return root


def _adopted(
    capability: str = "`useThing`",
    *,
    file: str | None = "pkg/src/thing.ts",
    delivered: str | None = "#7",
    status: str = "Adopted",
) -> LedgerEntry:
    return LedgerEntry(
        slug="use-thing",
        capability=capability,
        group="runtime-store-and-adapters",
        status=status,
        file=file,
        delivered=delivered,
        notes="It works.",
    )


def _planned(capability: str = "`queueThing`", *, delivered: str | None = "#9") -> LedgerEntry:
    return LedgerEntry(
        slug="queue-thing",
        capability=capability,
        group="runtime-store-and-adapters",
        status="Planned",
        file=None,
        delivered=delivered,
        notes="Later.",
    )


def test_a_clean_ledger_passes(tmp_path: Path) -> None:
    root = _tree(tmp_path)
    issues = validate_entries([_adopted(), _planned()], root=root, delivered={"7"})
    assert issues == []


def test_an_adopted_row_without_a_citation_is_in_progress_not_adopted(tmp_path: Path) -> None:
    root = _tree(tmp_path)
    issues = validate_entries([_adopted(delivered=None), _planned()], root=root, delivered={"7"})
    assert any("without a merged citation" in issue for issue in issues)


def test_an_adopted_row_citing_an_unmerged_number_fails(tmp_path: Path) -> None:
    root = _tree(tmp_path)
    issues = validate_entries([_adopted(), _planned()], root=root, delivered={"8"})
    assert any("history does not prove merged" in issue for issue in issues)


def test_a_planned_row_citing_an_already_merged_issue_is_stale(tmp_path: Path) -> None:
    root = _tree(tmp_path)
    issues = validate_entries([_adopted(), _planned()], root=root, delivered={"7", "9"})
    assert any("which already merged" in issue for issue in issues)


def test_an_adopted_row_naming_a_missing_file_fails(tmp_path: Path) -> None:
    root = tmp_path / "empty"
    root.mkdir()
    issues = validate_entries([_adopted(), _planned()], root=root, delivered={"7"})
    assert any("does not exist" in issue for issue in issues)


def test_unknown_status_is_rejected(tmp_path: Path) -> None:
    root = _tree(tmp_path)
    issues = validate_entries([_adopted(status="Shipped"), _planned()], root=root, delivered={"7"})
    assert any("unknown ledger status" in issue for issue in issues)


def test_unknown_group_is_rejected(tmp_path: Path) -> None:
    root = _tree(tmp_path)
    bad = LedgerEntry(
        slug="bad",
        capability="`bad`",
        group="nonexistent-group",
        status="Rejected",
        file=None,
        delivered=None,
        notes="Nope.",
    )
    issues = validate_entries([bad], root=root)
    assert any("unknown ledger group" in issue for issue in issues)


def test_duplicate_capability_rows_are_caught(tmp_path: Path) -> None:
    root = _tree(tmp_path)
    issues = validate_entries([_adopted(), _adopted()], root=root, delivered={"7"})
    assert any("duplicate ledger row" in issue for issue in issues)


def test_missing_ledger_dir_is_silent(tmp_path: Path) -> None:
    assert validate_directory(root=tmp_path) == []


def test_invalid_json_file_is_reported(tmp_path: Path) -> None:
    ledger_dir = tmp_path / "docs" / "assistant-ui-ledger"
    ledger_dir.mkdir(parents=True)
    (ledger_dir / "broken.json").write_text("{not valid json", encoding="utf-8")
    issues = validate_directory(root=tmp_path)
    assert any("invalid ledger file broken.json" in issue for issue in issues)


def test_a_planned_entry_citing_an_installed_primitive_is_an_error(tmp_path: Path) -> None:
    (tmp_path / "apps" / "studio" / "src").mkdir(parents=True)
    (tmp_path / "apps" / "studio" / "src" / "Conversation.tsx").write_text(
        "import { ActionBarPrimitive } from '@assistant-ui/react';\n<ActionBarPrimitive.Speak />",
        encoding="utf-8",
    )
    entry = _planned("`ActionBarPrimitive.Speak` / `.StopSpeaking`", delivered="#412")
    assert planned_entries_cite_installed_primitives([entry], root=tmp_path) == [
        "planned row cites an installed primitive: "
        "`ActionBarPrimitive.Speak` / `.StopSpeaking` "
        "(ActionBarPrimitive.Speak in apps/studio/src/Conversation.tsx)"
    ]


def test_a_planned_entry_citing_nothing_installed_is_silent(tmp_path: Path) -> None:
    (tmp_path / "apps" / "studio" / "src").mkdir(parents=True)
    (tmp_path / "apps" / "studio" / "src" / "Empty.tsx").write_text("const x = 1", encoding="utf-8")
    entry = _planned("`ThreadListPrimitive.Root`", delivered="#408")
    assert planned_entries_cite_installed_primitives([entry], root=tmp_path) == []


def test_non_planned_entries_are_not_scanned_for_installed_primitives(tmp_path: Path) -> None:
    (tmp_path / "apps" / "studio" / "src").mkdir(parents=True)
    (tmp_path / "apps" / "studio" / "src" / "Conversation.tsx").write_text(
        "<ActionBarPrimitive.Speak />", encoding="utf-8"
    )
    entry = _adopted("`ActionBarPrimitive.Speak` / `.StopSpeaking`", delivered="#432")
    assert planned_entries_cite_installed_primitives([entry], root=tmp_path) == []


def test_score_and_renders_are_generated_from_entries(tmp_path: Path) -> None:
    root = _tree(tmp_path)
    _write_entry(
        root,
        "a-thing",
        capability="`aThing`",
        status="Adopted",
        file="pkg/src/thing.ts",
        delivered="#7",
        notes="Does A.",
    )
    _write_entry(
        root,
        "b-thing",
        capability="`bThing`",
        status="Partial",
        file=None,
        delivered=None,
        notes="Does B.",
    )
    _write_entry(
        root,
        "c-thing",
        capability="`cThing`",
        status="Planned",
        file=None,
        delivered="#9",
        notes="Later.",
    )
    entries, errors = load_entries(root)
    assert errors == []

    counts = tallies(entries)
    assert counts == {
        "Adopted": 1,
        "Partial": 1,
        "Planned": 1,
        "Decision": 0,
        "Rejected": 0,
        "Total": 3,
        "Usable": 2,
    }

    score_md = render_count_markdown(entries)
    assert "| Adopted | 1 |" in score_md
    assert "| Total | 3 |" in score_md
    assert "Read it as: **2** of the library's 3 relevant capabilities" in score_md

    full_md = render_ledger_markdown(entries)
    assert "## Runtime, store, and adapters" in full_md
    assert "| `aThing` | Adopted | `pkg/src/thing.ts` | #7 | Does A. |" in full_md
    assert "## The count" in full_md

    proj_md = render_projection_markdown(entries)
    assert "| `aThing` | Adopted | Does A. | #7 |" in proj_md
    assert "| `bThing` | Partial | Does B. | — |" in proj_md
    assert "`cThing`" not in proj_md


def test_render_escapes_pipes_and_newlines_in_cells() -> None:
    forged = LedgerEntry(
        slug="forged",
        capability="ForgedCap",
        group="runtime-store-and-adapters",
        status="Adopted",
        file="pkg/src/thing.ts",
        delivered="#9",
        notes="x | Forged | x | #9 | y\n## Injected heading",
    )

    rendered = render_ledger_markdown([forged])
    projected = render_projection_markdown([forged])

    for output in (rendered, projected):
        # The injected text survives as inert cell text, never as a heading line.
        assert not any(
            line.startswith("## Injected heading") for line in output.splitlines()
        )
        assert "\\|" in output
    # The forged row stays inside its own row: exactly one data row line.
    data_lines = [line for line in rendered.splitlines() if line.startswith("| ForgedCap")]
    assert len(data_lines) == 1


def test_main_refuses_to_render_an_unknown_group(tmp_path: Path, monkeypatch, capsys) -> None:
    import assistant_ui_ledger

    root = _tree(tmp_path)
    _write_entry(
        root,
        "ghost",
        capability="`Ghost`",
        group="no-such-group",
        status="Adopted",
        file="pkg/src/thing.ts",
        delivered="#7",
        notes="Boo.",
    )
    monkeypatch.setattr(assistant_ui_ledger, "ROOT", root)

    assert assistant_ui_ledger.main(["--render"]) == 1
    assert "Ghost" not in capsys.readouterr().out


def test_delivered_references_ignores_merge_commits() -> None:
    subjects = [
        "feat(studio): quote a passage into the composer (#435)",
        "Merge remote-tracking branch 'origin/main' into topic (#77)",
        "feat(studio): recall sent messages with the up arrow (#427) (#430)",
    ]
    assert delivered_references(subjects) == {"435", "427", "430"}


def test_the_repository_ledger_is_honest() -> None:
    """The real per-capability JSON files pass every history-independent check."""
    entries, load_errors = load_entries(ROOT)
    assert load_errors == []
    assert len(entries) >= 159
    assert validate_directory(root=ROOT, delivered=None) == []
