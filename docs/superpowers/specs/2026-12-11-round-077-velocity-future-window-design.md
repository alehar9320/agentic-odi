# Round 77 — Factory velocity counts future-dated merges in 7d/30d windows

## The flaw

`compute_velocity._window` (`scripts/factory_queue.py:307-315`) selects rows
with a lower bound only:

```python
cutoff = now - timedelta(days=days)
...
if merged_at >= cutoff:
    rows.append((pr, merged_at))
```

A merge timestamped after `now` (clock skew between the payload source and
the local clock, fixture/live data from a machine ahead of this one, or a
malformed payload) is counted in **both** windows and flows into every
derived figure: `prs_merged`, median hours-to-merge, per-vendor counts,
and reported cost. Reproduced first-hand on `origin/main`: one PR merged
`now+2d` → `7d.prs_merged=1`, `30d.prs_merged=1`, median `72.0h` — velocity
from the future, presented as measured telemetry ("honest per-vendor cost
telemetry" is the function's own contract).

## Root cause

Window selection encoded only half the interval. "Last 7 days" is
`[now-7d, now]`; the code implemented `[now-7d, ∞)`. Durations get clamped
at zero for created-after-merged skew, but no equivalent guard existed for
the window itself, so skew leaked in as fabricated history rather than
being excluded as not-yet-true.

## Decision

Bound the window above by `now`: include a row iff
`cutoff <= merged_at <= now` (both ends inclusive, preserving the existing
cutoff-edge behavior). Future-dated rows are excluded from counts, median,
vendor, and cost alike — they become countable when time catches up, and
until then the telemetry simply does not claim them.

## Non-goals

- No change to duration clamping, vendor classification (round 72), or
  cost parsing (bool-as-int `cost_usd` is a separate candidate site).
- No rejection/logging of future rows (window membership is a filter, not
  a validation failure; mirrors the existing cutoff filter).
- Unparseable `mergedAt` already falls to epoch via `_ts` and is excluded
  by the cutoff — unchanged.

## Reuse

- Existing `_window` filter structure — one added comparison.
- Existing velocity tests in `test_factory_queue.py` extended with
  boundary pins.
- Screened rounds 1–76: round 72 fixed author-type passthrough in the
  same function (distinct lines); window bounds untouched.
