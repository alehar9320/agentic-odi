# Round 3 (missing count dimension classified as measured) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `classify_confidence` returns `"none"` when either sample-count dimension is unknown, instead of `"measured"`/`"thin"` from the known dimension alone.

**Architecture:** One guard in `classify_confidence` (`trust.py`): after the estimate/no-score guard, an absent `importance_n` or `satisfaction_n` short-circuits to `"none"`; both-present cases keep the existing weakest-dimension threshold. No change to `evaluation.n_advisory`.

**Tech Stack:** Python 3.10+, pytest (pure unit tests over `Outcome` fixtures).

**Spec:** `docs/superpowers/specs/2026-12-11-round-003-missing-count-not-measured-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: PR #1448 (Stage 6 strategy) and PR #1449 (`update_outcome` ordering, `test_trust_service.py`) — touch neither.
- Reuse ladder: no new source file, no new dependency. Reuses: existing threshold logic in `classify_confidence`. Provenance: n/a.
- TDD: asymmetric tests are watched failing before the guard exists.

## Review Focus

- `importance_n=40, satisfaction_n=None` (survey): was `"measured"`, must be `"none"`.
- Symmetric `importance_n=None, satisfaction_n=40` (survey): was `"measured"`, must be `"none"`.
- Both present but small on one side (`40/2`): stays `"thin"` — existing pin `test_the_weakest_dimension_bounds_the_class` must stay green.
- Both present large (`40/40`): stays `"measured"` — existing pin stays green.
- Both absent (survey label only): stays `"none"` — existing pin `test_a_survey_label_alone_is_not_evidence` stays green.
- Honest ranking: an asymmetric outcome must rank in the none group, below a genuine thin survey.

---

### Task 1: Regression tests — unknown dimension is none

**Files:**
- Modify: `packages/core/tests/test_trust_seams.py` (append after `test_the_weakest_dimension_bounds_the_class`, line 109-112)
- Consumes: `_outcome(**overrides)` helper (same file, line 34), `classify_confidence`, `rank_outcomes_honestly` (already imported).
- Produces: three pinned behaviors for Task 2.

- [ ] **Step 1: Write the failing tests**

```python
def test_a_missing_satisfaction_count_cannot_be_measured() -> None:
    outcome = _outcome(score_method="survey", importance_n=40)

    assert classify_confidence(outcome) == "none"


def test_a_missing_importance_count_cannot_be_measured() -> None:
    outcome = _outcome(score_method="survey", satisfaction_n=40)

    assert classify_confidence(outcome) == "none"


def test_an_unknown_dimension_ranks_with_none_not_measured() -> None:
    asymmetric = _outcome(id="asym", score_method="survey", importance_n=40)
    thin = _outcome(id="thin", score_method="survey", importance_n=2, satisfaction_n=2)

    assert [o.id for o in rank_outcomes_honestly([asymmetric, thin])] == ["thin", "asym"]
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest packages/core/tests/test_trust_seams.py -q`
Expected: FAIL — both asymmetric outcomes classify `"measured"` today; the ranking test puts `asym` first. All 29 pre-existing tests pass.

- [ ] **Step 3: Hold the red tests uncommitted** (they land with the fix in Task 2 Step 4).

### Task 2: Unknown dimension bounds the class to none

**Files:**
- Modify: `packages/core/src/agentic_odi_core/trust.py:226-234` (`classify_confidence`)
- Test: `packages/core/tests/test_trust_seams.py`

**Interfaces:**
- Consumes: `outcome.importance_n`, `outcome.satisfaction_n`, `MEASURED_SAMPLE_THRESHOLD` (all existing).
- Produces: unchanged `classify_confidence(outcome: Outcome) -> ConfidenceClass` signature.

- [ ] **Step 1: Implement the minimal guard**

Replace the present-counts collection with: after the estimate/no-score
guard, `if outcome.importance_n is None or outcome.satisfaction_n is None:
return "none"`, then `smallest = min(outcome.importance_n,
outcome.satisfaction_n)` and the existing threshold return. Keep/extend
the weakest-dimension comment to name the unknown-dimension rule.

- [ ] **Step 2: Run tests to verify they pass**

Run: `uv run pytest packages/core/tests/test_trust_seams.py -q`
Expected: PASS (32 tests: 29 pre-existing + 3 new).

- [ ] **Step 3: Run the wider core suite**

Run: `uv run pytest packages/core/tests -q`
Expected: PASS — watch for any pre-existing test that constructed an
asymmetric outcome and expected measured/thin; if one fails, it was pinning
the flaw and must be updated deliberately with a note in the PR body.

- [ ] **Step 4: Commit**

```bash
git add packages/core/src/agentic_odi_core/trust.py packages/core/tests/test_trust_seams.py
git commit -m "fix(core): an unknown count dimension cannot classify as measured"
```

### Task 3: Verify and PR

**Files:**
- Modify: none planned. `evaluation.py` docstring already states the contract this restores; no README hand-edit (generated blocks only via `scripts/docs_index.py --write` if the generator names this change).

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`
Expected: PASS. (Sandbox disk is nearly full: free `/tmp/pytest-of-agent` between runs if `No space left on device` appears; never delete other worktrees.)

- [ ] **Step 2: Merge-review tier**

Run: `uv run python scripts/verify.py --default`
Expected: PASS before converting the PR out of draft.

- [ ] **Step 3: Keep the PR body true**

Generate the diff summary with `uv run python scripts/pr_guards.py diff-summary --base-ref origin/main`; check `pr_guards.py body-truth`; update the draft PR; list tiers ran/skipped honestly.
