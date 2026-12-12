# Round 34 — malformed workspace import irreversibly wipes the local workspace

## The flaw

Workspace import (`StudioBff.importWorkspace`,
`apps/studio/src/bff/index.ts:251-270`) is the recovery path for a user's
backup file. It validates only `version === 1`. `restore()` in both local
stores then destroys first and validates never:

- **IndexedDB** (`indexedDbStore.ts:521-556`): `await this.clearAll()`
  commits as its own transaction *before* the puts transaction starts.
  Only then does it iterate `snapshot.jobs/steps/outcomes/observations/
  conversations/turns` with no shape guard (only `evidence` and
  `score_snapshots` got `?? []`). A truncated/corrupt/hand-edited backup
  like `{"version":1}` passes validation, the wipe commits, then
  `snapshot.jobs.map` throws `TypeError`. A record lacking its keyPath
  `id` fails mid-puts with `DataError` — again after the clear committed.
- **MemoryStore** (`memoryStore.ts:429-470`): clears each map in turn
  (`this.jobs.clear()`, …) *before* iterating the corresponding snapshot
  array; a missing array throws after that map is already empty, leaving a
  half-wiped store.

Verified by execution (scout repro, vitest against real
`StudioBff`+`MemoryLocalStore`): seed 1 job → `importWorkspace('{"version":1}')`
throws `TypeError: snapshot.jobs is not iterable` → jobs afterwards: **0**.
Entry point `DataSection.tsx` passes raw file text with no confirmation, so
one bad file pick during backup recovery permanently destroys the workspace
the backup was meant to restore. Screened: no round 1–33 branch touched
these files (round 8 touched SettingsContext only).

## Root cause

Two compounding choices: validation at the trust boundary checks only the
version discriminator, not the payload shape the restore actually
consumes; and `restore` is sequenced as destructive-clear *then*
best-effort-insert across separate commits, instead of validate-then-
replace atomically. The clear-first ordering was presumably for simplicity
("empty, then fill"), but it converts every malformed-input failure mode
into data loss, and even well-formed-but-invalid records (missing keyPath
`id`) abort the puts after the clear has committed.

## Why it matters

Total, irreversible loss of the local workspace, triggered by exactly the
corrupt-backup scenario import exists for. There is no undo: the local
store is the only copy in local-first mode. A recovery feature that
destroys the patient on a malformed file is worse than no recovery feature.

## Decision

Validate the full shape before touching anything, and make restore atomic
in both stores:

1. **Shared shape validator** in `store/types.ts`
   (`assertWorkspaceSnapshotShape`): the snapshot must be an object whose
   required collections (`jobs`, `steps`, `outcomes`, `evidence`,
   `observations`, `conversations`, `turns`) are arrays, and
   `score_snapshots`, when present, is an array. Every record must be a
   non-null object carrying its keyPath id — a non-empty string for the
   string-keyed stores, string-or-finite-number for `turns` (whose
   IndexedDB key is numeric/auto-increment while the domain type is a
   string) — and the five seq-bearing collections (`jobs`, `steps`,
   `outcomes`, `evidence`, `score_snapshots`) must carry a finite numeric
   `seq` (the restore derives its counters from them; a missing `seq`
   currently poisons `this.seq` to `NaN`). First violation throws a
   `TypeError` naming the field.
2. **`importWorkspace` validates before calling `restore`**, wrapping
   shape failures in the existing `BffError("validation", "…not a valid
   version 1 workspace snapshot…", suggestion)` used for bad JSON/version,
   so malformed files fail with guidance and the store is never touched.
3. **IndexedDB `restore` is single-transaction**: assert shape first, then
   one readwrite transaction over every store `clearAll` touches (meta,
   jobs, steps, outcomes, evidence, observations, outbox, conversations,
   turns, interview_drafts, score_snapshots) — clear each, put each, one
   commit. Any failure aborts the transaction and the previous workspace
   survives intact. `clearAll()` itself is unchanged for its other callers.
4. **MemoryStore `restore` builds replacement collections first** (new
   maps/array from the validated snapshot, seq/turn counters derived),
   and only then swaps contents into the live maps — a throw during build
   leaves the current workspace untouched. Its existing clear-set
   (no drafts clear) is preserved; that asymmetry with IndexedDB is
   pre-existing and out of scope.

## Non-goals

- No deeper record validation (field types beyond id/seq, referential
  integrity between jobs/steps/outcomes) — shape-at-the-boundary plus
  atomic replace is the fix; semantic validation remains the repositories'
  job on subsequent writes.
- No confirmation dialog addition in `DataSection` (defense in depth could
  follow, but atomicity makes a bad import non-destructive by itself).
- No change to export format (`version: 1` shape unchanged; older exports
  with `score_snapshots` absent still import).
- No change to `clearAll` semantics for its non-restore callers.

## Reuse

- `WorkspaceSnapshot` in `store/types.ts` as the single shape definition —
  the validator sits beside it so type and check cannot drift apart.
- IndexedDB's existing transaction/`idb` patterns in the same file
  (`clearAll`'s store list, the puts transaction) merged into one.
- MemoryStore's existing map/array structures, built-then-swapped.
- `BffError("validation", …)` + suggestion pattern already used for bad
  JSON and bad version in `importWorkspace`.
- No new dependency; provenance n/a.
