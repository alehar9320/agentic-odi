# Round 23 (mapping explicit links) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** `HeuristicProposalStrategy` honors explicit `Evidence.job_id`/`step_id` links authoritatively: a dangling explicit job routes unmatched (never lexically re-routed), and an explicit step wins over lexical overlap only when it belongs to the routed job.

**Architecture:** Two small branches in `mapping.py`: in `_route_to_job`, after the found-scan, return `(None, None)` when `evidence.job_id` was set but not found (before any term-overlap work); in `_route_to_step`, before lexical scoring, resolve `evidence.step_id` against the routed job's steps and return it or `None`.

**Tech Stack:** Python 3.10+, pytest (`packages/core/tests/test_outcome_mapping.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-023-mapping-explicit-links-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–22 hunks (none touched `mapping.py` routing; round 21/PR #1474 touched repository update validation only).
- Reuse ladder: the routers' existing unmatched returns and candidate scans; `approve_proposal`'s existing `None`-job refusal downstream. No new dependency. Provenance: n/a.
- TDD: RED tests watched failing first (proposal routed to job-B / step-B despite explicit links).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- Explicit job missing from candidates → `(None, None)`; proposal `job_id is None` (approval then refuses cleanly, existing service behavior).
- Explicit step on the routed job → wins over a stronger lexical sibling.
- Explicit step missing, or belonging to another job → `step_id is None`, never the lexical step.
- Regressions: found explicit job with zero overlap still routes; unlinked evidence still routes lexically (existing pins green).

---

### Task 1: RED tests in `test_outcome_mapping.py`

**Files:**
- Modify: `packages/core/tests/test_outcome_mapping.py` (`_evidence`/`_job`/`_step` helpers already support `job_id`/`step_id` overrides)

**Interfaces:**
- Consumes: `HeuristicProposalStrategy.propose` and `_route_to_job`.
- Produces: failing tests pinning authoritative explicit links.

- [ ] **Step 1: Write the failing tests**

```python
def test_evidence_linked_to_a_missing_job_is_unmatched_not_rerouted():
    strategy = HeuristicProposalStrategy()
    jobs = [_job("Rotate production secrets")]
    evidence = _evidence(job_id="job-A-MISSING")
    assert strategy._route_to_job(evidence, jobs) == (None, None)
    proposal = strategy.propose(evidence, jobs, [])
    assert proposal is not None and proposal.job_id is None


def test_explicit_step_is_honored_over_lexical_overlap():
    strategy = HeuristicProposalStrategy()
    jobs = [_job("Rotate production secrets")]
    steps = [
        _step("Unrelated zebra gardening", step_id="sA"),
        _step("Rotate production secrets", step_id="sB"),
    ]
    evidence = _evidence(job_id="j1", step_id="sA")
    proposal = strategy.propose(evidence, jobs, steps)
    assert proposal is not None and proposal.step_id == "sA"


def test_explicit_step_from_another_job_is_not_substituted():
    strategy = HeuristicProposalStrategy()
    jobs = [_job("Rotate production secrets")]
    steps = [
        _step("Other job step", step_id="sX", job_id="other-job"),
        _step("Rotate production secrets", step_id="sB"),
    ]
    evidence = _evidence(job_id="j1", step_id="sX")
    proposal = strategy.propose(evidence, jobs, steps)
    assert proposal is not None and proposal.step_id is None
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest packages/core/tests/test_outcome_mapping.py -q`
Expected: FAIL — proposals route to the lexical job/step despite explicit links.

- [ ] **Step 3: Implement the explicit branches**

`mapping.py`: in `_route_to_job`, if `evidence.job_id is not None` and the
scan found nothing, return `(None, None)` before term extraction. In
`_route_to_step`, after restricting to the routed job's steps, if
`evidence.step_id is not None`, return that step's id when present in
`job_steps`, else `None`; keep the lexical path only for unlinked evidence.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest packages/core/tests/test_outcome_mapping.py -q`
Expected: PASS (including the existing linked-job and lexical pins).

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/agentic_odi_core/mapping.py packages/core/tests/test_outcome_mapping.py
git commit -m "fix(core): evidence proposals honor explicit job and step links"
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
--head-ref origin/opencode/2026-12-11-round-023`; check `body-truth`;
update the draft PR from the plan commit.
