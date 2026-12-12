# Round 96 — `percentile` accepts out-of-range fractions: negative wraps to tail, >1/NaN/Inf crash raw

## The flaw

`percentile` (`packages/core/src/agentic_odi_core/stats.py:56-70`) never
validates `fraction`. Verified first-hand on `origin/main` over
`[1.0, 2.0, 3.0]`:

```
-0.5 -> 3.0    (rank=-1.0 -> sorted_values[-1]: wraps to the maximum)
-1.0 -> 2.0    (rank=-2.0 -> sorted_values[-2])
 1.5 -> IndexError: list index out of range      (raw, uncaught)
 NaN -> ValueError: cannot convert float NaN to integer   (raw builtin)
 inf -> OverflowError: cannot convert float infinity…    (raw builtin)
```

A negative fraction silently returns a tail value as if it were a
low percentile — wrong numbers with no error. Fractions above 1 and
non-finite fractions escape as raw builtin exceptions instead of the
module's own `ValidationError` (the type every other guard in this file
raises: empty sequence, invalid observations, bad confidence level).

Callers today pass only internal fractions (bootstrap tails from a
validated confidence level; survey p10/p90), so reachability is through
the public function contract — `percentile` is exported precisely so
other surfaces share the convention, and its precondition ("already
sorted") is documented while its fraction domain is neither documented
nor enforced.

## Root cause

The rank arithmetic (`rank = fraction * (n-1)`, `int(rank)` indexing)
assumes `0 <= fraction <= 1` without stating or checking it. Python's
negative indexing turns domain violations into plausible-looking wrong
answers instead of failures — the worst failure mode for a statistics
primitive whose outputs feed bands and published spreads.

## Decision

Validate the fraction domain at the function boundary:

```python
if not (0.0 <= fraction <= 1.0):
    raise ValidationError(f"percentile fraction must be between 0 and 1, got {fraction!r}")
```

The chained comparison also rejects NaN (all comparisons False) and
±Infinity, converting every out-of-domain input into the module's
existing domain error. In-domain behavior (linear interpolation,
single-value shortcut) is byte-identical.

## Non-goals

- No clamping (silently clamping a negative fraction to 0 would invent
  a minimum the caller never asked for — fail loud instead).
- No sortedness enforcement (documented precondition; internal callers
  sort, and verifying sortedness on every call would tax the bootstrap
  hot path for no caller benefit).
- No change to `_validate_observations` or bootstrap construction.

## Reuse

- `ValidationError` — the module's existing guard error (empty sequence,
  observation validation, confidence/sample checks all raise it).
- Existing percentile/bootstrap pins unchanged for in-domain fractions.
- Screened rounds 1–95 by diff: stats conventions (R40 sampler via
  `trust.py`) never touched `percentile` validation.
