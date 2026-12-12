# Round 104 — Sync ack/cursor integrity: duplicate `server_seq`, zero/negative seqs, and cursor regression accepted silently

## The flaw

`IntentStore.mark_synced` and `set_cursor`
(`packages/core/src/agentic_odi_core/intent_store.py:305-357`) accept
integrity-violating sync state without a murmur. Verified first-hand on
`origin/main`:

```
mark_synced({'evt-1': 7, 'evt-2': 7}) -> 2 updated   # one server_seq, two events
set_cursor(ws, url, 10); set_cursor(ws, url, 3)      # cursor regresses silently
set_cursor(ws, url, -5)                              # negative cursor stored
```

Consequences per method:

- **Duplicate `server_seq`** — `server_seq` is the remote's per-event
  sequence identity (`get_stream(after_server_seq=…)`, replay ordering,
  and `max_server_seq` all assume one event per (workspace, seq)).
  Assigning the same seq to two events corrupts that ordering/identity
  at the source; `insert_remote` (Round 22) already refuses divergent
  seq assignments on the inbound path — the outbound ack path never got
  the symmetric check. The schema index on `(workspace_id, server_seq)`
  is non-unique, so sqlite will not catch it either.
- **Zero/negative seqs** — a `0` seq marks an event synced while
  `max_server_seq` ignores it (pending counts only NULL seqs, cursor
  floors at 0): the event vanishes from every sync view while nominally
  "synced". Negative seqs are likewise stored verbatim.
- **Cursor regression** — `set_cursor` unconditional upsert lets any
  caller move `last_server_seq` backwards for the *same* remote,
  re-opening already-consumed ranges (duplicate pulls) — or forwards past
  unfetched events if misused, skipping them permanently.

## Root cause

Ack/cursor writes were modeled as dumb column updates. The invariants
the sync protocol relies on — seqs are positive, unique per workspace,
and cursors are monotonic per remote — were enforced nowhere: not in
schema (non-unique index), not in `mark_synced` (no validation), not in
`set_cursor` (blind upsert). Round 22 hardened the inbound
`insert_remote` side of the same protocol; the local ack side never
received its counterpart.

## Decision

Validate at the ack/cursor boundary, inside the existing transactions:

- `mark_synced`: every seq must be a positive `int` (bools rejected);
  duplicate seqs within the mapping, or a seq already held by a different
  event, raise `ConflictError` before any row updates (transaction rolls
  back — no partial acks). Missing-event tolerance (counting only
  pending rows) unchanged.
- `set_cursor`: seq must be a non-negative `int` (bools rejected); for
  the *same* remote URL the cursor may never move backwards
  (`ValueError`). Switching remote URL resets legitimately (existing
  last-write-wins test semantics preserved).

## Non-goals

- No schema migration to a UNIQUE index (legacy duplicate rows would
  make index creation fail; code-level guards cover the write paths).
- No change to pull ordering, pending definitions, or `insert_remote`.
- `retag_workspace` cursor handling untouched.

## Reuse

- `ConflictError` — the intent store's existing conflict vocabulary
  (Round 22 inbound checks).
- Existing sync tests (`test_intent_store.py`) extended; the pinned
  count-only-pending and cursor-round-trip semantics stay green.
- Screened rounds 1–103 by diff: Round 22 fixed `insert_remote`
  divergence; `mark_synced`/`set_cursor` validation untouched.
