# Round 1 (stale segment laundering) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `propose_strategy` refuse to turn a stale Stage 5 segment into a fresh Stage 6 bet, and the pure builder stop fabricating a differentiated gap.

**Architecture:** Gate at the shared service layer (`ODIService.propose_strategy`) using the existing `freshness.is_stale` predicate, so MCP, Studio API, and CLI all inherit it; fix the pure builder (`strategy._differentiated`) so an empty current gap yields no bet instead of the segment's first outcome.

**Tech Stack:** Python 3.10+, pydantic models, pytest (in-memory repository).

**Spec:** `docs/superpowers/specs/2026-12-11-round-001-stale-segment-strategy-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: previous branch areas (Studio records lens, canvas id-hiding, `delegate-ready-for-dev` skill) — touch none of those files.
- Reuse ladder (`docs/architecture/reuse.md`): no new source file, no new dependency. Reuses: `freshness.is_stale`, `NoStrategyEvidenceError`. Provenance: n/a.
- Keep the existing error prefix `"No path is supported yet:"` — pinned by `apps/mcp-server/tests/test_segments.py:158`.
- TDD: every production change is preceded by a watched red test.

## Review Focus

- Rescore of only one segment outcome: the segment is stale as a whole (its verdict was derived from the older revision), so it is excluded even if another outcome still scores underserved — re-running `segment_market` is the refresh path.
- Explicit `segment_ids=[stale]`: refuse naming the segment; never silently substitute a different segment.
- Unstamped segment (`computed_at_event_id is None`, e.g. `save_segment` by hand): stale by `freshness.py:24-34`, therefore not strategy evidence.
- Fresh segments plus orphan outcomes: new-market still allowed (derived from current outcomes, not stored segments).
- Re-segment after rescore: proposing works again with the current verdict and reads fresh.

---

### Task 1: Builder never fabricates a differentiated gap

**Files:**
- Modify: `packages/core/src/agentic_odi_core/strategy.py:100-118` (`_differentiated`), `:180-195` (`_rejected_reason`)
- Test: `packages/core/tests/test_strategy.py`

**Interfaces:**
- Consumes: `_Facts.gap(segment)` (`strategy.py:94-97`) — current underserved outcomes in the segment.
- Produces: `propose_strategy(segments, jobs, outcomes) -> Strategy | None` unchanged in signature; returns `None` when the only underserved segment has no current gap (and no other path has evidence).

- [ ] **Step 1: Write the failing tests**

```python
def test_an_underserved_segment_with_no_current_gap_is_not_a_differentiated_bet() -> None:
    served_gap = _outcome("Minimize the time to rotate the secret", 9, 9, "gap")
    segment = _segment(SegmentVerdict.UNDERSERVED, ["gap"])

    assert propose_strategy([segment], [_job()], [served_gap, _SERVED]) is None
```

Plus a rejected-reason test: an underserved segment with an empty current gap
beside an overserved segment yields DISRUPTIVE, and the rejected
`differentiated` entry's `why` mentions there is no outcome that still scores
above the line.

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest packages/core/tests/test_strategy.py -q`
Expected: FAIL — a DIFFERENTIATED strategy is returned via the `outcome_ids[0]` fallback (`strategy.py:107-109`).

- [ ] **Step 3: Implement the minimal builder fix**

In `_differentiated`, replace the fallback with the current gap only:
`gap = facts.gap(segment)`; `if not gap: continue`. In `_rejected_reason`
for DIFFERENTIATED, when underserved segments exist but none has a current
gap, return a reason stating no outcome still scores above the line.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest packages/core/tests/test_strategy.py -q`
Expected: PASS (all pre-existing strategy tests still green).

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/agentic_odi_core/strategy.py packages/core/tests/test_strategy.py
git commit -m "fix(core): do not fabricate a differentiated gap from a stale verdict"
```

### Task 2: Service refuses stale segments as strategy evidence

**Files:**
- Modify: `packages/core/src/agentic_odi_core/services.py:2575-2612` (`propose_strategy`, `_segments_in_scope` unchanged)
- Test: `packages/core/tests/test_segments_service.py`

**Interfaces:**
- Consumes: `is_stale(artifact, current_event_id)` (`freshness.py:24`), `self.repo.last_input_event_id()`, `NoStrategyEvidenceError` (`services.py:226`).
- Produces: `ODIService.propose_strategy(segment_ids=None, job_id=None) -> Strategy` — raises `NoStrategyEvidenceError` naming staleness and `segment_market` when the in-scope segments are stale (explicit or by exclusion); signature unchanged.

- [ ] **Step 1: Write the failing tests**

```python
def test_propose_strategy_refuses_a_stale_segment_instead_of_laundering_it_fresh(
    seeded: tuple[ODIService, str],
) -> None:
    service, _ = seeded
    segment = service.segment_market()[0]
    for outcome_id in segment.outcome_ids:
        service.update_outcome(outcome_id, {"satisfaction": 9})

    assert service.get_segment(segment.id).stale is True
    with pytest.raises(NoStrategyEvidenceError, match="stale"):
        service.propose_strategy()
    assert service.get_strategy() is None
```
Companions: explicit `segment_ids=[stale]` refusal; re-segment then propose
succeeds with the current verdict and `stale is False`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest packages/core/tests/test_segments_service.py -q -k stale`
Expected: FAIL — a fresh DIFFERENTIATED strategy is persisted (`stale=False`).

- [ ] **Step 3: Implement the service gate**

In `propose_strategy`: read `stamp` once; partition in-scope segments with
`is_stale(segment, stamp)`; if `segment_ids` was given and any requested
segment is stale, raise `NoStrategyEvidenceError` naming it and the remedy;
otherwise build from fresh segments only, and when the builder finds no path
append the stale count + "re-run segment_market" remedy to the existing
`NoStrategyEvidenceError` message (keeping its prefix and final sentence
intact for the no-stale case). Update the docstring to state the gate.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest packages/core/tests/test_segments_service.py packages/core/tests/test_strategy.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/agentic_odi_core/services.py packages/core/tests/test_segments_service.py
git commit -m "fix(core): refuse stale segments as strategy evidence"
```

### Task 3: Verify, docs, and PR

**Files:**
- Modify: `docs/architecture/odi-contract.md` (Stage 6 freshness note) only if it describes the Stage 5 → 6 contract; otherwise the spec above is the record.
- No README edit by hand (generated blocks: `scripts/docs_index.py --write` if the generator names the change).

- [ ] **Step 1: Full changed-slice verification**

Run: `uv run python scripts/verify.py --changed`
Expected: PASS. Then, before marking the PR ready for review:
`uv run python scripts/verify.py --default` (report honestly which tiers ran).

- [ ] **Step 2: Cross-package tests for the touched contract**

Run: `uv run pytest apps/mcp-server/tests/test_segments.py apps/studio-api/tests/test_studio_segments.py apps/cli/tests/test_segments_cli.py -q`
Expected: PASS — adapters inherit the service gate unchanged.

- [ ] **Step 3: Keep the PR body true**

Regenerate the diff summary with `uv run python scripts/pr_guards.py diff-summary --base-ref origin/main`, update the draft PR body (including the Reuses block and verification tiers), and convert the PR out of draft only after `--default` passes.
