# Round 27 (accept_candidate atomicity) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** A failed candidate-status flip during `accept_candidate` rolls back both the outcome and its just-written evidence (retry then creates exactly one linked outcome); all three decision verbs flip via a conditional `proposed → decided` repository transition so a concurrent decider loses cleanly with `CandidateAlreadyDecidedError`.

**Architecture:** Add `update_extracted_candidate_if_status` to the `Repository` protocol + both implementations (InMemory: lock-guarded check-and-set; SQLite: `_lock` + `store.write_transaction()`). In `review.py`, `_record_quote_evidence` returns the `Evidence`, evidence+flip share one guarded block with rollback of evidence/outcome on exception or `None` flip, and reject/merge flip conditionally; a `None` flip re-reads to raise `CandidateNotFoundError` / `CandidateAlreadyDecidedError` / `StoreError` precisely.

**Tech Stack:** Python 3.10+, pytest (`packages/core/tests/test_review.py`, repository suites).

**Spec:** `docs/superpowers/specs/2026-12-11-round-027-accept-candidate-atomicity-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–26 hunks (none touched `review.py` decisions; round 24 touched extracted-candidate *validation* in the repositories, not decision atomicity).
- Reuse ladder: `IntentStore.write_transaction`, SQLite `_lock` pattern, existing `review.py` decision errors. No new dependency. Provenance: n/a.
- TDD: RED tests watched failing first (duplicate outcome / orphaned evidence after flip failure).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- Flip raises once → no outcome, no evidence, candidate still `proposed`; retry succeeds with exactly one outcome whose evidence exists and points at it.
- Flip returns `None` once → same rollback; surfaced error is not silent success.
- Conditional update: wrong expected status → `None`, row unchanged (both backends); correct status applies.
- Second decision (accept/reject/merge after decided) still raises `CandidateAlreadyDecidedError` via the early gate (existing pins green).

---

### Task 1: RED tests in `test_review.py`

**Files:**
- Modify: `packages/core/tests/test_review.py` (fault-injection helper patches whichever flip method the repo exposes — conditional if present, else the unconditional one — so the same tests fail on main and drive the fix)

**Interfaces:**
- Consumes: `accept_candidate`, both repositories, domain errors.
- Produces: failing pins for rollback-on-flip-failure and conditional transition.

- [ ] **Step 1: Write the failing tests**

```python
def _fail_next_flip(repo, *, mode="raise"):
    name = ("update_extracted_candidate_if_status"
            if hasattr(repo, "update_extracted_candidate_if_status")
            else "update_extracted_candidate")
    original = getattr(repo, name)
    state = {"done": False}
    def flaky(candidate_id, *args, **kwargs):
        if not state["done"]:
            state["done"] = True
            if mode == "raise":
                raise RuntimeError("store locked at flip")
            return None
        return original(candidate_id, *args, **kwargs)
    setattr(repo, name, flaky)
    return original
```
Plus: raise-once rollback+retry test, none-once rollback test, and a
both-backends conditional-update test (wrong status → `None` unchanged;
right status applies).

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest packages/core/tests/test_review.py -q`
Expected: FAIL — after flip failure an outcome (and evidence) persists; retry duplicates; conditional method missing.

- [ ] **Step 3: Implement protocol method + both backends + review rework**

`repository.py`: protocol entry; InMemory lock + conditional check-and-set
(full dump, no event append — mirroring its unconditional sibling).
`sqlite_repository.py`: conditional under `_lock` +
`store.write_transaction()` with `_sync` inside, event append, `_sync`.
`review.py`: `_record_quote_evidence` returns `Evidence`; shared rollback
helper; accept guards evidence+flip together; reject/merge flip
conditionally; `None` flips re-read to the precise error.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest packages/core/tests/test_review.py packages/core/tests/test_candidate_decision.py packages/core/tests/test_repository.py packages/core/tests/test_sqlite_repository.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/agentic_odi_core/review.py packages/core/src/agentic_odi_core/repository.py packages/core/src/agentic_odi_core/sqlite_repository.py packages/core/tests/test_review.py
git commit -m "fix(core): candidate acceptance rolls back when the decision flip fails"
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
--head-ref origin/opencode/2026-12-11-round-027`; check `body-truth`;
update the draft PR from the plan commit.
