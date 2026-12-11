# Round 20 (survey duplicate after resolution) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `aggregate_survey` rejects a repeated respondent for the same resolved outcome — including when the rows used different reference kinds (`outcome_id` vs `outcome_statement`) — matching `plan_survey`'s rule.

**Architecture:** In `aggregate_survey`'s resolution loop, track `(outcome_id, respondent)` pairs in a seen-set and raise `ValidationError` (same message shape as `parse_survey`) on a repeat, before any aggregation. `parse_survey` and `plan_survey` unchanged.

**Tech Stack:** Python 3.10+, pytest (pure unit tests over `parse_survey`/`aggregate_survey`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-020-survey-duplicate-resolution-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–19 hunks — touch none (round 2's retention deletion ordering in `services.py` stays).
- Reuse ladder: mirror `plan_survey`'s existing resolved-id rule; no new code paths. Provenance: n/a.
- TDD: mixed-kind duplicate test watched failing first (aggregates to n=2 today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

## Review Focus

- Same respondent, same outcome, mixed ref kinds (id row + statement row): `ValidationError` naming the respondent; no aggregate produced.
- Same respondent, two different outcomes: both count (dedupe is per-outcome).
- Anonymous rows (no `respondent_id`): `row-<n>` defaults keep them distinct, as today.
- Same-kind duplicates: still rejected (existing `parse_survey` guard + new aggregate guard agree).
- Plan/commit path (`plan_survey`): unchanged behaviour, existing pins green.
- Retained inputs: a rejected import retains nothing (service-level abort before write — existing contract, unchanged).

---

### Task 1: Post-resolution duplicate check in `aggregate_survey`

**Files:**
- Modify: `packages/core/src/agentic_odi_core/survey.py:350-386` (`aggregate_survey` resolution loop)
- Test: `packages/core/tests/test_survey.py` (append near existing duplicate tests — locate them first)

**Interfaces:**
- Consumes: `SurveyResponse` (resolved `outcome_id` computed in-loop), `ValidationError` (existing import).
- Produces: unchanged `aggregate_survey(responses, *, id_by_statement, known_ids) -> SurveyImportResult` signature; raises `ValidationError` on post-resolution repeats.

- [ ] **Step 1: Locate existing duplicate tests and write the failing ones**

```python
def test_aggregate_rejects_a_respondent_who_answered_by_both_reference_kinds() -> None:
    responses = parse_survey([
        {"outcome_id": "o1", "importance": 8, "satisfaction": 4, "respondent_id": "r1"},
        {"outcome_statement": "Minimize time to onboard", "importance": 2, "satisfaction": 10, "respondent_id": "r1"},
    ])

    with pytest.raises(ValidationError, match="already answered"):
        aggregate_survey(
            responses,
            id_by_statement={"Minimize time to onboard": "o1"},
            known_ids={"o1"},
        )


def test_aggregate_allows_one_respondent_across_different_outcomes() -> None:
    # r1 answers o1 (by id) and o2 (by statement): n=1 per outcome, no error
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest packages/core/tests/test_survey.py -q`
Expected: FAIL — mixed-kind duplicate aggregates to n=2 today (reproduced live).

- [ ] **Step 3: Implement**

In `aggregate_survey`, add a `seen: set[tuple[str, str]]` beside `resolved`;
after resolving each response's `outcome_id`, key `(outcome_id,
response.respondent)`; on repeat raise
`ValidationError(f"respondent {respondent!r} already answered for {outcome_id!r}; a repeated respondent is a conflict, not an overwrite")`
(mirror `parse_survey`'s wording minus the row prefix — aggregate has no row numbers).

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest packages/core/tests/test_survey.py packages/core/tests/test_survey_input_retention.py packages/core/tests/test_trust_service.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/agentic_odi_core/survey.py packages/core/tests/test_survey.py
git commit -m "fix(core): catch duplicate respondents after survey reference resolution"
```

### Task 2: Verify and PR

**Files:**
- Modify: none planned. No docs describe the raw-ref dedupe key specifically (verify with grep; spec is the record).

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`
Expected: PASS; then `uv run python scripts/verify.py --default`
(clear `.mypy_cache` first if spurious errors appear) and report actual
outcomes.

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main --head-ref origin/opencode/2026-12-11-round-020`; check `body-truth`; update the draft PR from the plan commit; name the ps1 deferral with its reason.
