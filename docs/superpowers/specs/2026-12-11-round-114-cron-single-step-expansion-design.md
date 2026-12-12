# Round 114 — cron `N/step` silently collapses to a single value

## The flaw

`_parse_field` (`packages/core/src/agentic_odi_core/schedule.py:24-54`) treats
a bare single value with a step as a one-element range. Verified first-hand
on `origin/main`:

```
_parse_field('5/15', 0, 59)    -> {5}                 (should be {5, 20, 35, 50})
_parse_field('*/15', 0, 59)    -> {0, 15, 30, 45}     (correct)
_parse_field('5-50/15', 0, 59) -> {5, 20, 35, 50}     (correct)
compute_next_run('5/15 * * * *', 2026-01-01T10:00Z) -> 10:05Z, then hourly at :05
```

Standard cron (Vixie/cronie, croniter) expands `N/step` to `N-max/step`: the
step is a stride from `N` to the field maximum. This parser accepts the
syntax but discards the stride's reach, so `5/15 * * * *` — "every 15 minutes
starting at :05" — silently runs once an hour at :05. No error anywhere; the
schedule exists, validates, and fires on the wrong cadence forever.

Screening: Round 28 rewrote `_parse_cron`/`compute_next_run` (day rule +
horizon) but touched `_parse_field` only as diff context — step semantics
unchanged. Round 83 touched only the ISO branch. No prior round changed
single-value step expansion.

## Root cause

The `else` branch sets `start = end = int(base)` unconditionally, ignoring
whether an explicit `/step` was present. The step is applied to a degenerate
range, so `range(start, end + 1, step)` can only ever yield the single value.

## Decision

When a step is explicitly present and the base is a single number, expand
the range to the field maximum (`end = hi`), matching Vixie cron and
croniter: `5/15` → `{5, 20, 35, 50}`, `2/3` in day-of-month → `{2, 5, 8, ...}`.
Bare single values without a step stay singletons. `*` and explicit ranges
are unchanged. Range validation (`start < lo or end > hi or start > end`)
already guards the expanded end.

## Atomic steps

1. Add failing pins to `packages/core/tests/test_schedule.py`:
   `_parse_field('5/15', 0, 59) == {5, 20, 35, 50}`; `compute_next_run`
   quarter-hourly cadence from `5/15 * * * *`; bare `5` stays `{5}`;
   `*/15` and `5-50/15` regressions; day-of-month `2/3` expansion.
2. Track whether `/step` was present in `_parse_field`; in the single-value
   branch set `end = hi` when a step was given.
3. Run schedule tests + `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The existing range/step machinery in `_parse_field` itself — no new code
path, no new dependency. Expansion semantics follow the cron implementations
this parser already mimics (`*/15`, ranges with steps).
