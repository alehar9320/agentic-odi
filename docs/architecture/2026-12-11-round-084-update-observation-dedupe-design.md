# Round 84 — `update_observation` text edit bypasses dedupe: two active rows, one claim

## The flaw

`add_observation` guarantees at most one live row per
`(subject_type, subject_id, text)` claim. `update_observation`
(`memory.py:994-1031`) applies a text edit with no dedupe check at all.
Reproduced first-hand on `origin/main` (`StudioMemory(":memory:")`):

```
before: A 'Owns activation.' (outcome O-12), B 'Drives activation.' (O-12)
update_observation(B, text='Owns activation.')
after:  A 'Owns activation.' suggested, B 'Owns activation.' suggested
active duplicates for same claim: 2
```

Consequences: the duplicated claim renders twice in lists/context, its
confidence updates split across two rows (later adds dedupe to the
earliest, leaving the edited duplicate permanently stale), and dismissal
of one copy does not dismiss the claim.

## Root cause

The one-live-row invariant was enforced only on the insert path. The
update path — the other way a row's `(subject, text)` identity changes —
never re-checked it, so the invariant existed only for rows that were
never edited.

## Decision

Enforce the same invariant on text edits, inside `update_observation`:

- When `text` actually changes, look for another **non-dismissed** row
  with the same `(subject_type, subject_id, new_text)` (null-subject rows
  match only null-subject rows, as in `_find_observation`).
- A hit raises `MemoryError` ("another observation already states …
  for this subject") before any UPDATE is applied — no partial write.
- Dismissed rows are not dedupe targets (consistent with Round 80's
  add-path ruling): editing onto a dismissed row's text is allowed and
  the edited row becomes the live carrier of that claim.
- Status/data/confidence-only edits are untouched; re-submitting the
  row's own current text is a no-op for the check.

## Non-goals

- No change to add-path dedupe (Round 80) or to dismissal/history.
- No auto-merge of the conflicting rows (the person resolves it via
  dismiss/edit — an explicit error, not a silent merge).
- Subject reassignment via update (not a supported field) untouched.

## Reuse

- `_find_observation`'s subject-matching shape (null-pair vs pair) and
  `MemoryError` (the module's conflict error, subclass of `ValueError`).
- Existing `test_update_observation_fields` harness.
- Screened rounds 1–83 by diff: Round 80 guarded the add path's dedupe;
  the update path in the same file is a distinct site.
