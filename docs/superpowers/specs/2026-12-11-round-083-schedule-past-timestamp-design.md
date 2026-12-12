# Round 83 — `compute_next_run` swallows its own past-timestamp error into a misleading cron error

## The flaw

`compute_next_run` (`packages/core/src/agentic_odi_core/schedule.py:127-136`)
tries ISO-timestamp parsing first, but the `try` block contains its own
rejection:

```python
try:
    dt = datetime.fromisoformat(expr.replace("Z", "+00:00"))
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    if dt <= now:
        raise ValueError("schedule time is in the past")
    return dt.astimezone(timezone.utc)
except ValueError:
    pass
# cron
parsed = _parse_cron(expr)
```

The deliberate "schedule time is in the past" `ValueError` is caught by
the very `except ValueError: pass` meant for parse failures, so execution
falls through to cron parsing. Reproduced first-hand on `origin/main`:

```
'2020-01-01T00:00:00+00:00' -> ValueError: cron expression must have 5 fields
'2026-13-45T99:99:99'       -> ValueError: cron expression must have 5 fields
'2026-06-01T10:00:00Z'      -> 2026-06-01 10:00:00+00:00   (correct)
'2026-06-01'                -> 2026-06-01 00:00:00+00:00   (correct)
```

A user who schedules an absolute time in the past — the most common
schedule mistake — is told their expression lacks cron fields, sending
them to fix the wrong thing. Invalid ISO-shaped strings get the same
misleading diagnosis.

## Root cause

Control flow conflates "not an ISO timestamp" (fall through to cron) with
"an ISO timestamp that must be rejected" (fail loud). One `except` covers
both the probe and the verdict, so the verdict is discarded.

## Decision

Separate the probe from the verdict in the ISO branch:

- Parse with `fromisoformat`; only a *parse failure* falls through to cron.
- A successfully parsed timestamp is decided immediately: naive read as
  UTC, past (≤ now) raises `ValueError("schedule time is in the past")`
  exactly as intended, future returns the instant in UTC.
- A string that looks ISO-shaped (`T` separator or `YYYY-MM-DD` date
  prefix) but fails to parse raises `ValueError` naming it an invalid
  ISO-8601 timestamp instead of masquerading as bad cron.
- Genuine cron expressions (no `T`, no date prefix) are unaffected.

## Non-goals

- No change to cron semantics, aliases, or relative (`+1h`) handling
  (Round 28's branch rewrites day matching separately; the ISO block is
  untouched by its diff — verified).
- No new schedule formats.

## Reuse

- Existing error strings ("schedule time is in the past") — now reachable.
- `validate_schedule_expression` surfaces the fixed messages unchanged
  in shape (still `ValueError`).
- Screened rounds 1–82 by diff: Round 28 (dom/dow OR + horizon) rewrites
  `_parse_cron`/`compute_next_run` candidate generation but leaves this
  ISO try/except byte-identical — distinct site.
