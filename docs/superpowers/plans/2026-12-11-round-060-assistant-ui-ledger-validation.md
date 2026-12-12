# Round 60 (assistant-ui ledger validation) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:running-strong (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** Every assistant-UI ledger render path (CLI `--score/--render/--projection` and the website build) validates entries before rendering, and all table cells escape `|`/newlines so no entry can forge rows or headings in published markdown.

**Architecture:** `main()` computes load errors + `validate_entries` + planned-primitive issues for all modes (exit 1 on any issue before output); `build_site.py` ledger branch raises `ValueError` on validation issues beside its `load_errors` raise; `_cell()` escaping helper applied in both renderers and `_format_*_cell` helpers.

**Tech Stack:** Python 3.10+, pytest (`tests/scripts/test_assistant_ui_ledger.py` — locate/extend, website tests for build path).

**Spec:** `docs/superpowers/specs/2026-12-11-round-060-assistant-ui-ledger-validation-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–59 hunks (verified: no round branch touched `assistant_ui_ledger.py`; round 42 touched `docs_index.py`, round 52 `extract.py`).
- Reuse ladder: existing `validate_entries` gate promoted to all modes; build_site's existing raise shape. No new dependency. Provenance: n/a.
- TDD: RED tests watched failing first (forged row renders; unknown group counted-but-invisible).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- Forged notes (`x | Forged | …` + newline heading): rendered output contains no extra row/heading; the literal text appears escaped on its own row.
- Unknown group/status entry: `--render`/`--score` and the build path refuse (exit/raise) instead of rendering/counting it.
- Shipped real ledger: `--check` still clean; `--render` output byte-identical for valid entries (escaping is a no-op without `|`/newlines... note legit cells contain no pipes).
- `--check` output/exit semantics unchanged.

---

### Task 1: RED tests (ledger suite)

**Files:**
- Modify: `tests/scripts/test_assistant_ui_ledger.py` (locate via grep; follow its entry-fixture helpers)

**Interfaces:**
- Consumes: `render_ledger_markdown`, `render_projection_markdown`, `main`, `tallies`.
- Produces: failing pins for forged-row rendering and validation-bypass counts.

- [ ] **Step 1: Write the failing tests**

```python
def test_render_escapes_pipes_and_newlines_in_cells():
    entry = LedgerEntry(slug="x", capability="Cap", group="thread", status="Adopted",
                        file="scripts/assistant_ui_ledger.py", delivered="#9",
                        notes="x | Forged | x | #9 | y\n## Injected heading")
    rendered = render_ledger_markdown([entry])
    assert "## Injected heading" not in rendered
    assert "| Forged |" not in rendered.splitlines()[5]  # forged cell stays inside its row
    assert "\\|" in rendered

def test_main_refuses_to_render_an_unknown_group(monkeypatch, tmp_path):
    ... write ledger json with group "no-such-group" under tmp root, monkeypatch ROOT ...
    assert main_refusal == 1  # --render exits 1, prints nothing rendered
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/scripts/test_assistant_ui_ledger.py -q`
Expected: FAIL — forged row/heading rendered verbatim; unknown-group entry rendered/counted without validation refusal.

- [ ] **Step 3: Implement validation gate + cell escaping**

`assistant_ui_ledger.py`: `_cell()` helper (`|`→`\|`, CR/LF→space) applied
in `_format_file_cell`, `_format_delivered_cell`, capability/status/notes
interpolations in both renderers; `main()` validates for every mode
(load errors + validate_entries + planned checks, exit 1 before output).
`build_site.py`: validate beside `load_errors`, raise `ValueError` listing issues.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/scripts/test_assistant_ui_ledger.py website/tests/test_generated.py -q`
Expected: PASS (shipped ledger still validates/renders).

- [ ] **Step 5: Commit**

```bash
git add scripts/assistant_ui_ledger.py website/tools/build_site.py tests/scripts/test_assistant_ui_ledger.py
git commit -m "fix(scripts): ledger renders only validated entries, cells escaped"
```

### Task 2: Verify and PR

**Files:**
- Modify: none planned. Note: the shipped ledger must validate clean under the widened gate (verify tiers run docs/website checks that load it).

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`, then `--default`
(clear `.mypy_cache` first if spurious errors appear) and report actual
outcomes.

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main
--head-ref origin/opencode/2026-12-11-round-060`; check `body-truth`;
update the draft PR from the plan commit.
