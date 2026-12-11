# Round 28 (cron dom/dow + Feb-29) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** `compute_next_run` applies the standard cron day rule (OR when both dom and dow are restricted) and finds Feb-29 schedules via day-stepping over a multi-year horizon; impossible dates still raise `ValueError`.

**Architecture:** `_parse_cron` returns restricted flags for the two day fields; `_cron_matches` gains the OR day rule; the cron search in `compute_next_run` iterates days (month + day rule), then sorted hour/minute sets within a matching day, over ~9 years, converting `now` via `astimezone(utc)`.

**Tech Stack:** Python 3.10+, pytest (`packages/core/tests/test_schedule.py`, `test_scheduled_work.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-028-cron-dom-dow-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–27 hunks (none touched `schedule.py`; round 21/24 validation rounds touched scheduled-work *records*, not scheduling math).
- Reuse ladder: existing `_parse_field` sets + aliases; no croniter adoption. Provenance: n/a.
- TDD: RED tests watched failing first (2026-06-01 instead of 2026-01-01; Feb-29 raises).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- Both-restricted: `0 0 1 * 1` from 2025-12-31 → 2026-01-01 (dom wins); `0 0 15 * 5` → 2026-01-02 (dow wins).
- Single-restricted unchanged: Mondays-only and 1st-only pins stay green.
- `0 0 29 2 *` from 2026-03-01 → 2028-02-29 (no raising); `0 0 31 2 *` still raises `ValueError`.
- `is_due` and scheduled-work flows unchanged.

---

### Task 1: RED tests in `test_schedule.py`

**Files:**
- Modify: `packages/core/tests/test_schedule.py`

**Interfaces:**
- Consumes: `compute_next_run`.
- Produces: failing pins for OR-rule, Feb-29 horizon, impossible-date refusal.

- [ ] **Step 1: Write the failing tests**

```python
def test_dom_and_dow_both_restricted_fires_on_the_dom():
    result = compute_next_run("0 0 1 * 1", now=_utc(2025, 12, 31, 0, 0))
    assert result == _utc(2026, 1, 1, 0, 0)

def test_dom_and_dow_both_restricted_fires_on_the_dow():
    result = compute_next_run("0 0 15 * 5", now=_utc(2025, 12, 31, 0, 0))
    assert result == _utc(2026, 1, 2, 0, 0)

def test_feb_29_schedule_is_found_years_ahead():
    result = compute_next_run("0 0 29 2 *", now=_utc(2026, 3, 1, 0, 0))
    assert result == _utc(2028, 2, 29, 0, 0)

def test_impossible_date_still_raises():
    with pytest.raises(ValueError):
        compute_next_run("0 0 31 2 *", now=_utc(2026, 3, 1, 0, 0))
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest packages/core/tests/test_schedule.py -q`
Expected: FAIL — dom/dow returns June/May dates; Feb-29 raises `ValueError`.

- [ ] **Step 3: Implement flags + OR rule + day-stepping**

`schedule.py`: `_parse_cron` returns restricted flags; `_cron_matches`
applies the day rule; `compute_next_run` day-steps ≤9 years with
sorted hour/minute within matching days; `now` converted via
`astimezone(timezone.utc)`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest packages/core/tests/test_schedule.py packages/core/tests/test_scheduled_work.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/agentic_odi_core/schedule.py packages/core/tests/test_schedule.py
git commit -m "fix(core): cron dom/dow OR rule and multi-year scheduling horizon"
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
--head-ref origin/opencode/2026-12-11-round-028`; check `body-truth`;
update the draft PR from the plan commit.
