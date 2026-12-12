# Round 46 (PyInstaller openai exclude) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** The PyInstaller spec no longer excludes `openai` (which bundled `agentic_odi_cli.chat` imports top-level), and a regression test pins `_excludes` disjoint from top-level imports of all bundled source trees.

**Architecture:** Remove `"openai"` from `_excludes` in `packaging/pyinstaller/odi.spec` (comment corrected); new `tests/scripts/test_packaging_spec.py` AST-parses the spec excludes and module-scope imports in `apps/cli/src`, `packages/core/src`, `packages/connectors/src`, asserting disjointness.

**Tech Stack:** Python 3.10+ `ast`, pytest (`tests/scripts/test_packaging_spec.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-046-pyinstaller-openai-exclude-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–45 hunks (verified: no round branch touched `odi.spec`; rounds 7/18 touched the updater that *consumes* these binaries, not the spec).
- Reuse ladder: PyInstaller import-following via existing hiddenimport; AST invariant-test style of sibling script tests. No new dependency. Provenance: n/a.
- TDD: RED test watched failing first (disjointness violated by `openai`).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs. No full PyInstaller build in-session (disk/time); the AST invariant plus import-blocker repro is the evidence, CI owns binary builds.

## Review Focus

- `_excludes` no longer contains `openai`; comment explains why it must stay bundled.
- Invariant test: every remaining exclude (IPython, pandas, numpy, …) has no top-level import in bundled trees — passes today, fails by name on future amputation.
- Lazy/function-local imports unaffected (scan is module-scope only).

---

### Task 1: RED test `tests/scripts/test_packaging_spec.py`

**Files:**
- Create: `tests/scripts/test_packaging_spec.py`

**Interfaces:**
- Consumes: `packaging/pyinstaller/odi.spec` (`_excludes` list via AST), bundled source trees.
- Produces: failing disjointness pin naming `openai`.

- [ ] **Step 1: Write the failing test**

```python
def _spec_excludes() -> set[str]:
    tree = ast.parse(SPEC.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "_excludes" for t in node.targets):
            return {str(elt.value) for elt in node.value.elts if isinstance(elt, ast.Constant)}
    raise AssertionError("_excludes not found in odi.spec")

def _top_level_imports(root: Path) -> set[str]:
    names = set()
    for path in root.rglob("*.py"):
        for node in ast.parse(path.read_text(encoding="utf-8")).body:
            if isinstance(node, ast.Import):
                names.update(a.name.split(".")[0] for a in node.names)
            elif isinstance(node, ast.ImportFrom) and node.module:
                names.add(node.module.split(".")[0])
    return names

def test_spec_excludes_no_top_level_import_of_bundled_modules():
    excluded = _spec_excludes()
    imported = set().union(*(_top_level_imports(r) for r in BUNDLED_ROOTS))
    assert excluded.isdisjoint(imported)
```

- [ ] **Step 2: Run test to verify it fails**

Run: `uv run pytest tests/scripts/test_packaging_spec.py -q`
Expected: FAIL — `{'openai'}` intersection.

- [ ] **Step 3: Implement the spec fix**

`odi.spec`: remove `"openai"` from `_excludes`; extend the comment to
record chat's top-level import as the reason it must stay bundled.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/scripts/test_packaging_spec.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packaging/pyinstaller/odi.spec tests/scripts/test_packaging_spec.py
git commit -m "fix(packaging): bundled odi chat no longer excluded from its openai import"
```

### Task 2: Verify and PR

**Files:**
- Modify: none planned. No PyInstaller build in-session (disk/time); CI's tauri/binary lanes own full builds — claim only the AST invariant + import-blocker repro as evidence.

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`, then `--default`
(clear `.mypy_cache` first if spurious errors appear) and report actual
outcomes.

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main
--head-ref origin/opencode/2026-12-11-round-046`; check `body-truth`;
update the draft PR from the plan commit.
