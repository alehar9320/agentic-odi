# Round 103 — Funnel `stats()` publishes the string `"None"` as a timestamp for malformed events

## The flaw

`stats()` (`packages/core/src/agentic_odi_core/funnel.py:269-282`)
collects seen-timestamps with an unconditional `str()` conversion:

```python
seen = [
    str(event["payload"].get("at"))
    for event in records
    if event["payload"].get("name") == name
]
summary[name] = {
    "counts": len(seen),
    "first_seen": seen[0] if seen else None,
    "last_seen": seen[-1] if seen else None,
}
```

Verified first-hand on `origin/main`: a `FUNNEL_EVENT` payload with a
`name` but no `at` (hand-appended, migrated, or partially written),
followed by a well-formed launch, yields
`{'counts': 2, 'first_seen': 'None', 'last_seen': '2026-01-01T00:00:00+00:00'}`.
The literal string `"None"` is published as a timestamp to the CLI funnel
summary and the Studio data-status routes (`read_counts` consumers) —
a fabricated value in exactly the telemetry whose contract is "no
invented history" (module docstring). Non-string `at` values (ints from
foreign writers) are likewise stringified into plausible-looking bounds.

## Root cause

The aggregator assumed every payload in the shared append-only log was
written by `_append` (which always stamps `at`). The log is shared and
appendable by other writers/migrations; `stats` never validated the
fields it republishes, so malformed rows degrade into fabricated strings
instead of being excluded from the bounds they cannot support.

## Decision

Separate occurrence counting from timestamp bounds:

- `counts` still counts every name-matching event (the launch happened,
  even if its timestamp is unusable — consistent with `record_launch`'s
  name-only `was_known` check).
- `first_seen`/`last_seen` are taken only from events whose `at` is a
  string, in stream order; when no such event exists they are `None`
  (the documented "has not happened / cannot tell" value), never the
  string `"None"` and never a stringified non-string.

Well-formed logs (all `_append`-written events) are byte-identical.

## Non-goals

- No ISO validation of string timestamps (the log's own words are
  republished as-is; parsing here would invent a second timestamp policy).
- No change to `_records` reset semantics or milestone recording.
- Round 93's replay handling of `FUNNEL_EVENT` (known-ignored in entity
  replay) is untouched — this is the funnel reader's own aggregation.

## Reuse

- Existing `stats()` shape and `read_counts` consumers (CLI summary,
  Studio data-status routes) — `first_seen: None` is already their
  no-history representation.
- Screened rounds 1–102 by diff: funnel module touched only incidentally
  (Round 93's ignored-type branch); `stats()` aggregation untouched.
