# Round 53 (sample cleanup cascade) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** Sample cleanup never deletes the sample job/step when non-sample records live under them in the canvas; sample leaf records are still removed, and plans without foreign children are unchanged.

**Architecture:** In `sampleCleanup.ts`: foreign-child detection from `CanvasData` (job-blocked / step-blocked), applied in `sampleRecordsIn` and in new `planSampleRemovalForCanvas(canvas, ...lists)`; `FirstRunWizard.startOwn` switches to the canvas-aware planner.

**Tech Stack:** TypeScript, vitest (`apps/studio/src/onboarding/sampleCleanup.test.ts`, `FirstRunWizard.test.tsx`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-053-sample-cleanup-cascade-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–52 hunks (verified: no round branch touched `sampleCleanup.ts`/`sampleLoop.ts`).
- Reuse ladder: existing plan pipeline + `SAMPLE_*_IDS` constants; server cascade semantics untouched. No new dependency. Provenance: n/a.
- TDD: RED tests watched failing first (plan includes job deletion despite foreign child).
- Sandbox `node_modules` stale for full typecheck; single-file vitest is the evidence (CI fresh-installs). Gitignored local stubs may exist — never commit them.

## Review Focus

- Foreign outcome under `SAMPLE-JOB`: plan excludes job; sample leaf deletions still planned; `deleteJob` never called.
- Foreign outcome linked to `SAMPLE-STEP` (foreign job): plan excludes both step and job.
- No foreign children: plan identical to today (existing pins green).
- Wizard `startOwn` uses the canvas-aware planner with the live canvas.

---

### Task 1: RED tests in `sampleCleanup.test.ts`

**Files:**
- Modify: `apps/studio/src/onboarding/sampleCleanup.test.ts`

**Interfaces:**
- Consumes: `sampleRecordsIn`, `planSampleRemoval`, `removeSampleRecords` (new `planSampleRemovalForCanvas` post-fix).
- Produces: failing pins for foreign-child parent blocking.

- [ ] **Step 1: Write the failing tests**

```ts
it("does not delete the sample job when a person's outcome lives under it", async () => {
  const canvas = {
    jobs: [{ id: SAMPLE_JOB_ID }],
    steps: [{ id: "SAMPLE-STEP", job_id: SAMPLE_JOB_ID }],
    outcomes: [
      { id: SAMPLE_OUTCOME_ID, job_id: SAMPLE_JOB_ID, step_id: "SAMPLE-STEP" },
      { id: "USER-O1", job_id: SAMPLE_JOB_ID, step_id: "SAMPLE-STEP" },
    ],
    evidence: [{ id: "SAMPLE-E1", job_id: SAMPLE_JOB_ID, step_id: "SAMPLE-STEP" }],
    source: "local" as const,
  } as unknown as CanvasData;
  const ops = actions();
  const plan = planSampleRemovalForCanvas(canvas, sampleRecordsForTour(), sampleRecordsIn(canvas));
  await removeSampleRecords(plan, ops);
  expect(ops.deleteJob).not.toHaveBeenCalled();
  expect(ops.removed.map(r => r.id)).not.toContain("USER-O1");
});
```
(A second pin: foreign outcome linked only via `step_id` blocks step+job.)

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd apps/studio && npx vitest run src/onboarding/sampleCleanup.test.ts`
Expected: FAIL — plan includes job deletion (or helper missing) despite the foreign child.

- [ ] **Step 3: Implement foreign-child guard + canvas planner**

`sampleCleanup.ts`: blocked-parent detection from canvas; apply in
`sampleRecordsIn`; add `planSampleRemovalForCanvas`; export it.
`FirstRunWizard.tsx`: `startOwn` uses it with `canvasState.data`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd apps/studio && npx vitest run src/onboarding/sampleCleanup.test.ts src/onboarding/FirstRunWizard.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/studio/src/onboarding/sampleCleanup.ts apps/studio/src/onboarding/FirstRunWizard.tsx apps/studio/src/onboarding/sampleCleanup.test.ts
git commit -m "fix(studio): sample cleanup never deletes a job or step holding foreign records"
```

### Task 2: Verify and PR

**Files:**
- Modify: none planned.

- [ ] **Step 1: Changed-slice verification**

Run: targeted vitest (above); `uv run python scripts/verify.py --changed`,
then `--default` (clear `.mypy_cache` first if spurious errors appear;
report actual Studio outcomes honestly).

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main
--head-ref origin/opencode/2026-12-11-round-053`; check `body-truth`;
update the draft PR from the plan commit.
