# Round 28 — combined dom/dow cron expressions fire months late; Feb-29 schedules are refused at creation

## The flaw

`compute_next_run` (`packages/core/src/agentic_odi_core/schedule.py`, used by
`ODIService.schedule_work` validation at creation and by trigger-time
rescheduling) has two defects in its cron path:

1. **Day-of-month and day-of-week are ANDed.** `_cron_matches` requires
   `dt.day in dom and cron_dow in dow` unconditionally. Standard (Vixie/POSIX)
   cron ORs the two day fields when **both are restricted** (neither is
   `*`), and uses whichever is restricted otherwise. Verified:
   `0 0 1 * 1` from 2025-12-31 returns **2026-06-01** (first 1st that is also
   a Monday) instead of 2026-01-01 (the 1st); `0 0 15 * 5` returns
   2026-05-15 instead of Friday 2026-01-02. Combined expressions silently
   fire months late or never.
2. **The search horizon is 366 days of minute-stepping.** A valid quadrennial
   expression (`0 0 29 2 *`) raises `ValueError: no upcoming run` whenever it
   is created more than a year before the next leap day — verified refused
   from 2026-03-01, accepted from 2028-01-01. At creation this refuses a
   legitimate schedule outright; at trigger time the same error is swallowed
   into `next_run_at=None`, silently killing the series. The minute-by-minute
   scan also costs ~0.5M match iterations for near-miss expressions.

Reproduced first-hand on `origin/main` (40aa5cdd9) — see plan.

## Root cause

The matcher was written as a flat conjunction over five sets, which is only
correct when at most one day field is restricted; cron's day rule is the one
non-conjunctive corner of the format and was never modeled (the parser
discards whether each day field was `*`). The horizon was sized for
"find something soon" minute-stepping, implicitly assuming every valid
expression recurs within a year — false for Feb-29, whose recurrence is
four years (eight across a non-leap century year).

## Why it matters

Scheduled work (audits, measurements) either never runs or cannot be
created, with no error in the AND case — the worst failure mode for a
scheduler. Users write combined dom/dow expressions precisely meaning "the
1st, and also Mondays" per universal cron convention; the product silently
runs them on the intersection instead. Feb-29 refusal makes an entire class
of legitimate annual schedules uncreatable most of the time.

## Decision

Implement the standard cron day rule and replace minute-stepping with
day-stepping over a multi-year horizon:

1. `_parse_cron` also returns `dom_restricted` / `dow_restricted` flags
   (field is not exactly `*`, matching Vixie semantics where `*/2` counts
   as restricted).
2. Day matching: month AND (dom OR dow when both restricted; the restricted
   one when only one is; always when neither). Minute/hour sets are applied
   within a matching day, earliest time first.
3. Search by day over a 9-year horizon (covers the 8-year Feb-29 gap across
   a non-leap century year, e.g. 2096→2104) — a few thousand cheap day
   checks instead of ~0.5M minute matches, and every expressible recurring
   schedule is found. Truly impossible dates (`0 0 31 2 *`) still exhaust
   the horizon and raise the same `ValueError` as today.
4. Convert `now` with `astimezone(utc)` rather than `replace(tzinfo=utc)` in
   the cron path, so a non-UTC aware `now` is the same instant, not a
   relabelled wall clock (latent today; all current callers pass UTC — the
   day-stepping rewrite touches this line anyway).

Aliases, relative (`+1h`) and ISO forms are untouched, as are
`validate_schedule_expression` semantics (it delegates to `compute_next_run`),
`is_due`, and the retry helpers.

## Non-goals

- No new cron features (names like `JAN`/`MON`, `L`, `W`, `#`, `@every`) —
  the parser's existing numeric-only grammar is unchanged.
- No change to dom/dow ranges, steps, or lists parsing.
- No service-layer change: `schedule_work` creation and trigger rescheduling
  pick up correct behavior purely from `compute_next_run`.

## Reuse

- The existing `_parse_field` set parser and `_CRON_ALIASES` expansion —
  only restricted-flags are added beside the sets it already builds.
- The existing `_cron_matches` shape, factored into a day-level matcher plus
  the within-day hour/minute selection (same sets, new loop order).
- `test_schedule.py`'s existing parametrize table (`@daily`, `*/15`,
  Mondays-only) pins the single-restriction behavior that must not move.
- No new dependency (no croniter adoption — the grammar stays this module's
  own); provenance n/a.
