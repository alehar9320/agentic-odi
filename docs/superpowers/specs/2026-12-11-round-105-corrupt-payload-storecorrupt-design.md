# Round 105 — Corrupt event payload crashes `get_stream` with raw `JSONDecodeError` instead of `StoreCorrupt`

## The flaw

`IntentStore._to_event` (`intent_store.py:257-268`) parses each row's
payload inline:

```python
payload=json.loads(row[6]) if row[6] else {},
```

A payload column that is not valid JSON (hand-edited store, torn write
from an older build, disk damage that passed the open-time integrity
gate) escapes as a bare `json.JSONDecodeError`. Verified first-hand on
`origin/main`: corrupt one payload via SQL, then `get_stream()` raises
`JSONDecodeError: Expecting value: line 1 column 1 (char 0)`.

Every read in the system funnels through `get_stream` (repository
`_sync`, funnel `_records` is guarded, remote pull). The store layer has
a precise corruption taxonomy already — `StoreCorrupt` for damaged
stores (raised at open, naming the file), `StoreError` for unwritable
stores — and the CLI backend maps them distinctly (R32: `StoreCorrupt`
stays a plain surfaced error; `StoreError` becomes unavailable). A raw
`JSONDecodeError` bypasses all of it: wrong type, no file named, no
event id named, unclassifiable by every handler that keys on the
hierarchy.

## Root cause

Payload decoding was treated as infallible because `append` always
writes `json.dumps` output. The write-side invariant was never enforced
on the read side, so corruption discovered at read time has no domain
error to wear — it leaks the parser's raw exception across every layer
above the store.

## Decision

Decode failures become `StoreCorrupt` naming file and event:

- `_to_event` becomes an instance method (its only caller is
  `get_stream`) so it can use `self._db_path`.
- `json.loads` failures raise
  `StoreCorrupt(self._db_path, [f"event {row[0]} payload is not valid JSON: {exc}"])`,
  preserving the existing corruption message shape (path + problems).
- Valid payloads, empty-payload `{}` fallback, and all other row
  handling unchanged.

## Non-goals

- No repair/quarantine of corrupt rows (acknowledge-and-surface: the
  store contract since the integrity gate is fail-reads-loudly, never
  silently skip — skipping would diverge snapshots invisibly, cf.
  Round 93's pinned ignore only for *unknown types* with intact payloads).
- No change to open-time integrity gating.
- Funnel payloads ride the same decode (their reader already tolerates
  store-read failures by design).

## Reuse

- `StoreCorrupt(path, problems)` — the exact constructor the open-time
  gate at `intent_store.py:68` already uses.
- Existing corrupted-store test patterns (`test_intent_store.py`).
- Screened rounds 1–104 by diff: Round 93 logged unknown *types* in
  `sqlite_repository._apply_event`; payload *decoding* in
  `intent_store._to_event` untouched.
