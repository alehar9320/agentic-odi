# Round 115 — relative schedule overflow escapes the `ValueError` contract as bare `OverflowError`

## The flaw

`compute_next_run`'s relative branch (`schedule.py:125-126` on `origin/main`)
returns `now + _parse_relative(expr)` unguarded. Three distinct overflow
sites all raise bare `OverflowError`, verified first-hand:

```
compute_next_run('+999999999999d', now)        -> OverflowError: Python int too large to convert to C int
compute_next_run('+500000000d500000000d', now) -> OverflowError: days=1000000000; must have magnitude <= 999999999
compute_next_run('+10000000d', now)            -> OverflowError: date value out of range        (timedelta valid, datetime overflow)
compute_next_run('+999999999d', now)           -> OverflowError: date value out of range
is_due('+999999999999d', ...)                  -> OverflowError propagates (is_due catches only ValueError)
validate_schedule_expression('+999999999999d') -> OverflowError propagates
```

Every caller contracts on `ValueError` for an invalid schedule: `is_due`
catches `ValueError` only, and `services.py:2463-2467` (scheduled-work
completion) catches `ValueError` only to fall back to `next_run_at = None`.
A typo'd relative expression (`+10000000000d` with an extra zero, a pasted
epoch-scale duration) therefore crashes the due-check and the completion
path with an untyped arithmetic error instead of reading as "invalid
schedule" — precisely the failure the callers' `except ValueError` exists
to absorb.

Screening: Round 28 (cron day rule/horizon) and Round 83 (ISO probe split)
touched `schedule.py` around `_parse_relative` only as diff context; Round
114 changed `_parse_field` step expansion. None wrapped the relative branch
against `OverflowError` (`git diff origin/main...round-{028,083,114}` checked).

## Root cause

The relative branch assumes `_parse_relative`'s result always fits both a
`timedelta` and the `datetime` calendar. Python raises `OverflowError` (a
separate arithmetic hierarchy from `ValueError`) at three different layers —
`timedelta` construction from a huge component, `timedelta` component
summation past the magnitude cap, and `now + delta` past year 9999 — none of
which the branch translates into the module's established invalid-input
signal.

## Decision

Translate the overflow at the single relative-branch seam in
`compute_next_run`:

- Wrap `now + _parse_relative(expr)` in `try/except OverflowError` and raise
  `ValueError(f"relative schedule expression out of range: {expression!r}")`
  chaining the original. This one seam covers all three overflow layers for
  every caller (`compute_next_run`, `validate_schedule_expression`, `is_due`,
  and the `services.py` completion fallback), because `_parse_relative` is
  only called from this branch.
- Everything in range is unchanged: ordinary relatives, and large-but-valid
  ones such as `+10000000000s` (year 2342), still compute normally.

## Atomic steps

1. Add failing pins to `packages/core/tests/test_schedule.py`: huge single
   component, component-sum overflow, datetime-overflow (`+10000000d`) →
   `ValueError` matching "out of range"; `validate_schedule_expression`
   propagates `ValueError`; `is_due` returns `False` instead of raising;
   regressions `+2h` computes and `+10000000000s` stays valid.
2. Wrap the relative branch in `compute_next_run` as above.
3. Run schedule tests + `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The module's existing invalid-schedule signal (`ValueError`, already used by
every other branch of `compute_next_run` and caught by all callers). No new
exception type, no new dependency.
