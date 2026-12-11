# Round 29 (schema registry completeness) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** `odi_schema()` exposes all 34 models defined in `models.py` (adding Brief, ClaimCheck, ClaimSkip, Conversation, Message, Observation, Signal), with a completeness pin that fails the next time a model lands unregistered.

**Architecture:** Extend the explicit `_SCHEMA_MODELS` registry in `schema.py` with the seven missing imports/entries; strengthen `test_schema_exposes_every_odi_entity` to assert the seven names plus equality with the `BaseModel` subclasses defined in `models.py`.

**Tech Stack:** Python 3.10+, pydantic v2, pytest (`packages/core/tests/test_schema.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-029-schema-registry-completeness-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–28 hunks (verified: no round branch touched `schema.py`).
- Reuse ladder: existing explicit registry pattern; drift guard mirrors the codebase's lockstep-contract-test convention. No new dependency. Provenance: n/a.
- TDD: RED test watched failing first (seven names missing).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- `odi_schema()` keys == every `BaseModel` defined in `models.py` (34 today); no extras (spine wire shapes stay out).
- The seven added schemas are the models' own `model_json_schema()` output (object type with their properties).
- Existing schema pins (Job shape, CandidateSolution `$defs`, interview/study/spine schema tests) unchanged.

---

### Task 1: RED test in `test_schema.py`

**Files:**
- Modify: `packages/core/tests/test_schema.py`

**Interfaces:**
- Consumes: `odi_schema()`, `agentic_odi_core.models` module enumeration.
- Produces: failing completeness pin naming the seven missing entities.

- [ ] **Step 1: Write the failing test**

Extend `test_schema_exposes_every_odi_entity`: assert the seven names are
present, and assert `set(schema)` equals
`{name for name, obj in vars(models).items() if isinstance(obj, type) and issubclass(obj, BaseModel) and obj.__module__ == models.__name__}`
(importing `BaseModel` from pydantic in the test).

- [ ] **Step 2: Run test to verify it fails**

Run: `uv run pytest packages/core/tests/test_schema.py -q`
Expected: FAIL — seven names missing from the registry.

- [ ] **Step 3: Implement the registry completion**

`schema.py`: add `Brief`, `ClaimCheck`, `ClaimSkip`, `Conversation`,
`Message`, `Observation`, `Signal` to the models import and to
`_SCHEMA_MODELS` (alphabetical-ish grouping with existing entries).

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest packages/core/tests/test_schema.py packages/core/tests/test_interview.py packages/core/tests/test_study.py packages/core/tests/test_spine.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/agentic_odi_core/schema.py packages/core/tests/test_schema.py
git commit -m "fix(core): canonical schema covers every persisted entity"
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
--head-ref origin/opencode/2026-12-11-round-029`; check `body-truth`;
update the draft PR from the plan commit.
