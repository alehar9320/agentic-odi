# Round 40 (StoreScoreSampler sample size) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** `StoreScoreSampler.sample` reports `sample_size = min(importance_n, satisfaction_n)` when both counts are stored and the method is not `estimate`; otherwise `None` (unknown, never fabricated).

**Architecture:** One tested helper/derivation inside `StoreScoreSampler.sample` in `spine_stages.py`, mirroring `trust.classify_confidence`'s weakest-dimension conditions. Consumers unchanged.

**Tech Stack:** Python 3.10+, pytest (`packages/core/tests/test_spine_stages.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-040-score-sampler-sample-size-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–39 hunks (verified: no round branch touched `spine_stages.py`; round 3 touched `trust.classify_confidence`, the precedent reused here).
- Reuse ladder: `classify_confidence` weakest-dimension rule; existing `ScoreSample` shape. No new dependency. Provenance: n/a.
- TDD: RED tests watched failing first (survey both-counts samples as `None`).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- Survey/import with both counts → `min(n)` (weakest dimension), importance/satisfaction/opportunity unchanged.
- One count missing → `None`; estimate (counts 1/1) → `None`; no counts → `None` (existing pin green).
- Unknown outcome still raises `SpineStageError` (existing pin green).

---

### Task 1: RED tests in `test_spine_stages.py`

**Files:**
- Modify: `packages/core/tests/test_spine_stages.py` (seed outcomes via `repo.add_outcome` with an `Outcome` carrying counts; existing fixture style)

**Interfaces:**
- Consumes: `StoreScoreSampler.sample`, `Outcome` counts fields.
- Produces: failing pins for weakest-dimension sample size.

- [ ] **Step 1: Write the failing tests**

```python
def test_sampler_reports_the_weakest_dimension_as_sample_size(repo):
    outcome = Outcome(id="measured", job_id="j", statement="Minimize x",
                      importance=8.0, satisfaction=4.0,
                      importance_n=137, satisfaction_n=42, score_method="survey")
    repo.add_outcome(outcome)
    assert StoreScoreSampler(repo).sample(outcome.id).sample_size == 42

def test_sampler_sample_size_is_none_when_a_count_is_missing(repo):
    outcome = Outcome(id="thin", job_id="j", statement="Minimize x",
                      importance_n=137, score_method="survey")
    repo.add_outcome(outcome)
    assert StoreScoreSampler(repo).sample(outcome.id).sample_size is None

def test_sampler_sample_size_is_none_for_estimates(repo):
    outcome = Outcome(id="est", job_id="j", statement="Minimize x",
                      importance_n=1, satisfaction_n=1, score_method="estimate")
    repo.add_outcome(outcome)
    assert StoreScoreSampler(repo).sample(outcome.id).sample_size is None
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest packages/core/tests/test_spine_stages.py -q`
Expected: FAIL — both-counts survey samples as `None` instead of 42.

- [ ] **Step 3: Implement the derivation**

`spine_stages.py` `StoreScoreSampler.sample`: compute
`sample_size = min(importance_n, satisfaction_n)` iff both counts are not
`None` and `score_method != "estimate"`, else `None`; cite
`classify_confidence`'s weakest-dimension rule in a comment.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest packages/core/tests/test_spine_stages.py packages/core/tests/test_spine.py packages/core/tests/test_spine_end_to_end.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/agentic_odi_core/spine_stages.py packages/core/tests/test_spine_stages.py
git commit -m "fix(core): score sampler reports the weakest-dimension sample size"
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
--head-ref origin/opencode/2026-12-11-round-040`; check `body-truth`;
update the draft PR from the plan commit.
