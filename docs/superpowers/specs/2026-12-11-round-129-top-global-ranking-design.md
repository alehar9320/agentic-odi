# Round 129 — `odi top` truncates across jobs before ranking (limit shows the wrong outcome)

## The flaw

`top` (`apps/cli/src/agentic_odi_cli/top.py:52-60`) builds its listing per
job: for each job it calls `rank_outcomes`, extends shared `sections` lists
in job order, and then slices — `sections["measured"][:limit]` — with no
global re-sort of the merged list. Per-job order (from
`rank_outcomes_honestly`: band-low descending, id tie-break) is correct
within one job and meaningless across the concatenation. Verified
first-hand on `origin/main` (job alpha: score 5.0; job beta: score 19.0,
both measured survey outcomes):

```
odi top --limit 1        -> the score-5.0 outcome from job 1   (wrong top)
odi top --limit 10 --json -> measured order [5.0, 19.0]        (job order, not rank order)
```

`odi top` is the "biggest opportunities" surface for product decisions.
Across jobs (the default, no `--job`) it silently presents the first job's
rows as the global top whatever the scores — and `--limit` makes the false
answer maximally confident by showing only the wrong row. The terminal and
the SPA, which the module exists to keep in agreement, disagree whenever
more than one job has measured outcomes.

Screening: `top.py` is touched by zero of 128 prior round branches
(diff-screened). No prior round changed the merge/slice logic.

## Root cause

Ranking is applied per job (inside `rank_outcomes`) and then thrown away by
concatenation: `sections[name].extend(entries)` preserves job order, and
the slice `[:limit]` assumes the merged list is already ranked. The global
ordering step — the entire point of the no-`--job` mode — was never written.

## Decision

Apply the canonical ranking key to the merged sections before slicing,
mirroring `rank_outcomes_honestly` (`trust.py:373-378`) on the dict entries
the CLI receives:

- Basis: `opportunity_low` when present, else `opportunity_score`
  (fallback `0.0` for a missing score, exactly as the core key does).
- Order: basis descending, outcome id ascending as the stable tie-break.
- Apply to both `measured` and `thin` merged lists; slice only after
  sorting. Per-job (`--job`) listings are single-job merges and sort to the
  same order `rank_outcomes` already produced, so they are unchanged.

Section membership, counts (`excluded`), advisory footers, and JSON shape
are untouched — only the order rows are presented in changes.

## Atomic steps

1. RED pins in `apps/cli/tests/test_trust_cli.py`: two jobs seeded via the
   service (score 5.0 measured, score 19.0 measured) → `top --limit 1
   --json` returns the 19.0 outcome; `top --limit 10 --json` orders
   `[19.0, 5.0]`. Existing per-job top pins stay green.
2. GREEN in `top.py`: sort merged `measured`/`thin` by the canonical key
   before slicing.
3. Run trust CLI suite + `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

`rank_outcomes_honestly`'s documented key (band-low basis, score fallback,
id tie-break) — reimplemented for dict entries at the CLI seam, since the
payload arrives as `run_tool` dicts. No new dependency.
