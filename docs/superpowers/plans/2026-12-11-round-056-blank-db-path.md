# Round 56 (blank db_path) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** Blank/whitespace db paths are refused with a named `ValidationError` at `SQLiteRepository`, `IntentStore`, and `build_repository`; CLI `store` no longer reports the default file for a blank `--db`.

**Architecture:** Identical guard `db_path is not None and not str(db_path).strip()` at the three construction boundaries; `store_cmd` resolves configured path by `is not None` instead of `or` so blank reaches the guard and surfaces through its existing except path.

**Tech Stack:** Python 3.10+, pytest (core repository/intent-store/factory suites, CLI store test, gen-corpus suite).

**Spec:** `docs/superpowers/specs/2026-12-11-round-056-blank-db-path-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–55 hunks (rounds 19/21/22/24/27 touched these files' replay/validation/locking, not path defaulting; round 55's gen-corpus guard probes via SQLiteRepository and inherits this refusal for `--out ""`).
- Reuse ladder: domain `ValidationError` (existing OdiError mapping in CLI/store paths); per-site `is None` defaulting extended. No new dependency. Provenance: n/a.
- TDD: RED tests watched failing first (blank opens anonymous temp DB and "succeeds").
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- `SQLiteRepository("")`, `SQLiteRepository("   ")`, `IntentStore("")`, `build_repository("")` → `ValidationError` naming blank/remedy; nothing written.
- `odi --db "" store` (CliRunner): exit 1, error names blank path; does NOT report the default store path as openable.
- `None` → default path and `":memory:"` unchanged (existing pins green); `AGENTIC_ODI_DB=""` env still means default via `default_odi_db_path` (existing pin green).
- `gen_corpus --out ""` refuses instead of printing success.

---

### Task 1: RED tests (core + CLI + gen_corpus)

**Files:**
- Modify: `packages/core/tests/test_sqlite_repository.py`, `packages/core/tests/test_intent_store.py`, CLI store test module (locate via existing `store` command tests), `tests/scripts/test_gen_corpus.py`

**Interfaces:**
- Consumes: `SQLiteRepository`, `IntentStore`, `build_repository`, CLI runner, `gen_corpus.main`.
- Produces: failing blank-path pins at every boundary.

- [ ] **Step 1: Write the failing tests**

```python
def test_blank_db_path_is_refused():
    with pytest.raises(ValidationError, match="blank"):
        SQLiteRepository("")
    with pytest.raises(ValidationError, match="blank"):
        build_repository("")
    with pytest.raises(ValidationError, match="blank"):
        IntentStore("")
```
CLI: runner `["--db", "", "store"]` exits 1 with blank-path error and
does not print the default path as the store.

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest packages/core/tests/test_sqlite_repository.py packages/core/tests/test_intent_store.py tests/scripts/test_gen_corpus.py -q` (+ CLI store test)
Expected: FAIL — blank path opens anonymous temp DB and writes succeed.

- [ ] **Step 3: Implement guards**

`sqlite_repository.py`: guard at top of `__init__` (OdiValidationError alias).
`intent_store.py`: guard + ValidationError import.
`factory.py`: guard before resolution (ValidationError import).
`cli.py store_cmd`: `configured if configured is not None else default`.

- [ ] **Step 4: Run tests to verify they pass**

Run: suites above. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/agentic_odi_core/sqlite_repository.py packages/core/src/agentic_odi_core/intent_store.py packages/core/src/agentic_odi_core/factory.py apps/cli/src/agentic_odi_cli/cli.py <test files>
git commit -m "fix(core): blank db paths are refused instead of opening an anonymous temp store"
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
--head-ref origin/opencode/2026-12-11-round-056`; check `body-truth`;
update the draft PR from the plan commit.
