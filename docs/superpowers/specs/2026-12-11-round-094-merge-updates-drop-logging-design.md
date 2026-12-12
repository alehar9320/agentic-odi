# Round 94 — `_merge_updates` silently drops replayed updates (missing entity / failed validation)

## The flaw

`SQLiteRepository._merge_updates` (`sqlite_repository.py:484`, the single
merge path for every `*_UPDATED` replay) swallows two failure modes:

```python
entity = entities.get(p["id"])
if entity is None:
    return                      # update for a nonexistent entity: silent
...
try:
    entities[p["id"]] = model.model_validate(current)
except ValidationError:
    pass                        # invalid update payload: silent
```

Verified first-hand on `origin/main`: append `JOB_UPDATED`
`{id: j1, updates: {name: 123}}` (fails `Job` validation) and
`JOB_UPDATED` for a ghost id, reload — the job keeps its old name, the
ghost stays absent, **zero log output**, and the replay cursor advances
past both events exactly as if they had applied. Live state silently
diverges from the append-only log: the events are in the store, the
entities are not, and nothing anywhere records the discrepancy.

Round 93 made unknown *types* observable on the same replay path; known
types with unusable payloads remain invisible.

## Root cause

Replay tolerance (never crash on a bad historical event) was implemented
as total silence. Tolerance is correct — replay must converge, not brick
on one bad row — but silent tolerance destroys the signal that the log
and the snapshot disagree, which is precisely what an operator needs when
a writer bug or version skew starts emitting invalid updates.

## Decision

Keep drop-and-continue semantics; log each distinct drop once:

- Module logger (same `log` Round 93 introduces on its branch — dedupe
  at merge) and a per-instance warned set reset in `_load_snapshot`,
  keyed by `(model name, entity id, reason)`.
- Missing-entity and validation-failure drops each emit one WARNING
  naming model, entity id, and reason ("update for missing entity" /
  "update failed validation"); repeats for the same key stay silent.
- `_merge_updates` becomes an instance method (all 20 call sites already
  invoke it via `self.`); applied-update behavior is unchanged.
- Valid replays produce no warnings — tour/guide command output is
  unaffected (verified in Round 93's lesson: only actual drops speak).

## Non-goals

- No change to drop semantics themselves (old entity retained on failed
  validation; missing entity stays missing).
- No change to `_apply_event` unknown-type handling (Round 93).
- Payloads missing `id` entirely still raise as today (pre-existing
  `KeyError` contract, not a drop).

## Reuse

- Round 93's warn-once-per-key pattern and module logger (merge dedupe).
- Existing snapshot/replay tests extended with caplog pins.
- Screened rounds 1–93 by diff: Round 21/24 added `_validate_update`
  domain validation on the *write* path in `repository.py` — replay-side
  drop observability untouched.
