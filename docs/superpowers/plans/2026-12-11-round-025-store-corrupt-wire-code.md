# Round 25 (StoreCorrupt wire code) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** `error_envelope(StoreCorrupt(...))` emits code `store_corrupt` with its dedicated message and restore-from-backup suggestion, via one specific rung added to `_CODE_BY_ERROR` ahead of the generic `StoreError` rung.

**Architecture:** In `remote.py`, import `StoreCorrupt` from `errors` and insert `(StoreCorrupt, StudioErrorCode.STORE_CORRUPT)` immediately before `(StoreError, StudioErrorCode.INTERNAL)` in `_CODE_BY_ERROR`. No other table changes — message/suggestion/status entries for `store_corrupt` already exist.

**Tech Stack:** Python 3.10+, pytest (`packages/core/tests/test_remote.py`, `test_sqlite_integrity.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-025-store-corrupt-wire-code-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–24 hunks (none touched `remote.py`'s error-code table; round 21/24 touched repository validation, which feeds this table's `ValidationError` rung but not its rungs).
- Reuse ladder: the table's own specific-before-general pattern + existing `STORE_CORRUPT` vocabulary entries in the same module. No new dependency. Provenance: n/a.
- TDD: RED test watched failing first (envelope code `internal`).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- `StoreCorrupt` envelope: code `store_corrupt`, message "The database failed its integrity check.", suggestion "Restore a backup, then restart. The damaged file was left untouched.", retryable False; exception's own sentence still carried in `message` field of the envelope dict as today (envelope message = str(exc) per `error_envelope`).
- Plain `StoreError` still maps to `internal` (generic rung intact).
- `SchemaVersionError`/`MigrationError` unchanged (`internal`) — no dedicated codes exist for them.
- All seven existing envelope cases unchanged.

---

### Task 1: RED test in `test_remote.py`

**Files:**
- Modify: `packages/core/tests/test_remote.py` (add `StoreCorrupt` case to the mapping table test; import from `agentic_odi_core.errors`)

**Interfaces:**
- Consumes: `error_envelope`, domain `StoreCorrupt`.
- Produces: failing pin for the `store_corrupt` wire mapping.

- [ ] **Step 1: Write the failing test**

Add a `StoreCorrupt("/tmp/odi.db", ["database disk image is malformed"])`
case to `test_error_envelope_maps_each_failure_kind_to_a_code` expecting
code `store_corrupt`, its dedicated suggestion, retryable False, and the
exception's own str() as message.

- [ ] **Step 2: Run test to verify it fails**

Run: `uv run pytest packages/core/tests/test_remote.py -q`
Expected: FAIL — code is `internal`, suggestion "Try again.".

- [ ] **Step 3: Implement the specific rung**

`remote.py`: add `StoreCorrupt` to the existing `errors` import; insert
`(StoreCorrupt, StudioErrorCode.STORE_CORRUPT)` before the `StoreError`
rung in `_CODE_BY_ERROR`, keeping the surrounding explanatory comment
accurate (extend it if needed).

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest packages/core/tests/test_remote.py packages/core/tests/test_sqlite_integrity.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/agentic_odi_core/remote.py packages/core/tests/test_remote.py
git commit -m "fix(core): corrupt stores cross the wire as store_corrupt, not internal"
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
--head-ref origin/opencode/2026-12-11-round-025`; check `body-truth`;
update the draft PR from the plan commit.
