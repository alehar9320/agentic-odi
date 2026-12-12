# Round 116 — `propose_strategy` fabricates a zero-bet DISRUPTIVE strategy from a stale overserved segment

## The flaw

`_disruptive` (`packages/core/src/agentic_odi_core/strategy.py:121-151`)
returns a persisted strategy for the first overserved segment without ever
checking that the segment's outcomes still exist. `_Facts.of` line 90
collects overserved segments with no `outcome_ids` guard at all — unlike its
twin `underserved` on line 88, which requires `segment.outcome_ids`.
Verified first-hand on `origin/main`:

```
propose_strategy([Segment(OVERSERVED, outcome_ids=[])], [job], [])
  -> DISRUPTIVE segment=S1 bets=[] thesis="...already get an outcome with no score yet..."
propose_strategy([Segment(OVERSERVED, outcome_ids=['gone-1'])], [job], [])
  -> DISRUPTIVE segment=S2 bets=[]
propose_strategy([stale(gone), real(O1)], [job], [O1])
  -> DISRUPTIVE segment=stale bets=[]        (the real segment is never reached)
propose_strategy([real(O1)], [job], [O1])    -> disruptive with one real bet (control)
```

Phantom ids are reachable in normal use: `delete_outcome` removes the
outcome but leaves its id in `segment.outcome_ids`, so a segment can cite
evidence that no longer exists while its verdict still says overserved.
The service layer (`services.py:2592-2593`) persists whatever
`build_strategy` returns and only raises `NoStrategyEvidenceError` on
`None` — so the fabricated zero-bet strategy is durably stored and reported
as the recommendation. This is the exact fabrication Stage 6 exists to
prevent ("inventing a bet is the fabrication this stage exists to avoid",
`propose_strategy` docstring), and Round 1 already hardened the twin path:
`_differentiated` got the `if not gap: continue` guard, `_disruptive` was
left behind.

Screening: `strategy.py` is touched by exactly one prior round — Round 001
(`_differentiated`/`_rejected_reason` only; diff read). No prior round
touches `_disruptive` or the overserved filter.

## Root cause

Asymmetric evidence guards. The underserved path requires (a) non-empty
`outcome_ids` in `_Facts.of` and (b) a non-empty resolved gap before
building. The overserved path requires neither: it takes
`facts.overserved[0]` verbatim and derives `owned` from whatever outcomes
still exist — possibly none — then still returns a thesis (with
`_statement(None)` inventing "an outcome with no score yet") and an empty
`bets` list as a recommendation.

## Decision

Two layers, mirroring the underserved path's existing discipline:

1. `_Facts.of`: the overserved comprehension requires a non-empty
   `outcome_ids` **and** at least one id that resolves to an outcome in the
   store. A segment whose evidence was deleted is not evidence, so it does
   not count as overserved for strategy purposes (and
   `_rejected_reason(DISRUPTIVE)`'s "none of the segments is overserved"
   stays truthful).
2. `_disruptive`: iterate overserved segments and take the first with a
   non-empty resolved `owned` list; if none qualifies, return `None`.
   Defense in depth so the builder never returns a bet-free strategy even
   if `_Facts` construction changes later.

With no qualifying overserved segment and no other path, `propose_strategy`
returns `None` and the service raises `NoStrategyEvidenceError` — the
honest answer. A stale first segment no longer shadows a real second one.

## Atomic steps

1. Add failing pins to `packages/core/tests/test_strategy.py`: overserved
   with empty `outcome_ids` → `None`; overserved with phantom ids → `None`;
   stale-first + real-second → DISRUPTIVE on the real segment with non-empty
   bets; rejected reason for DISRUPTIVE when only stale overserved segments
   exist (via a chosen NEW_MARKET path or direct `_rejected_reason` coverage
   if already pinned patterns allow).
2. Apply the `_Facts.of` overserved filter and the `_disruptive` owned guard.
3. Run strategy tests + `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The underserved path's evidence discipline from Round 1 (non-empty ids +
resolved-evidence requirement before building). No new file, no new
dependency, no model change.
