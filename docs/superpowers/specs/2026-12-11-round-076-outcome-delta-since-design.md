# Round 76 — `outcome_delta` compares timestamps lexically: wrong baseline across offsets, garbage accepted

## The flaw

`outcome_delta` (`trust.py:381-400`) selects its baseline by string
comparison:

```python
ordered = sorted(snapshots, key=lambda snapshot: snapshot.at)
...
candidates = [snapshot for snapshot in ordered if snapshot.at <= since]
```

Both sides are ISO strings, so ordering is lexicographic, not temporal.
Reproduced first-hand on `origin/main`:

- Snapshots at `00:30Z` (score 10) and `02:00Z` (score 20);
  `since="2026-01-01T01:00:00+01:00"` (= `00:00Z`, *before* the first
  snapshot) silently selects the `00:30Z` snapshot as baseline and reports
  `opportunity=+10, direction=up` — the exact case the docstring says must
  error ("a since before the first snapshot is an error").
- `since="not-a-date"` yields a flat 0.0 delta instead of a validation
  error: garbage in, plausible-looking answer out.
- Date-only `since="2026-01-02"` never matches that midnight's snapshot
  (`"…T00:00:00+00:00" > "2026-01-02"` lexically), selecting the prior day.

Callers supply `since` from JS (`Date.toISOString()` → `Z` suffix) or date
pickers (date-only) while snapshots are stored `+00:00` — mixed formats
are the normal case, not an edge case.

## Root cause

Timestamps were treated as opaque strings because the model stores `at` as
`str`. Lexicographic order coincides with temporal order only within one
fixed format/offset; the API accepted any string and compared bytes.

## Decision

Parse to instants once, compare datetimes:

- `_parse_instant(value)`: ISO-8601 via `datetime.fromisoformat` with a
  trailing `Z` normalized; naive values assumed UTC (repo precedent:
  `pr_sweep._parse_time`); aware values compare by instant.
- Invalid `since` → `ValidationError` naming the value (fail loud, like
  the pre-history case already does).
- Snapshots are sorted and baseline-selected by parsed instant; an
  unparseable stored `at` raises `ValidationError` naming the snapshot
  rather than silently mis-ordering history.
- Equal-instant snapshots keep input order (stable sort), preserving
  append-order semantics for same-timestamp snapshots.

## Non-goals

- No change to `ScoreSnapshot.at` storage format (`str` stays).
- No change to delta/direction computation or tolerance.
- No timezone-database/local-time support: naive means UTC, documented.

## Reuse

- `schedule.py`'s `Z` → `+00:00` normalization precedent; `pr_sweep`
  naive-as-UTC precedent.
- Existing pinned semantics: same-format selection, pre-history error,
  empty-history error (`test_trust_seams.py` B6.1) — all preserved.
- Screened rounds 1–75: round 71 touched `persisted_interval` staleness
  in the same file — distinct function/site.
