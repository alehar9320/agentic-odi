# Round 139 — `list_messages` bypasses pagination validation — `limit=0` returns everything, negative limits return wrong slices, unknown `before` cursor ignored

## The flaw

Both `list_messages` implementations hand-roll tail-slicing instead of going
through the validated `page()` helper (`repository.py:81-92`, which rejects
negative limit/offset and where `limit=0` → `[]`):

- `InMemoryRepository.list_messages` (`repository.py:1130-1143`)
- `SQLiteRepository.list_messages` (`sqlite_repository.py:1396-1411`)

Both do `items[-limit:]` when `limit is not None`, and silently skip the
`before` filter when the id is not in the conversation. Verified first-hand
on `origin/main` (in-memory repo, five messages m0..m4):

```
list_messages(limit=0)              -> [m0, m1, m2, m3, m4]   (everything!)
list_messages(limit=-2)             -> [m2, m3, m4]           (wrong window)
list_messages(limit=2, before='nope') -> [m3, m4]             (latest tail, cursor ignored)
list_messages(limit=2, before=<m1>)   -> [m0]                 (correct)
```

Silent wrong results on a public service API (`ODIService.conversation_thread`,
`services.py:2199`): `limit=0` dumps the whole transcript instead of nothing
(perf/privacy surprise), negative limits silently return a wrong window, and
a stale/foreign `before` cursor silently returns the latest tail — a paging
client loops forever re-fetching the same page, believing it is paging
backwards. This is precisely the failure mode `page()` was written to
prevent ("both repositories reject a nonsensical page the same way instead
of silently slicing from the end"); `list_messages` never got the guard.

Screening: grep for `list_messages` over every round branch diff (all files)
= zero hits. Distinct from R112 (`intent_store.get_stream` cursors, different
method/store).

## Root cause

Tail-slicing via negative indexing (`items[-limit:]`) has three degenerate
cases the hand-rolled code inherits silently: `-0` is `0`, so `items[-0:]`
is the whole list; a negative limit negates into a forward slice from an
offset; and the `before` filter is conditional (`if before in ids`), so an
unknown cursor is indistinguishable from no cursor. Neither implementation
validates, so the two repositories share the bug verbatim.

## Decision

Validate identically in both repositories, mirroring `page()`'s contract
and the unknown-reference idiom used elsewhere (R106/R112):

- `limit is not None and limit < 0` →
  `ValueError("limit must be >= 0")` (the exact `page()` message).
- Unknown `before` (not an id of a message in this conversation) →
  `ValueError(f"unknown message: {before}")` instead of silently skipping
  the filter.
- `limit == 0` → `[]` (guard the tail slice: `items[-limit:] if limit else []`).

Validation runs before slicing in both implementations; valid calls
(positive limit, known `before`, `None` limit) are byte-identical to
today. The two implementations keep their existing mirrored structure —
the guard is four lines in each, applied identically, as with prior
repository parity fixes.

## Atomic steps

1. RED pins in `packages/core/tests/test_conversations.py` (both
   repositories via the existing service/seed helpers where applicable):
   `limit=0` → `[]`; `limit=-2` → `ValueError`; unknown `before` →
   `ValueError` naming the cursor; known-`before` tail and default
   full-thread behavior unchanged.
2. GREEN: identical validation in `InMemoryRepository.list_messages` and
   `SQLiteRepository.list_messages`.
3. Run conversations + repository suites + `ruff check`/`ruff format`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

`page()`'s validated-pagination contract (messages and wording) applied at
the conversation-tail seam. No new helper needed — the guard mirrors the
repositories' existing mirrored-implementation pattern.
