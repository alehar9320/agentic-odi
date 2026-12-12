# Round 26 (parse success text) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** `parse_tool_result` returns `None` for successful JSON/prose tool text that merely mentions "not found:" mid-text, while the bare legacy `"{Kind} not found: {id}"` error format and all `Error:`-prefixed classifications keep working.

**Architecture:** In `remote.py`'s prose fallback, compute the message (with any `Error:` prefix stripped) first, then decide `is_error` by prefix-or-anchored-shape: `Error:` prefix, or a module-level compiled regex `^[A-Za-z][A-Za-z' -]* not found:` (case-insensitive) matched at the message start. Marker classification below is untouched.

**Tech Stack:** Python 3.10+, stdlib `re`, pytest (`packages/core/tests/test_remote.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-026-parse-success-text-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–25 hunks (round 25 touched `_CODE_BY_ERROR` in the same module; this round touches only the prose-fallback trigger in `parse_tool_result`).
- Reuse ladder: existing `Error:` handling + marker tables in the same function; anchor mirrors `NotFoundError`'s message shape in `errors.py`. No new dependency. Provenance: n/a.
- TDD: RED tests watched failing first (success texts classified `not_found`).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- Success JSON with "not found:" inside a string value → `None`.
- Success prose with "not found:" mid-text (after a sentence/colon) → `None`.
- Bare legacy `Outcome not found: O-1` → `NOT_FOUND` with the full sentence as message (unchanged behavior, pinned).
- All `Error:`-prefixed pins and envelope pins unchanged.

---

### Task 1: RED tests in `test_remote.py`

**Files:**
- Modify: `packages/core/tests/test_remote.py` (append near `test_parse_ignores_json_that_is_not_an_error`; `json` already imported)

**Interfaces:**
- Consumes: `parse_tool_result`, `StudioErrorCode`.
- Produces: failing pins for success-text false positives + legacy-format guard.

- [ ] **Step 1: Write the failing tests**

```python
def test_parse_ignores_success_json_mentioning_not_found_with_a_colon() -> None:
    text = json.dumps({"id": "JOB-1", "note": "the setting was not found: see the help article"})
    assert parse_tool_result(text) is None


def test_parse_ignores_success_prose_mentioning_not_found_mid_text() -> None:
    text = "Outcome created. Preference note: theme not found: default applied."
    assert parse_tool_result(text) is None


def test_parse_still_reads_a_bare_legacy_not_found_message() -> None:
    problem = parse_tool_result("Outcome not found: O-1")
    assert problem is not None
    assert problem.code is StudioErrorCode.NOT_FOUND
    assert problem.message == "Outcome not found: O-1"
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest packages/core/tests/test_remote.py -q`
Expected: FAIL — first two return a `NOT_FOUND` problem instead of `None`.

- [ ] **Step 3: Implement the anchored trigger**

`remote.py`: add `import re` and a module-level compiled
`_NOT_FOUND_MESSAGE` pattern beside the marker tuples; in
`parse_tool_result`, strip the `Error:` prefix into `message` first, then
set `is_error` from the prefix or the anchored match on `message`. Keep
marker classification and return shape identical.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest packages/core/tests/test_remote.py -q`
Expected: PASS (all prior prose/envelope pins green).

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/agentic_odi_core/remote.py packages/core/tests/test_remote.py
git commit -m "fix(core): successful tool text mentioning 'not found:' is not an error"
```

### Task 2: Verify and PR

**Files:**
- Modify: none planned.

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`, then `--default`
(clear `.mypy_cache` first if spurious errors appear) and report actual
outcomes.

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main
--head-ref origin/opencode/2026-12-11-round-026`; check `body-truth`;
update the draft PR from the plan commit.
