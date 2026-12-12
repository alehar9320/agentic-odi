# Round 112 — `get_stream` silently returns empty for contradictory filters (unsynced + after_server_seq)

## The flaw

`IntentStore.get_stream` (`intent_store.py:215-255`) assembles clauses
independently per parameter with no validation. Verified first-hand on
`origin/main` (one synced event seq=5, one unsynced):

```
get_stream(unsynced_only=True)                          -> ['evt-1']   (correct)
get_stream(unsynced_only=True, after_server_seq=1)      -> []          (silent)
get_stream(after_server_seq=-1)                       -> ['evt-2']   (negative accepted)
get_stream(after_id=-1)                               -> both events (negative accepted)
```

The contradictory combination appends both `server_seq IS NULL`
(unsynced_only) and `server_seq IS NOT NULL AND server_seq > 1`
(after_server_seq) — a clause set no row can satisfy. The caller gets an
empty stream indistinguishable from "nothing pending / nothing new",
which in sync logic reads as *already up to date*: a pull can conclude
there is nothing to fetch, forever, with no error anywhere. Negative
cursors are likewise accepted verbatim (truthiness checks treat `-1`
as "set"), instead of the non-negative domain every cursor producer
now enforces (Round 104 guards `set_cursor`).

## Root cause

Filter assembly by independent clause-appending with no cross-parameter
validation. Each parameter is sensible alone; their conjunction is
unsatisfiable by construction, and the method returns the empty set as
if it were a legitimate answer. Cursor domain (`>= 0`) was enforced at
write time (set_cursor) but never at read time.

## Decision

Validate the filter combination at `get_stream` entry:

- `unsynced_only` together with a positive `after_server_seq` raises
  `ValueError` naming the contradiction (the two describe disjoint
  views of `server_seq`).
- Negative `after_server_seq` or `after_id` raises `ValueError`
  (cursors are non-negative by the Round 104 write-side contract).
- All current single-filter and default behaviors are unchanged,
  including `after_server_seq=0` + `unsynced_only=True` (the falsy
  default, still just the unsynced filter).

## Non-goals

- No change to clause semantics for valid combinations, replay order,
  or workspace filtering.
- No change to `sqlite_repository._sync` (after_id only) or funnel
  reads (workspace only) — both unaffected.
- Legacy negative stored cursors now fail loud at read; recovery path
  is `set_cursor(ws, url, 0)` and re-pull (documented in spec rationale).

## Reuse

- `ValueError` — the store API's existing misuse error (Round 104's
  seq/cursor guards raise the same).
- Existing `get_stream` tests extended; no caller changes needed.
- Screened rounds 1–111 by diff: Round 104 guarded ack/cursor writes;
  `get_stream` filter validation untouched.
