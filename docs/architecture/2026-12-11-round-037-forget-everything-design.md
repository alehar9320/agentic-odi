# Round 37 — "Forget everything" leaves the brief and live share links behind

## The flaw

The Studio memory panel promises "Forget everything, including this
thread?" (`MemoryPanel.tsx`) and `DELETE /memory` calls
`StudioMemory.clear_memory()` (`apps/studio-api/.../studio/memory.py:1112-1118`).
That method deletes five tables — `turn_citations`, `turns`,
`observations`, `theses`, `conversations` — and stops:

- **`brief` survives.** The standing context block (product name, target
  user, job statement, core problem) remains in the database and is
  re-injected into chat prompt context (`chat.py` brief injection), so the
  "forgotten" context keeps shaping answers after the user explicitly
  erased memory.
- **`shares` survive.** Share rows — including live, unrevoked, unexpired
  share links by `token_hash` — remain resolvable via
  `get_share_by_token_hash` after "forget everything". Anyone holding a
  share link keeps access to the artifact after the owner chose to forget.

Verified first-hand on `origin/main` (40aa5cdd9): save a brief + create a
share, `clear_memory()`, then `get_brief()` still returns the brief and
`get_share_by_token_hash(...)` still resolves the live share.

The local twin diverges the same way: `LocalMemoryService.clearMemory()`
(`apps/studio/src/bff/memory/localMemoryService.ts:243-250`) clears
observations and every conversation's turns, but leaves the conversation
rows themselves (whose titles are the first user message) in the store.

## Root cause

`clear_memory` was written when memory meant conversations/observations;
the brief and shares tables were added later (same module, adjacent
sections) without extending the clear list, and no completeness pin ties
"everything" to the actual table inventory — the existing tests assert
only conversations/observations removal. The TS twin repeated the pattern
against the store's conversation list it already fetches for turn-clearing
but never deletes.

## Why it matters

"Forget everything" is a privacy action: the user confirms erasure of
everything the product remembers about them. Leaving the brief (identifying
product/user context injected into every future prompt) and live share
links (capability URLs granting read access) in place makes the erasure
false in exactly the dimensions a privacy-conscious user cares about most.
Server and local twins also disagree, so the same button means different
things depending on deployment.

## Decision

Make forget-everything complete on both stores:

1. **`StudioMemory.clear_memory`** also deletes from `brief` and `shares`
   inside the same lock/transaction as the existing five deletes, keeping
   `get_brief()` → `None` and share resolution → `None`/`[]` afterwards.
2. **`LocalMemoryService.clearMemory`** also deletes each conversation row
   (existing `deleteConversation` store primitive) after clearing its
   turns, so the local twin matches server semantics: no conversation
   rows (hence no first-message titles) remain.
3. Pin completeness in tests on both sides: after clear, brief is gone,
   shares are gone (by id, by token hash, and list), and locally the
   conversation list is empty — alongside the existing
   conversations/observations pins, which stay green.

Deletion order within the Python transaction follows the existing
child-first order (citations → turns → observations → theses →
conversations), with brief/shares appended; no FK constraints exist
between these tables (plain `DELETE FROM` per table today), so order is
not load-bearing.

## Non-goals

- No change to share creation/revocation/expiry semantics, brief
  save/get semantics, or the `DELETE /memory` route shape (`{"ok": true}`).
- No soft-delete/tombstone design: forget means gone, as today for the
  five tables already cleared.
- No change to MemoryPanel copy — the fix makes the existing promise true.
- Drafts/outbox clearing on the local side is untouched (pre-existing
  store semantics, separate concern).

## Reuse

- The existing `clear_memory` transaction shape (one lock, one connection
  transaction, per-table DELETEs) extended by two statements.
- The store's existing `deleteConversation` primitive in the TS
  `LocalStore` interface — no new store API needed.
- Existing pins (`test_clear_memory_removes_conversations_and_observations`
  in both the API suite and `test_studio_memory.py`) extended to the full
  inventory.
- No new dependency; provenance n/a.
