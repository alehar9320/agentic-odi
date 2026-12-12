# Round 33 — demo loader overwrites rows at deterministic ids, relabelling user rows as deletable demo data

## The flaw

`load_demo` (`packages/core/src/agentic_odi_core/demo.py:231-255`) promises:
"a second load is a no-op" and "never touches the user's own rows", and the
CLI repeats it ("loading never clears or overwrites the user's own rows").
The implementation instead **upserts by deterministic id**: it calls
`repo.add_job/add_step/add_outcome/add_evidence` unconditionally, and both
repository implementations overwrite the dict entry / replay-replace the
row at that id.

Verified first-hand on `origin/main` (40aa5cdd9):

1. **Edits to demo rows are silently reset.** Load the demo, edit
   `demo-outcome-1`'s statement, load again → the fixture statement is back.
   A newcomer who tweaks the sample loses the tweak with no warning.
2. **A user row at a demo id is overwritten *and relabelled*.** Plant
   `Job(id="demo-job-1", name="My real job", origin="user")`, then load:
   the row becomes the demo job with `origin="demo"`. The CLI's
   `odi demo clear` deletes rows by `origin="demo"` — so the user's own row,
   having been relabelled, is now **deletable by demo-clear**, cascade and
   all. The labelling that exists to protect user data ("the sample can
   never be mistaken for the user's own data") becomes the mechanism that
   endangers it.

## Root cause

Deterministic ids were chosen so a second load lands on the same rows
(idempotence by identity), but idempotence was implemented as upsert
(write-regardless) rather than insert-if-absent. Identity was confused
with overwrite permission: occupying an id is treated as owning the row
already there, whatever its origin or contents. The counts test
("loading twice leaves counts unchanged") passes under both semantics, so
the drift between docstring and behavior was invisible.

## Why it matters

The demo loader runs against the user's real store by design (that's the
point — a filled canvas in *their* workspace). Overwriting edits violates
the documented additive-only contract, and relabelling a user row as demo
data arms `demo clear` to delete real work. Both failures are silent: no
error, no diff report, just changed/deleted rows after a command whose
help text promises the opposite.

## Decision

Make loading insert-only-if-absent, per deterministic id:

- For each fixture row (job, steps, outcomes, evidence), insert it **only
  when no row with that id exists** in the repository (via the protocol's
  existing `get_job`/`get_step`/`get_outcome`/`get_evidence`). Existing
  rows — demo-origin edits or user rows — are left byte-for-byte untouched.
- `DemoLoadResult` counts become honest per-load numbers: rows actually
  inserted by *this* call (first load: 1/8/40/12 as today; second load:
  0/0/0/0). The CLI payload inherits the honest counts with no CLI change.
- Docstrings updated to state the insert-only rule (demo.py module and
  `load_demo`; the CLI copy already promises additive-only and now matches).

No behavior change for the first load into an empty store, and demo-clear
semantics are untouched (it still removes exactly the rows demo loading
actually inserted and labelled).

## Non-goals

- No id-namespacing change (demo ids stay deterministic `demo-*`) and no
  migration of already-overwritten rows (unrecoverable by definition; the
  fix prevents recurrence).
- No change to fixture contents, counts of the corpus (1/8/40/12), or
  `StoreDemoLoader`'s surface.
- No conflict error/reporting on skipped rows: skipping *is* the documented
  no-op second-load behavior; a report field could be added later if a
  surface needs it.

## Reuse

- The `Repository` protocol's existing getters (`get_job`, `get_step`,
  `get_outcome`, `get_evidence`) — insert-if-absent needs no new repository
  primitive, mirroring how `add_evidence`'s dedupe returns existing rows in
  `services.py` instead of duplicating.
- `DemoLoadResult` as the existing counts channel (CLI JSON payload already
  renders it).
- Existing `test_demo.py` pins (exact counts on first load, counts
  unchanged on second, additive with user rows at *other* ids) as the base.
- No new dependency; provenance n/a.
