# Round 57 (outcome guardrail bypasses) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:running-strong (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** Solution nouns are detected at word boundaries regardless of punctuation/plurals; `update_outcome` validates the merged claim check via `require_claim_check` (blank answers refused identically to add); `ClaimCheck.verified` and `assert_asked_before_scoring` treat whitespace-only answers as no answer.

**Architecture:** Precompiled `\b{noun}(?:s|es)?\b` patterns in `evaluate_outcome_statement`; merged-claim-check validation in `ODIService.update_outcome`; `any(a.strip() ...)` in `ClaimCheck.verified`; explicit blank refusal in `assert_asked_before_scoring` before the substring test.

**Tech Stack:** Python 3.10+, pytest (evaluation + services/proposal suites).

**Spec:** `docs/superpowers/specs/2026-12-11-round-057-outcome-guardrail-bypasses-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–56 hunks (verified: no round branch touched these guardrail sites; round 48 touched proposal creation, not statement/claim validation).
- Reuse ladder: `_find_unit_of_measure` boundary idiom; existing `require_claim_check`. No new dependency. Provenance: n/a.
- TDD: RED tests watched failing first (punctuated/plural nouns valid; blank-answer update persists verified).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- `dashboard,` / `dashboards` / `dashboard.` / `dashboard-driven` statements all refused as `solution_nouns`; clean outcome statements still valid (existing pins green).
- `update_outcome` with blank answer → `ClaimCheckError`, record unchanged; with honest answer persists and reads verified.
- `ClaimCheck(answers=["   "]).verified is False` (direct model construction).
- `assert_asked_before_scoring` blank answer → `ScoreBeforeQuestionsError` naming the blank answer.
- Add-path behavior byte-identical.

---

### Task 1: RED tests (evaluation + services suites)

**Files:**
- Modify: the evaluation suite covering `evaluate_outcome_statement` and the service suite covering `update_outcome`/`add_outcome` claim checks (locate via grep; likely `test_evaluation.py` + `test_services*.py`/`test_outcome_validation.py`)

**Interfaces:**
- Consumes: `evaluate_outcome_statement`, `ODIService.update_outcome`, `ClaimCheck`, `assert_asked_before_scoring`.
- Produces: failing bypass pins.

- [ ] **Step 1: Write the failing tests**

```python
@pytest.mark.parametrize("statement", [
    "Minimize the time it takes to review the dashboard, when a customer signs up.",
    "Minimize the time it takes to review the dashboards when a customer signs up.",
    "Minimize the time it takes to review the dashboard-driven workflows when a customer signs up.",
])
def test_solution_nouns_are_detected_despite_punctuation_and_plurals(statement):
    verdict = evaluate_outcome_statement(statement)
    assert not verdict["valid"]
    assert any(c["id"] == "solution_nouns" and not c["ok"] for c in verdict["checks"])

def test_update_outcome_refuses_blank_claim_check_answers(service, outcome):
    with pytest.raises(ClaimCheckError):
        service.update_outcome(outcome.id, {"claim_check": {"asked": ["How often?"], "answers": ["   "]}})

def test_claim_check_with_only_blank_answers_is_not_verified():
    assert ClaimCheck(asked=["How often?"], answers=["   "]).verified is False
```
Plus an `assert_asked_before_scoring` blank-answer pin in the evaluation suite.

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest <eval suite> <services suite> -q`
Expected: FAIL — punctuated/plural statements valid; blank-answer update persists with `verified=True`.

- [ ] **Step 3: Implement the three closures**

`evaluation.py`: precompiled boundary patterns for solution nouns;
blank-answer refusal in `assert_asked_before_scoring`.
`models.py`: `verified = any(answer.strip() for answer in self.answers)`.
`services.py` `update_outcome`: merged `require_claim_check` before write.

- [ ] **Step 4: Run tests to verify they pass**

Run: both suites above. Expected: PASS (existing valid-statement pins green).

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/agentic_odi_core/evaluation.py packages/core/src/agentic_odi_core/models.py packages/core/src/agentic_odi_core/services.py <test files>
git commit -m "fix(core): outcome guardrails resist punctuation, plurals, and blank answers"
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
--head-ref origin/opencode/2026-12-11-round-057`; check `body-truth`;
update the draft PR from the plan commit.
