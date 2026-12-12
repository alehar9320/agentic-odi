# Round 71 — Stale confidence band served as fresh, point score outside the band

## The flaw

Two halves, reproduced first-hand on `origin/main` (in-memory `ODIService`,
band [8.5, 10.5] at score 10.0, then
`update_outcome(id, {importance:10, satisfaction:2, opportunity_low:8.5, opportunity_high:10.5})`):

```
both-stale: score/low/high = 18.0 8.5 10.5
interval: low=8.5 high=10.5 stale=False   # point score outside its own band, served fresh
```

1. **Service half** (`services.py:657`): `update_outcome` only clears a
   band when the caller supplies *neither* endpoint. Supplying any endpoint
   — even a stale copy echoed back, even only one side — skips clearing
   while the score is recomputed underneath it.
2. **Trust half** (`trust.py:341-348`): `persisted_interval` computes
   staleness as `latest_snapshot != outcome.opportunity_score`. But every
   service update appends a snapshot of the *new* score
   (`_record_score_snapshot`, `services.py:675`), so the comparison is
   always equal after a service update and `stale` is permanently `False`
   for exactly the rows the service path produces.

A band that no longer contains its own point score isdefinitionally stale;
the read path certifies it fresh. Briefs/rankings downstream present the
bounds as current.

## Root cause

Band invalidation was gated on *how the caller phrased the write* (did they
mention an endpoint?) instead of on *whether the band still describes the
score* (score/method/sample changed? does the band contain the new score?).
And staleness detection compared two values the service keeps equal by
construction, instead of checking the band against the score it claims to
bound.

## Decision

1. **Service (`update_outcome`)**: when score, method, or sample counts
   change, a band survives only if the caller supplied *both* endpoints
   fresh *and* the new score lies inside them. Otherwise clear
   `opportunity_low/high`, `interval_n`, and retained survey inputs — the
   existing clearing block, firing on validity instead of phrasing.
   One-sided or stale echoes therefore clear, exactly like omission.
2. **Trust (`persisted_interval`)**: a band whose point score falls outside
   `[low, high]` is `stale=True`, independent of snapshot history. This
   flags legacy/repo-bypassed rows the service fix cannot retroactively
   repair. The snapshot comparison stays as an additional signal (it still
   catches repo-level score writes that skip snapshotting).

Survey-computed bands contain their point score by construction
(pinned at `test_trust_service.py:48`), so containment-as-staleness has no
false positives on the happy path.

## Non-goals

- No retroactive migration of already-mismatched rows (trust-side `stale`
  flags them honestly).
- No change to band computation (bootstrap), ranking, or brief rendering.
- Caller-supplied *fresh* bands containing the new score remain supported
  (the "persist a computed interval" flow at `services.py:953`).

## Reuse

- Existing band-clearing block and retained-input deletion in
  `update_outcome` (lines 663–670) — condition widened, mechanics reused.
- Existing pinned semantics: no-band edit clears
  (`test_trust_service.py:261`), repo-bypass flagged stale (line 278).
- Screened rounds 1–70: round 40 derived sampler `sample_size` in
  `trust.py` (distinct site); band invalidation/staleness untouched.
