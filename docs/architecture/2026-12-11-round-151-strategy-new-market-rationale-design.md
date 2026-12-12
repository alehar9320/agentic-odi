# Round 151 — strategy rejected-path rationale is false when orphan outcomes exist

## The flaw

`_rejected_reason`'s NEW_MARKET branch
(`packages/core/src/agentic_odi_core/strategy.py:203-204`) states the exact
opposite of the condition it guards:

```python
if facts.orphans:
    return "the job those outcomes describe is already in the store, so the market is not new"
```

By construction `_Facts.orphans` holds outcomes whose `job_id` is **not** in
the store's known jobs — so when this branch fires, the sentence is false.
Verified first-hand on `origin/main` (underserved segment + served outcome
+ one orphan `job_id="gone"`):

```
propose_strategy(...) -> kind: DIFFERENTIATED
rejected new_market why: 'the job those outcomes describe is already in the
store, so the market is not new'
```

The flagship Stage-6 output misstates why a viable path was rejected: the
new-market path *was* available (orphans exist — that is precisely its
evidence) and lost on priority in evidence order (differentiated →
disruptive → new-market), not on existence. The rejected-paths list exists
so a strategy review can see exactly that reasoning; recording a false
existence claim misleads the review the list exists to inform. The
existing pin (`test_strategy.py:132-139`) only covers the no-orphans branch,
where both messages contain "already in the store", masking the bug; the
differentiated-beats-new-market scenario at line 110 never asserts the
`why`.

Screening: `strategy.py` is touched by R001 (differentiated gap-fallback +
differentiated rejected-reason) and R116 (overserved empty/stale guards) —
both diffs read/grepped: neither touches the NEW_MARKET branch (lines
203-208). Exact-phrase search across all round diffs for the false sentence:
no hits.

## Root cause

The two NEW_MARKET rejection messages were written as existence claims for
both branches, but only the no-orphans branch is an existence claim. The
orphans-present branch is a *priority* outcome (the path was viable and
ranked below the chosen builder in `_BUILDERS` order), and its message
describes the opposite state of the world from the guard condition that
selected it — a copy symmetry between the two return strings that inverts
the truth in one direction.

## Decision

State the priority truth in the orphans-present branch, leave the
no-orphans existence claim byte-identical:

```python
if facts.orphans:
    return "orphaned outcomes exist, but another path has stronger evidence right now"
```

- Wording mirrors the DIFFERENTIATED branch's existing priority fallback
  ("another path has stronger evidence right now", line ~195), so the
  rejected list reads consistently whichever path won.
- The no-orphans return ("every outcome maps to a job already in the
  store, so there is no job that is entirely unaddressed") is unchanged —
  its existing pin asserting "already in the store" stays green and now
  pins only the branch where the claim is true.
- No builder, ordering, or selection logic changes: only the recorded
  rationale for one already-rejected path becomes true.

## Atomic steps

1. RED pin in `packages/core/tests/test_strategy.py`: orphan-present
   differentiated win → new_market rejection does **not** claim the job is
   already in the store and instead names the priority loss; no-orphans
   pin unchanged. Confirm the false sentence first.
2. GREEN in `strategy.py`: replace the orphans-present return string with
   the priority wording above.
3. Run strategy suite + `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The DIFFERENTIATED branch's existing priority-fallback phrasing in the same
function. No new helper, no new dependency.
