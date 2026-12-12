# Round 106 — `add_citations` accepts bool turn ids (binds as turn 1) and crashes raw on nonexistent turns

## The flaw

`StudioMemory.add_citations` (`memory.py:688-715`) resolves its turn with
`turn_id = turn if isinstance(turn, int) else turn.id` and writes
unconditionally. Verified first-hand on `origin/main`:

- `add_citations(True, claims)` — `bool` is an `int` subclass, so
  `turn_id=True`, which sqlite binds as `1`: the call **deletes turn 1's
  citations and rewrites them** with the caller's claims. A boolean
  where a row id was meant silently targets the first turn in the store.
- `add_citations(9999, claims)` (nonexistent turn) — raw
  `sqlite3.IntegrityError: FOREIGN KEY constraint failed` escapes
  (`PRAGMA foreign_keys = ON`, line 522), bypassing the module's
  `MemoryError` contract that every sibling write honors
  (`ConversationNotFoundError`, `ObservationNotFoundError`).
- Non-`Turn` objects without `.id` (strings, dicts) raise raw
  `AttributeError` on the else-branch.

Callers today pass the rowid returned by `append_turn` or a `Turn`
object, so reachability is via direct API misuse — but this is the
store's public write surface for citation provenance, and its neighbors
all validate turn/conversation existence before writing
(`append_turn` raises `ConversationNotFoundError`; `list_turns` too).

## Root cause

Turn resolution was a duck-typed convenience (`int` or "has `.id`")
with no type or existence contract. Python's `bool`-is-`int` and
sqlite's FK enforcement then turn caller mistakes into cross-turn
data corruption and raw storage crashes respectively.

## Decision

Validate the turn at the `add_citations` boundary, inside the lock
before the DELETE:

- `bool` turns are rejected outright (`MemoryError`).
- Accepted shapes: `int` row id, or a `Turn` whose `id` is an `int`
  (non-bool); anything else raises `MemoryError`.
- The resolved turn must exist (`SELECT 1 FROM turns WHERE id = ?`);
  otherwise `MemoryError` naming the id — never a raw FK violation.
- Valid int/`Turn` calls behave exactly as today (delete-then-rewrite
  idempotency preserved).

## Non-goals

- No change to citation row semantics, `claims_for_turn` mismatch
  handling, or `Turn` dataclass.
- No schema/FK changes (FK stays as backstop, no longer reachable).
- Round 89's `append_turn` idempotency is the sibling write path —
  untouched.

## Reuse

- `MemoryError` — the module's existing domain error for store misuse
  (parent of `ConversationNotFoundError`/`ObservationNotFoundError`).
- Existence-check idiom already in `append_turn`/`list_turns`.
- Screened rounds 1–105 by diff: citation writes untouched (Round 89
  touched `append_turn` in the same file — distinct method).
