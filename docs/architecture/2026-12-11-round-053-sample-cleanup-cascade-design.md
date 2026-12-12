# Round 53 — sample cleanup's "nothing a person made can be matched" claim is false: deleting `SAMPLE-JOB` cascades to foreign records under it

## The flaw

The first-run tour's sample brief is removed when the person chooses
"Start your own job" (`FirstRunWizard.startOwn`), via
`planSampleRemoval(sampleRecordsForTour(), sampleRecordsIn(canvas))` →
`removeSampleRecords` (`apps/studio/src/onboarding/sampleCleanup.ts`).
The module and `sampleLoop.ts` state the invariant loudly: the plan is
built from fixed sample ids only, "so a record a person made can never
be matched" / "nothing else can be in it".

That holds for the *named* deletions — and is violated by the job (and
step) deletion's **server-side cascade**. `delete_job` in both
repositories (`repository.py:541-579`, `sqlite_repository.py:527-539` +
replay) deletes **all** steps, outcomes, customer outcomes,
alternatives, and interviews under the job — not just the sample ones.
`delete_step` likewise cascades to outcomes under the step. So if any
foreign record lives under `SAMPLE-JOB` (or links to `SAMPLE-STEP`) —
a person added an outcome to the sample job, or a build/import persisted
the sample job into a real canvas (acknowledged in
`FirstRunWizard.tsx:230-231`) and it acquired children — clicking
"Start your own job" silently deletes the person's records along with
the sample. Verified by execution on both stores (scout repro): job
`SAMPLE-JOB` + user outcome `USER-O1` under it; `delete_job('SAMPLE-JOB')`
→ `USER-O1` gone, in-memory and SQLite alike.

Precondition-gated today (the sample is normally render-only), which is
why this is latent rather than routinely triggered — but the invariant
is stated without qualification, and the persisted-sample path (seed
builds, workspace import) is exactly the path `startOwn`'s own comment
says it handles ("whether they live only in the rendered sample or
reached a canvas a build wrote them to").

Screened: no round 1–52 branch touched `sampleCleanup.ts`/`sampleLoop.ts`
(round 33 demo-load insert-only is the Python demo corpus, a different
sample system).

## Root cause

The cleanup plan models deletion as a flat list of independent record
deletions, but job/step deletion in this system is a *subtree* operation.
Identity matching ("only sample ids are named") protects records the
plan names directly; it says nothing about records the named deletions
reach indirectly through cascade rules defined in the repositories the
frontend plan was written against. The invariant was asserted at the
plan layer ("never in the plan") while the destructive reach lives one
layer down, in cascade semantics the plan layer doesn't model.

## Why it matters

Data loss of user-created records triggered by a routine onboarding
choice, in direct contradiction of the UI's and code's explicit safety
promise. The failure is silent (deletions succeed; the tour ends
normally), and the precondition (sample job persisted + foreign child)
is precisely the state the cleanup code claims to handle safely.

## Decision

Frontend-only guard, consistent with the module's plan-based style:
**skip the job (and step) deletion when the canvas shows any non-sample
child under it**, while still deleting the sample's own leaf records.

1. **Foreign-child detection from the canvas** (the same data
   `sampleRecordsIn` already reads):
   - *Job-blocked*: any step with `job_id === SAMPLE_JOB_ID` that is not
     the sample step; any outcome with `job_id === SAMPLE_JOB_ID` that
     is not a sample outcome; any evidence with `job_id === SAMPLE_JOB_ID`
     that is not sample evidence; or any non-sample outcome linked to
     `SAMPLE-STEP` (job deletion cascades through the sample step).
   - *Step-blocked*: any non-sample outcome or evidence whose
     `step_id === SAMPLE_STEP_ID`.
2. **`sampleRecordsIn` applies the guard**: when blocked, the job (resp.
   step) record is excluded from its result even though its id is a
   sample id — the sample's own leaf records are still collected.
3. **New `planSampleRemovalForCanvas(canvas, ...lists)`** wraps the
   existing merge/dedupe/order logic and additionally filters job/step
   entries when blocked — necessary because the wizard merges the
   unconditional `sampleRecordsForTour()` list, which must not re-add a
   blocked parent. `FirstRunWizard.startOwn` switches to it.
4. Leaf deletions (evidence, sample outcomes) proceed exactly as today
   in all cases; only the two cascade-bearing deletions are ever
   withheld, and only when foreign children are present in the canvas
   the wizard is actually looking at.

When no foreign children exist (the overwhelmingly common case), plans
are byte-identical to today.

## Non-goals

- No server/repository cascade change (`delete_job`'s subtree semantics
  are the product's documented behavior for explicit job deletion;
  only the sample-cleanup *plan* is guarded).
- No guard based on records invisible to the canvas (the frontend can
  only protect what it can see; the canvas is the same data the wizard
  renders, so this matches the decision surface).
- No change to step/job deletion when called directly by users outside
  sample cleanup.

## Reuse

- `sampleRecordsIn`/`planSampleRemoval`/`removeSampleRecords` plan
  pipeline in the same module — the guard is a filter at the two
  existing planning points, not a new mechanism.
- `SAMPLE_*_IDS` constants from `lib/sampleLoop.ts` as the sample-set
  definition (unchanged).
- Existing `sampleCleanup.test.ts` pins (child-first order, dedupe,
  sample-only naming, empty-canvas no-op) as regression base.
- No new dependency; provenance n/a.
