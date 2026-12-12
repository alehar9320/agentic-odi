# Round 107 — Funnel `stats()` bounds are append-ordered, not chronological: backfilled events invert first/last seen

## The flaw

`stats()` (`funnel.py:269-282`, as amended by Round 103) takes bounds
from stream order:

```python
seen = [at for event in matching if isinstance(at := event["payload"].get("at"), str)]
"first_seen": seen[0] if seen else None,
"last_seen": seen[-1] if seen else None,
```

Stream order is append order, not timestamp order. Verified first-hand
on `origin/main` via `record_launch(at=…)` backfill:

```
append at=2026-02-01, then at=2026-01-01
stats()['launch'] = {'counts': 2,
                     'first_seen': '2026-02-01T00:00:00+00:00',
                     'last_seen':  '2026-01-01T00:00:00+00:00'}   # inverted
```

`first_seen`/`last_seen` are chronological claims ("when did this first
happen"); an inverted pair is a fabricated history in the telemetry
whose whole contract is checkable numbers. Backfill/migration writers
(the `at=` parameter exists precisely for them) append historical
events after newer ones by design. Mixed offsets compound it: lexical
order and instant order disagree across `Z`/`+01:00` spellings (the
Round 76 lesson, applied here).

## Root cause

Bounds were defined by stream position because `_append` writes use
`now()` (monotonic append order ≈ chronological). The `at=` override
for backfills breaks that coincidence, and `stats()` never noticed —
it republishes append order as if it were time order.

## Decision

Bounds by instant, counts unchanged:

- Parse each string `at` to an instant (ISO-8601, trailing `Z`
  normalized, naive read as UTC — `trust._parse_instant` precedent).
- `first_seen` = original string of the earliest instant;
  `last_seen` = original string of the latest instant (ties keep the
  first encountered for first, last encountered for last, by stable
  min/max scans).
- Unparseable string timestamps contribute to `counts` (the event
  happened) but not to bounds — same exclusion principle as Round 103's
  non-string handling, extended to unparseable strings.
- Monotonic logs (the overwhelmingly common case) are byte-identical.

## Non-goals

- No change to `_records` reset semantics or counting (Round 103).
- No timestamp rewriting/normalization in output (original strings
  republished verbatim).
- No change to `adjacent_conversions` (counts-only consumer).

## Reuse

- `trust._parse_instant` semantics (Z-normalize, naive→UTC) — mirrored
  locally in `funnel.py` to keep the module dependency-light, same as
  `pr_sweep._parse_time` precedent.
- Round 103's string-only bounds filter, extended with parseability.
- Screened rounds 1–106 by diff: Round 103 fixed malformed-type bounds
  in this same function; chronological ordering of *valid* bounds is a
  distinct defect in distinct lines.
