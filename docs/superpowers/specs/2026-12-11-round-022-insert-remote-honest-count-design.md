# Round 22 — `insert_remote` reports inserted rows it never inserted

## The flaw

`IntentStore.insert_remote` (`packages/core/src/agentic_odi_core/intent_store.py`)
executes `INSERT OR IGNORE` for each remote event and then unconditionally
does `inserted += 1`. The returned count is therefore the size of the input
batch, not the number of rows written:

- Re-delivering an identical batch counts every event as inserted again.
- An incoming event whose `event_id` already exists under a **different
  workspace** (or with a divergent `server_seq`) is silently ignored by
  `OR IGNORE`, yet still counted as inserted.

Reproduced on `origin/main` (40aa5cdd9): a second identical
`insert_remote([a, b])` returns `2`; an event reusing `a`'s id under
workspace `other-ws` with a different payload returns `1` and changes
nothing.

## Root cause

The method borrows `append`'s `INSERT OR IGNORE` idempotence but not its
follow-through. `append` selects the stored row after the ignored insert and
raises `ConflictError` when the id belongs to another workspace;
`mark_synced` in the same class already counts honestly via
`cursor.rowcount`. `insert_remote` does neither: it neither inspects
`rowcount` nor verifies the row that won the ignore.

## Why it matters

`insert_remote` is the sync ingestion boundary (`EventStore` protocol,
`events.py`). Its return value is the only signal a caller has for "how much
new remote state landed". A count that always equals the batch size lets a
sync driver advance cursors and report success while remote events were
dropped — including events dropped because the same id is owned by another
workspace, i.e. cross-workspace divergence presented as success.

## Decision

Make `insert_remote` honest, mirroring the two existing patterns in the
same class:

1. Count only rows actually inserted (`cursor.rowcount` of the `INSERT`),
   the same accounting `mark_synced` already uses.
2. When the insert is ignored because the `event_id` exists, verify the
   stored row the way `append` does:
   - different `workspace_id` → `ConflictError` (event ids are globally
     unique; another workspace holding the id is a divergence, not a
     re-delivery);
   - stored `server_seq` already set and the incoming one differs →
     `ConflictError` (the server's sequence for an event does not change;
     a different value is a divergent copy, not a re-delivery).
3. Same-workspace re-delivery keeps today's merge semantics: a still-pending
   local event gains the incoming `server_seq` (existing `UPDATE ...
   WHERE server_seq IS NULL`), and nothing is double-counted.

The batch stays in one transaction (`with self.conn`), so a conflict rolls
the whole batch back instead of leaving a partial import behind the
exception.

## Non-goals

- No protocol change: signature and `-> int` stay; only the meaning of the
  integer becomes true.
- Payload/type equality for same-workspace echoes is not enforced: a
  locally-originated event legitimately arrives back from the server with
  echo metadata, and the stored local row remains authoritative (pinned by
  the existing `test_insert_remote_advances_the_matching_local_event`).
- `append`, `mark_synced`, replay, and the checkpoint path are untouched.

## Reuse

- `append`'s workspace-conflict check and message shape (same class).
- `mark_synced`'s `cursor.rowcount` honest counting (same class).
- Domain `ConflictError` from `errors.py`, already imported here.
- No new dependency, no new file, no copy: both patterns already live in
  `intent_store.py`.
