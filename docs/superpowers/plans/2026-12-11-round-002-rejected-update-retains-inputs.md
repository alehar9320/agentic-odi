# Round 2 (rejected update deleting retained inputs) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A rejected `update_outcome` leaves the retained paired survey inputs (and the band they reproduce) untouched; an accepted score/method change still deletes them with the band.

**Architecture:** Reorder one side effect in `ODIService.update_outcome`: flag input invalidation in the existing band-clearing branch, run `repo.update_outcome`, and call `delete_survey_input_set` only after that write succeeds — mirroring `_retain_inputs`' "only after the outcome write succeeded" rule.

**Tech Stack:** Python 3.10+, pydantic, pytest (in-memory + SQLite repositories in the core suite).

**Spec:** `docs/superpowers/specs/2026-12-11-round-002-rejected-update-retains-inputs-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: PR #1448 areas (Stage 6 strategy gate, `strategy.py`, Stage 6 guidance) — touch none of those hunks.
- Reuse ladder: no new source file, no new dependency. Reuses: `delete_survey_input_set`, the `_retain_inputs` ordering pattern. Provenance: n/a.
- TDD: the regression test is watched failing before the fix exists.

## Review Focus

- Rejected via `satisfaction_n=0` with a satisfaction change: same ordering hole, inputs must also survive.
- Accepted score change: inputs are deleted and the band cleared (existing `test_get_outcome_interval_clears_a_band_when_the_score_is_edited` plus a new inputs assertion).
- Method-only change (`score_method` switch) on a banded outcome: accepted write still deletes inputs; rejected write retains them.
- SQLite repository: the `SURVEY_INPUTS_DELETED` event must appear only for accepted invalidations (replay order OUTCOME_UPDATED then SURVEY_INPUTS_DELETED); covered by running the core suite's SQLite-backed tests.
- Update that changes neither score nor method: inputs untouched in both outcomes (no invalidation flag).

---

### Task 1: Regression tests — rejected retains, accepted deletes

**Files:**
- Modify: `packages/core/tests/test_trust_service.py` (append after `test_a_score_edit_clears_the_stale_band`, line 136)
- Consumes: `_service_with_job`, `_rows` helpers in the same file; `service.import_survey`, `service.get_outcome_inputs`, `service.get_outcome_interval`.
- Produces: two pinned behaviors relied on by Task 2.

- [ ] **Step 1: Write the failing tests**

```python
def test_a_rejected_update_does_not_delete_retained_survey_inputs() -> None:
    service, job_id = _service_with_job()
    outcome = service.add_outcome(
        job_id, "Minimize the time to publish when a plugin is ready.", 7.0, 3.0,
    )
    service.import_survey(_rows(outcome.id, 40, importance=8.0, satisfaction=4.0))
    assert service.get_outcome_inputs(outcome.id) is not None

    with pytest.raises(Exception):
        service.update_outcome(outcome.id, {"importance": 9.0, "importance_n": 0})

    unchanged = service.get_outcome(outcome.id)
    assert unchanged is not None and unchanged.importance == 8.0
    assert service.get_outcome_interval(outcome.id) is not None
    inputs = service.get_outcome_inputs(outcome.id)
    assert inputs is not None and len(inputs) == 40


def test_an_accepted_score_edit_deletes_the_retained_survey_inputs() -> None:
    # same seed; update_outcome(id, {"importance": 9.0}) succeeds
    # assert get_outcome_inputs(...) is None and get_outcome_interval(...) is None


def test_a_rejected_satisfaction_update_does_not_delete_retained_inputs() -> None:
    # same seed; update_outcome(id, {"satisfaction": 9.0, "satisfaction_n": 0}) raises
    # assert importance/satisfaction unchanged, band present, 40 inputs retained


def test_an_accepted_method_change_deletes_the_retained_survey_inputs() -> None:
    # same seed; update_outcome(id, {"score_method": "import"}) succeeds
    # assert get_outcome_inputs(...) is None and get_outcome_interval(...) is None
```

Note: `pytest.raises(Exception)` because the rejection surfaces as pydantic
`ValidationError` from the repository today; do not widen the service error
surface in this round (see spec non-goals).

- [ ] **Step 2: Run tests to verify the rejected-update test fails**

Run: `uv run pytest packages/core/tests/test_trust_service.py -q`
Expected: FAIL on `test_a_rejected_update_does_not_delete_retained_survey_inputs`
(inputs are `None` after the rejected write); the accepted-delete companion passes already.

- [ ] **Step 3: Commit the red tests with the plan? No — hold.** Tests land
in the same commit chain as the fix per Task 2 Step 5; do not commit red.

### Task 2: Move the deletion after the accepted write

**Files:**
- Modify: `packages/core/src/agentic_odi_core/services.py:654-677` (`update_outcome` band-clearing branch and the `repo.update_outcome` call)
- Test: `packages/core/tests/test_trust_service.py`

**Interfaces:**
- Consumes: `Repository.delete_survey_input_set(outcome_id) -> bool` (both implementations), existing `existing`/`res` outcomes.
- Produces: unchanged `ODIService.update_outcome(outcome_id, updates, note=None) -> Outcome` signature; side-effect ordering only.

- [ ] **Step 1: Implement the ordering fix**

In the band-clearing branch, replace the immediate
`self.repo.delete_survey_input_set(outcome_id)` with a local flag
(e.g. `invalidate_inputs = True`, initialised `False` before the branch).
After `res = self.repo.update_outcome(outcome_id, updates)` and the
`if not res: raise OutcomeNotFoundError(outcome_id)` check, add:
`if invalidate_inputs: self.repo.delete_survey_input_set(outcome_id)`.
Update the adjacent comment to state deletion follows the accepted write.

- [ ] **Step 2: Run tests to verify they pass**

Run: `uv run pytest packages/core/tests/test_trust_service.py -q`
Expected: PASS (both new tests; all 15 pre-existing trust tests still green).

- [ ] **Step 3: Run the wider core suite**

Run: `uv run pytest packages/core/tests -q`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add packages/core/src/agentic_odi_core/services.py packages/core/tests/test_trust_service.py
git commit -m "fix(core): a rejected update must not delete retained survey inputs"
```

### Task 3: Verify, docs, and PR

**Files:**
- Modify: none planned. `docs/architecture/odi-contract.md` does not describe this ordering; the spec is the record. No README hand-edit (generated blocks via `scripts/docs_index.py --write` only if the generator names this change).

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`
Expected: PASS. Note the sandbox disk is nearly full: if `pytest` dies with
`No space left on device`, free regenerable caches (`/tmp/pytest-of-agent`,
`~/.cache/uv`) and re-run — do not delete other worktrees' trees.

- [ ] **Step 2: Merge-review tier**

Run: `uv run python scripts/verify.py --default`
Expected: PASS before converting the PR out of draft.

- [ ] **Step 3: Keep the PR body true**

Generate the diff summary with
`uv run python scripts/pr_guards.py diff-summary --base-ref origin/main`,
check with `pr_guards.py body-truth`, update the draft PR created from the
plan commit, list tiers ran/skipped honestly.
