# Round 93 — Unknown event types are silently dropped on replay (cursor advances past them)

## The flaw

`SQLiteRepository._apply_event` (`sqlite_repository.py:173-422`) is a long
`if/elif` chain over event types with **no `else`**. An unrecognized type
falls through untouched — and the epilogue at lines 420-422 still advances
`_last_event_id` (and `_last_input_event_id` for non-derived types) past
it. Verified first-hand on `origin/main`: appending `SOMETHING_ELSE` ×2
and `FUTURE_THING` to a store, then reloading, produces zero log output,
empty reads, and `last_event_id=3`.

Ignoring unknown types is pinned, deliberate forward-compatibility
(`test_snapshot_ignores_unknown_event_types`): an older binary opening a
newer store must not brick. But the drop is **silent** — indistinguishable
from a successful replay. A typo'd type name in a writer, or a store ahead
of this version, diverges live state from the log with no operator-visible
trace anywhere (the module has no logger at all).

## Root cause

The ignore-unknown contract was implemented as absence of handling rather
than as an explicit, observable branch. The cursor epilogue runs
unconditionally, so even the "skip" is invisible in every signal the
system emits.

## Decision

Keep the pinned ignore semantics; make every skip observable, once per
type per repository instance:

- Module logger (`logging.getLogger(__name__)`).
- Iteration note: `FUNNEL_EVENT` is a known non-entity type (analytics
  replayed straight from the store by the funnel reader), placed in an
  explicit `_IGNORED_EVENT_TYPES` branch ahead of the warn-once `else` —
  warning on it polluted every CLI sync's output (tour/guide failures in
  `--changed` proved it during this round's verification).
- `_apply_event` gains an `else` branch: first occurrence of each unknown
  type logs a WARNING naming the type and event id ("the store may be
  ahead of this version"); repeats of the same type in the same replay
  stay silent (a store with thousands of future events must not flood).
- Cursor advancement unchanged (pinned ignore semantics require moving
  past skipped events), as is replay order and all known-type handling.

## Non-goals

- No fail-loud raising on unknown types (would break the pinned
  forward-compatibility contract and brick newer stores).
- `_merge_updates`' silent validation-drop is a separate candidate site
  (its drops need entity-level context); untouched here.
- No change to `_DERIVED_EVENT_TYPES` cursor semantics.

## Reuse

- Stdlib `logging` (module precedent absent here, standard elsewhere in
  the codebase, e.g. studio-api probes/router).
- Existing pinned test (`test_snapshot_ignores_unknown_event_types`)
  stays green — reads still ignore unknown types.
- Screened rounds 1–92 by diff: Round 16 logged replay drops in the
  intent-merge layer; the SQLite `_apply_event` chain itself untouched.
