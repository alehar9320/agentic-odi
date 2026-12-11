# Round 25 — `StoreCorrupt` crosses the wire as generic `internal`, losing its dedicated guidance

## The flaw

`remote.py`'s `_CODE_BY_ERROR` table maps exception types to
`StudioErrorCode` values "most specific first" (its own contract, and how
`ValueOutOfRangeError` correctly precedes its parent `ValidationError`).
The table has rungs for `StoreError` and `SerializationError` → `internal`,
but **no rung for `StoreCorrupt`** — even though `StudioErrorCode.STORE_CORRUPT`
exists with a dedicated message ("The database failed its integrity
check."), suggestion ("Restore a backup, then restart. The damaged file was
left untouched."), and HTTP status in `STATUS_FOR_CODE`.

`StoreCorrupt` subclasses `StoreError` (`errors.py:103`), so the first
matching rung wins generically: `code_for_error(StoreCorrupt(...))` returns
`INTERNAL`, and `error_envelope` emits
`{"code": "internal", "message": "Your database failed its integrity check: …", "suggestion": "Try again.", …}`.

Reproduced on `origin/main` (40aa5cdd9) via `uv run python`: `StoreCorrupt`
maps to `internal` with the generic message/suggestion, while the
`store_corrupt` vocabulary sits unused by this path.

## Root cause

The error-type hierarchy grew a `StoreCorrupt(StoreError)` specialization
(boot integrity gate) and the wire vocabulary grew a matching code, but the
dispatch table in `remote.py` — the one place exceptions become wire values
— never gained the specific rung. The table's own ordering rule ("most
specific first") was applied to `ValueOutOfRangeError` but missed here,
because `StoreError` already had a plausible-looking generic rung to catch
the subclass silently. No test pinned the mapping, so the drift was invisible:
`test_error_envelope_maps_each_failure_kind_to_a_code` covers seven kinds,
not integrity.

## Why it matters

`error_envelope` is the wire contract for the MCP server
(`mcp_server.py` builds its `{"error": …}` payloads from it). A corrupt
store is the one failure where the generic guidance is actively wrong:
"internal / Try again" invites a retry loop against a damaged file, while
the dedicated guidance says restore from backup and that the file was left
untouched. Clients branching on `code` (the envelope's stated purpose —
"branch on the kind of failure instead of matching message text") cannot
distinguish corruption from an arbitrary internal failure, so `store_corrupt`
handling built on the enum (as the Studio sidecar already does at boot) can
never fire for envelope-carried corruption.

## Decision

Add the missing specific rung, in the table's existing style and order:

- Import `StoreCorrupt` in `remote.py` (from `errors.py`, already imported
  from there) and insert `(StoreCorrupt, StudioErrorCode.STORE_CORRUPT)`
  immediately before the `(StoreError, StudioErrorCode.INTERNAL)` rung.

That is the whole fix: `message_for_code`, `suggestion_for_code`,
`retryable_for_code`, and `STATUS_FOR_CODE` already carry the
`store_corrupt` entries, so the envelope gains the correct code, message,
suggestion, and retryable=false with no table changes elsewhere.

`SchemaVersionError` and `MigrationError` (also `StoreError` subclasses)
have no dedicated `StudioErrorCode`, so they keep mapping to `internal`;
adding new wire codes for them is a vocabulary decision outside this round.

## Non-goals

- No new `StudioErrorCode` members and no changes to the message/suggestion/
  status tables — the vocabulary already exists and is correct.
- `errors.error_status` already maps `StoreError` (parent) to 500, which
  coincides with `STORE_CORRUPT`'s 500; HTTP status is unaffected.
- The Studio sidecar's own boot-integrity path is untouched (it already
  emits `store_corrupt` correctly through its own construction).

## Reuse

- The `_CODE_BY_ERROR` table's existing specific-before-general pattern
  (`ValueOutOfRangeError` before `ValidationError`, same comment).
- The already-defined `STORE_CORRUPT` entries in `STATUS_FOR_CODE`,
  `_MESSAGE_FOR_CODE`, and `_SUGGESTION_FOR_CODE` in the same module.
- `test_error_envelope_maps_each_failure_kind_to_a_code`'s case-table shape
  in `test_remote.py` for the pin.
- No new dependency; provenance n/a.
