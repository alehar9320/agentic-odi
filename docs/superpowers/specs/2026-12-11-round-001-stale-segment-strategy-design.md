# Round 1 design: a stale segment must not launder into a fresh strategy

**Status:** approved by the round directive (find a critical flaw, root-cause,
fix at the right layer, ship as a PR). No questions asked — the directive
explicitly opts out of brainstorming questions.

## Screening (what was already done, so we do not loop)

The previous branch (`alehar9320/delegate-ready-for-dev-skill`, 6 commits vs
`origin/main`, 19 files) covered the Studio records lens (hiding record ids,
keyboard-operable record rows) and the `delegate-ready-for-dev` skill. Round 1
touches none of those files. This branch starts from `origin/main` (`28c533564`).

## The flaw

Stage 5 `segment_market()` persists a segment verdict derived from the store
at one revision, stamped with `computed_at_event_id`
(`packages/core/src/agentic_odi_core/services.py:2496-2503`). Stage 6 must
consume the *current* evidence, per `CONSTITUTION.md:28-30` (no fabricated
scores, no plausible fake data for blocked stages) and
`freshness.py:3-10` (an unstamped or older artifact is stale, "not fresh").

Two participants break that agreement:

1. **Service** — `ODIService.propose_strategy()` (`services.py:2586-2605`)
   takes stored segments raw (`_segments_in_scope` returns
   `repo.list_segments()` unlabelled, or `get_segment()` labelled but never
   checked), feeds them to the builder, and stamps the result with the
   *current* revision. A segment derived before a rescore therefore produces
   a strategy that reads `stale=False`.
2. **Builder** — `_Facts` selects underserved segments purely from the stored
   verdict (`strategy.py:85-91`). `_differentiated` recomputes the current
   gap, but when it is empty it *falls back* to `segment.outcome_ids[0]`
   (`strategy.py:107-109`) and still theses "are underserved on …" — printing
   the contradictory current score via `_statement`
   (`strategy.py:56-60`).

Reproduced on `origin/main` (in-memory service): segment two 9/2 and 8/3
outcomes (verdict UNDERSERVED, `stale=False`), rescore both to satisfaction 9
(`get_segment().stale is True`, stored verdict still UNDERSERVED), then
`propose_strategy()` returns a fresh DIFFERENTIATED strategy whose thesis
claims the segment is "underserved on … (score 9) while the same job is
already served on … (same outcome, score 9)".

Refutation checked: "callers must re-run `segment_market` first" is enforced
nowhere — the MCP tool, Studio router, and CLI backend all delegate straight
to `ODIService.propose_strategy(job_id=...)`, and the chat prompt merely asks
the model to segment first. The service is the enforcement layer all three
adapters share, so the fix belongs there.

## Decision

- **Service layer is the gate.** Only fresh segments are evidence for a new
  strategy (`is_stale(segment, stamp)` from `freshness.py`, the same predicate
  reads already use). Stale segments are excluded from the build; when that
  exclusion leaves no supported path, the existing
  `NoStrategyEvidenceError` fires and names the staleness plus the remedy
  ("re-run `segment_market`"). An explicitly requested stale segment
  (`segment_ids=[...]`) refuses immediately and names it — a caller's named
  scope is never silently narrowed.
- **Builder never fabricates a gap.** `_differentiated` skips a segment whose
  currently-underserved gap is empty instead of falling back to its first
  outcome, and the rejected-paths reason for DIFFERENTIATED says so. The
  pure builder is exported (`agentic_odi_core.propose_strategy`), so it must
  be honest even when called without the service.
- **Current orphan evidence still counts.** A new-market bet is derived from
  the outcomes list read *now*, not from stored segments, so excluding stale
  segments does not block it. That is evidence deciding, not laundering.
- Re-segmenting after a rescore refreshes the stamp and verdict, and
  proposing then works with the current verdict — the recovery path is the
  documented Stage 5 → Stage 6 order, now enforced instead of requested.

## Reuses

```text
Reuses: agentic_odi_core.freshness.is_stale (packages/core/src/agentic_odi_core/freshness.py), NoStrategyEvidenceError and _label_freshness pattern (services.py)
Near-duplicates considered: none — no new helper; the freshness predicate already exists and both readers and this gate share it
New code and why: none — no new source file; edits to existing functions
Provenance: n/a — nothing copied
```

## Non-goals

- Core Rank 2 (rejected `update_outcome` deleting retained survey inputs) and
  Rank 3 (a missing sample count classifying as "measured") from the same
  audit — separate rounds, separate branches.
- Recomputing segment verdicts inside the pure builder for the disruptive
  path; the service gate covers the production pipeline, and the builder's
  mixed-segment caveat test deliberately constructs a segment the clustering
  strategy would not produce. Recorded as a residual, not silently fixed.

## Verification

Red-first regression tests in `test_segments_service.py` (stale refusal,
explicit stale refusal, re-segment recovery) and `test_strategy.py` (empty
current gap is not a differentiated bet; rejected reason). Then
`uv run python scripts/verify.py --changed`, and `--default` before asking
for merge review.
