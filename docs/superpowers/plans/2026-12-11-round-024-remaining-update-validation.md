# Round 24 (remaining update validation parity) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** The seven remaining mirrored update methods (`job`, `step`, `outcome`, `proposal`, `extracted_candidate`, `interview`, `outcome_candidate`) raise the domain `ValidationError` with values-free detail on both backends; rejected InMemory updates no longer burn an event id; `update_outcome_candidate` preserves generated ids on both backends.

**Architecture:** Land the same `_validate_update(current, model, what)` helper as round 21/PR #1474 (identical code, deduped at merge if both land); migrate the seven pairs to it; in InMemory move `_append_event()` after validation at the five pre-validation sites; switch `update_outcome_candidate` to a full `model_dump()` in both backends.

**Tech Stack:** Python 3.10+, pydantic v2, pytest (repository + sqlite suites).

**Spec:** `docs/superpowers/specs/2026-12-11-round-024-remaining-update-validation-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–23 hunks. Overlap disclosed: PR #1474 (round 21) defines the identical helper for nine other sites; if both land, keep one helper copy.
- Reuse ladder: round-21 helper design, extracted-candidate full-dump pattern, outcome_candidate's post-validation append ordering. No new dependency. Provenance: n/a.
- TDD: both-backend tests watched failing first (raw pydantic / sentinel leak; event-id burn; id re-key).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- Each of the seven: existing entity + sentinel-invalid update → domain `ValidationError` naming the field, sentinel absent from message, entity unchanged.
- InMemory: `last_event_id()` unchanged after a rejected update (job pin at minimum).
- `update_outcome_candidate` built without `id=`: valid update returns/stores the same id on both backends.
- Missing entity still `None` at repo level (existing pins green); valid updates unchanged.

---

### Task 1: RED tests (repository + sqlite suites)

**Files:**
- Modify: `packages/core/tests/test_repository.py`, `packages/core/tests/test_sqlite_repository.py`

**Interfaces:**
- Consumes: both repositories, domain `ValidationError`.
- Produces: failing pins for the seven entities (sentinel values: job name pattern, step `stage_index=999`, outcome/proposal/extracted/outcome_candidate numeric bounds, interview title type).

- [ ] **Step 1: Write the failing tests**

Parametrized-ish per-repo loops over both backends seeding minimal valid
entities and applying one sentinel-invalid update each; assert domain
`ValidationError` with field match, sentinel not in `str(exc)`, stored
entity unchanged. Plus: InMemory `last_event_id()` pin for rejected
`update_job`; `update_outcome_candidate` id-preservation pin with a
generated id and a valid update.

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest packages/core/tests/test_sqlite_repository.py packages/core/tests/test_repository.py -q`
Expected: FAIL — raw pydantic errors (sentinel in message), event-id burn, re-keyed candidate id.

- [ ] **Step 3: Implement helper + migrate seven pairs + reorder appends + full dump**

`repository.py`: add `_validate_update` (pydantic alias import; domain
error already imported); migrate the seven InMemory sites, moving
`_append_event()` after validation at job/step/proposal/outcome/interview;
switch outcome_candidate to full dump. `sqlite_repository.py`: import the
helper, migrate the seven sites, switch outcome_candidate to full dump
(keep its serialised event payload).

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest packages/core/tests/test_sqlite_repository.py packages/core/tests/test_repository.py packages/core/tests/test_intent_store.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/agentic_odi_core/repository.py packages/core/src/agentic_odi_core/sqlite_repository.py packages/core/tests/test_repository.py packages/core/tests/test_sqlite_repository.py
git commit -m "fix(core): remaining live updates raise validation errors without leaking input"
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
--head-ref origin/opencode/2026-12-11-round-024`; check `body-truth`;
update the draft PR from the plan commit; disclose the PR #1474 helper
overlap/dedupe in the body.
