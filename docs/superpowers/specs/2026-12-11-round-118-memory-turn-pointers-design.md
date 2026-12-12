# Round 118 — Studio memory accepts dangling and cross-conversation turn-graph pointers

## The flaw

Two writers in `apps/studio-api/.../studio/memory.py` store turn-graph
pointers verbatim, with no existence or same-conversation check:

- `append_turn` (`memory.py:651-664`) inserts `parent_id` as supplied.
- `set_head` (`memory.py:767-780`) persists any `head_id` string; only the
  conversation's existence is checked.

Verified first-hand on `origin/main`:

```
append_turn(A, parent_id='msg-b1')   # msg-b1 lives in conversation B -> stored in A
append_turn(A, parent_id='nope')     # no such turn anywhere          -> stored
set_head(A, 'msg-does-not-exist')    -> head_id persisted: 'msg-does-not-exist'
set_head(A, 'msg-b1')                -> head_id persisted: 'msg-b1' (foreign)
```

`head_id` decides which branch a reload shows, and `parent_id` builds the
tree the UI renders. A dangling or foreign pointer therefore wedges the
conversation view (empty/wrong branch) in persisted state with no
server-side way to detect it, written through the normal API surface
(`PATCH /conversations/{id}` at `router.py:2006-2007`). Every sibling
mutator validates its references — `append_turn` itself checks the
conversation exists and the role is known (`memory.py:640-649`) — these two
pointers are the hole.

Screening: all six prior `memory.py` rounds identified (037 forget, 080/084
observation dedupe, 089 `append_turn` idempotency, 090 thesis finiteness,
106 citation turn validation). Round 89's diff adds only a
`(conversation_id, message_id)` lookup — grep of every round's `memory.py`
diff for `set_head`/`parent_id` changes: none validate pointers.

## Root cause

Reference validation stops at the conversation boundary. The writers treat
client-supplied message ids as trusted labels rather than as references
that must resolve inside the same conversation — the exact invariant the
tree/head semantics depend on.

## Decision

Validate at the storage seam, under the existing lock, before any write:

- `append_turn`: a non-`None` `parent_id` must match a turn row in the same
  conversation (`message_id` equality); otherwise raise
  `MemoryError(f"unknown parent turn: {parent_id}")` and insert nothing.
- `set_head`: a non-`None` `head_id` must match a turn in the same
  conversation; otherwise raise `MemoryError(f"unknown head turn: {head_id}")`
  and persist nothing. `None` (clear the head) stays legal.
- Router: `patch_conversation` maps `MemoryError` (which
  `ConversationNotFoundError` subclasses — the 404 rung stays first) to
  `StudioErrorCode.VALIDATION` (422) so the API rejects a bogus head with a
  client error instead of a bare 500.

Valid same-conversation pointers, `None` parents/heads, and auto-head
updates from `append_turn` (whose `message_id` was just inserted into that
same conversation) are unchanged.

## Atomic steps

1. RED pins in `apps/studio-api/tests/test_studio_conversations.py`:
   cross-conversation parent rejected + nothing inserted; dangling parent
   rejected; same-conversation parent accepted (regression);
   `set_head` dangling/cross rejected with head unchanged; `set_head(None)`
   clears; valid head accepted; HTTP `PATCH` with dangling `head_id` → 422
   and stored head unchanged.
2. Add the same-conversation existence checks in `append_turn` and
   `set_head`; add the `MemoryError` → `VALIDATION` rung in
   `patch_conversation`.
3. Run conversation/memory suites + `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The module's existing `MemoryError` signal (theses/observations already
raise it for unknown references) and the router's `VALIDATION` mapping used
throughout. No new exception type, no schema change.
