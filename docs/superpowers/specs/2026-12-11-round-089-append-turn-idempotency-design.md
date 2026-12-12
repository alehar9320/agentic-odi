# Round 89 — Duplicate `append_turn` on client retry forks the conversation transcript

## The flaw

`StudioMemory.append_turn` (`memory.py:630-684`) always INSERTs. The
`message_id` a client assigns per message is stored but never consulted
for dedupe, and the `turns` schema has no unique constraint on
`(conversation_id, message_id)`. Reproduced first-hand on `origin/main`:

```
append_turn(conv, 'user', 'Hello there', message_id='msg-1') -> rowid 1
append_turn(conv, 'user', 'Hello there', message_id='msg-1') -> rowid 2
list_turns -> [('user','Hello there','msg-1'), ('user','Hello there','msg-1')]
```

A client retry after a network failure (same request payload, same
message ids) persists the same turn twice: duplicated transcript rows,
split citations (each copy gets its own rowid), and a conversation head
that no longer names a unique turn. The neighbouring `add_citations`
already documents the idempotent-retry contract ("A duplicate retry
rewrites the same rows instead of stacking new ones") — the turn write
it depends on never honored it.

## Root cause

`message_id` was treated as display metadata rather than the client's
idempotency key. Every other write path in this store that faces retries
(observations dedupe, theses `(outcome_id, created_at)` conflict target,
citations PK) keys on its client-supplied identity; `append_turn`
inserted blindly.

## Decision

Make `append_turn` idempotent on `(conversation_id, message_id)`:

- When `message_id` is present and a turn with that id already exists in
  the conversation, return the existing rowid without inserting (first
  write wins; head/title side effects already applied by that write).
- `message_id=None` (anonymous turns) always inserts, as today — no key,
  no dedupe claim.
- Check-and-insert stays inside the existing `self._lock` + connection
  transaction, so concurrent retries cannot race two inserts. No schema
  change needed.

## Non-goals

- No UNIQUE index migration (code-level check under the store lock is
  sufficient for the single-connection store; schema change would need
  legacy-duplicate reconciliation first).
- No content-diffing on retry (same id + different content keeps the
  first write — standard idempotency-key semantics).

## Reuse

- `add_citations`' documented idempotent-retry contract in the same
  class — this aligns the turn write with its own citations write.
- Existing conversation tests in `test_studio_memory.py` extended.
- Screened rounds 1–88 by diff: Round 80/84 touched observation dedupe
  in this file — `append_turn` untouched.
