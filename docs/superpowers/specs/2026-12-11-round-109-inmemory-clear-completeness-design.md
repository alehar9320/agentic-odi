# Round 109 — InMemory `clear()` leaves six entity groups behind (proposals, studies, conversations, messages, observations, brief)

## The flaw

`InMemoryRepository.clear()` (`repository.py:1406-1437`) hand-lists the
dicts to empty — and the list drifted from `__init__`'s state fields.
Verified first-hand on `origin/main`: seed one entry each into
`proposals`, `studies`, `conversations`, `messages`, `observations`,
and `brief`, call `clear()`, and all six survive:

```
proposals after clear: ['p1']        studies after clear: ['s1']
conversations after clear: ['c1']    messages after clear: ['m1']
observations after clear: ['o1']     brief after clear: ['brief']
```

SQLite `clear()` wipes the event store and reloads a fresh snapshot —
every group empty. So the backends disagree on what "clear" means: the
in-memory backend (tests, demos, ephemeral workspaces) resurrects
proposals, studies, whole conversations, memory observations, and the
saved brief after an explicit clear. `reload()` on InMemory delegates
to `clear()`, so a reload does not reload.

The body also clears `candidates` three times and
`extracted_candidates` twice — copy-paste drift from the same unmaintained
list.

## Root cause

Reset completeness by hand-enumeration, twice removed from the state
declaration: `__init__` grew six dicts (proposals, studies, conversations,
messages, observations, brief) after `clear()` was written, and nothing
asserted the two lists agree. SQLite cannot drift this way because its
reset is structural (wipe log + rebuild snapshot), not enumerative.

## Decision

Make `clear()` enumerate exactly `__init__`'s state fields, once each,
in declaration order:

- Add the six missing clears: `proposals`, `studies`, `conversations`,
  `messages`, `observations`, `brief`.
- Remove the duplicate `candidates`/`extracted_candidates` clears.
- Counters (`_last_event_id`, `_last_input_event_id`) reset as today.

And pin it with a parity test that seeds all six groups on both
backends and asserts emptiness after `clear()`, so the next field added
to `__init__` without a clear fails loudly instead of drifting.

## Non-goals

- No change to SQLite clear semantics (already complete by construction).
- No structural refactor (e.g. deriving clear from `__init__` field
  introspection) — explicit enumeration plus the parity pin is the
  smallest honest guard, matching the module's existing style.
- Round 37's forget-everything work (brief/shares in the *memory* store)
  is a different store; untouched.

## Reuse

- `__init__` field list as the canonical enumeration (single source).
- Existing both-backend parity harness (`repo` fixture params).
- Screened rounds 1–108 by diff: Round 108 fixed InMemory *delete*
  cascades in this file; `clear()` reset completeness untouched.
