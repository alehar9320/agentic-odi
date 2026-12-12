# Round 45 (vendor import detection) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** `imported_packages` detects `require("pkg")` and backtick dynamic-import specifiers (plus existing ESM forms), so unledgered/unlicensed dependencies in those spellings fail `policy_errors` instead of passing silently.

**Architecture:** Widen `_SPECIFIER` in `scripts/vendor_policy.py` to `(?:from|import|require)` with quote class `["'`]` and capture `[^"'`]+`, keeping the `[^.\w]` boundary guard and `package_name()` filtering unchanged.

**Tech Stack:** Python 3.10+, pytest (`tests/scripts/test_vendor_policy.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-045-vendor-import-detection-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–44 hunks (verified: no round branch touched `vendor_policy.py`).
- Reuse ladder: single `_SPECIFIER` site; `package_name()` filtering unchanged. No new dependency. Provenance: n/a.
- TDD: RED tests watched failing first (`policy_errors == []` over require/backtick imports).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- `require("gpl-evil")` and ``import(`backtick-pkg`)`` reported as imported packages; unledgered → policy error naming them.
- Existing forms unchanged: `from`, side-effect import, `import("x")`, CSS `@import`, TS `import x = require("pkg")`.
- Markdown prose (`` `import { Button } from "lodash"` `` in `.md`) still excluded via suffix gating (existing pin green).
- Relative/aliased/`node:` specifiers still filtered by `package_name`.

---

### Task 1: RED tests in `test_vendor_policy.py`

**Files:**
- Modify: `tests/scripts/test_vendor_policy.py` (near existing `imported_packages` pins, ~line 249)

**Interfaces:**
- Consumes: `imported_packages`, `policy_errors`.
- Produces: failing pins for require/backtick detection.

- [ ] **Step 1: Write the failing tests**

```python
def test_imported_packages_finds_require_and_template_literal_imports():
    sources = {"a.ts": 'import pad from "left-pad";\nconst x = require("gpl-evil");\nconst y = await import(`backtick-pkg`);\n'}
    assert imported_packages(sources) == {"left-pad", "gpl-evil", "backtick-pkg"}

def test_policy_errors_flags_unledgered_require_imports():
    # ledger names only left-pad (MIT, declared) -> require/backtick packages flagged
    ...
    assert any("gpl-evil" in e for e in errors)
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/scripts/test_vendor_policy.py -q`
Expected: FAIL — imported set is `{"left-pad"}` only; `policy_errors == []`.

- [ ] **Step 3: Implement the widened specifier regex**

`scripts/vendor_policy.py`: `_SPECIFIER` gains `require` keyword and
backtick in both quote classes; update the comment above it to name all
covered spellings.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/scripts/test_vendor_policy.py -q`
Expected: PASS (including CSS/markdown exclusion pins).

- [ ] **Step 5: Commit**

```bash
git add scripts/vendor_policy.py tests/scripts/test_vendor_policy.py
git commit -m "fix(scripts): vendor licence gate sees require() and template imports"
```

### Task 2: Verify and PR

**Files:**
- Modify: none planned.

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`, then `--default`
(clear `.mypy_cache` first if spurious errors appear) and report actual
outcomes. Note: the real alley must still pass — widened detection over
actual vendored sources should find no new packages (verify via the
suite's live-tree tests).

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main
--head-ref origin/opencode/2026-12-11-round-045`; check `body-truth`;
update the draft PR from the plan commit.
