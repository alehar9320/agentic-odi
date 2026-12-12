# Round 34 (workspace import wipe) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** A malformed workspace import (missing collections, records without keyPath ids, missing seq) is rejected before anything is touched, and both stores' `restore` replaces the workspace atomically — IndexedDB in one transaction, MemoryStore by build-then-swap.

**Architecture:** `assertWorkspaceSnapshotShape` in `store/types.ts` (required arrays, id/seq checks, `TypeError` naming the field); `importWorkspace` wraps it in `BffError("validation", …)`; IndexedDB `restore` asserts then clears+puts in a single readwrite transaction over `clearAll`'s store set; MemoryStore `restore` asserts, builds replacement collections, then swaps contents and counters.

**Tech Stack:** TypeScript, vitest (`apps/studio/src/bff/index.test.ts`, `apps/studio/src/bff/store/indexedDbStore.test.ts`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-034-workspace-import-wipe-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–33 hunks (verified: no round branch touched the BFF import/restore files; round 8 touched SettingsContext only).
- Reuse ladder: `WorkspaceSnapshot` type as shape source; existing BffError validation pattern; IndexedDB single-tx patterns in the same file. No new dependency. Provenance: n/a.
- TDD: RED tests watched failing first (jobs 1 → 0 after malformed import).
- Sandbox `node_modules` is stale for full typecheck; single-file vitest runs are the evidence (CI fresh-installs).

## Review Focus

- `importWorkspace('{"version":1}')` rejects with validation guidance; pre-existing jobs untouched (MemoryStore via BFF).
- Snapshot with a record missing `id` (jobs[0]) rejects; workspace untouched.
- Direct `IndexedDB.restore` with a malformed snapshot rejects and prior rows survive (single-tx atomicity); a snapshot whose later record is invalid also leaves prior rows intact.
- Valid round-trip export→import unchanged (existing pins green); older export without `score_snapshots` still imports.

---

### Task 1: RED tests (BFF + IndexedDB suites)

**Files:**
- Modify: `apps/studio/src/bff/index.test.ts`, `apps/studio/src/bff/store/indexedDbStore.test.ts`

**Interfaces:**
- Consumes: `StudioBff.importWorkspace`, `IndexedDBLocalStore.restore`.
- Produces: failing pins for malformed-import preservation.

- [ ] **Step 1: Write the failing tests**

```ts
it("rejects a malformed snapshot without touching the workspace", async () => {
  const bff = makeBff();
  const job = await bff.data.createJob({ name: "Keep me" });
  await expect(bff.importWorkspace('{"version":1}')).rejects.toThrow(/snapshot/i);
  const jobs = await bff.data.fetchCanvas();
  expect(jobs.jobs.map((j) => j.id)).toEqual([job.id]);
});

it("rejects a snapshot whose record has no id, workspace untouched", async () => {
  const bff = makeBff();
  const job = await bff.data.createJob({ name: "Keep me" });
  const good = JSON.parse(await bff.exportWorkspace());
  delete good.jobs[0].id;
  await expect(bff.importWorkspace(JSON.stringify(good))).rejects.toThrow();
  const jobs = await bff.data.fetchCanvas();
  expect(jobs.jobs.map((j) => j.id)).toEqual([job.id]);
});
```
IndexedDB suite: seed a job via `putJob`, `restore({version:1} as never)`
rejects and `listJobs()` still returns the seeded job; likewise a
later-record-invalid snapshot.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd apps/studio && npx vitest run src/bff/index.test.ts src/bff/store/indexedDbStore.test.ts`
Expected: FAIL — malformed import throws TypeError after wiping (jobs 0).

- [ ] **Step 3: Implement validator + atomic restores**

`types.ts`: `assertWorkspaceSnapshotShape`. `index.ts`: wrap in BffError
validation. `indexedDbStore.ts`: assert, then single-tx clear+puts over
`clearAll`'s store list. `memoryStore.ts`: assert, build replacements,
swap contents + counters.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd apps/studio && npx vitest run src/bff/index.test.ts src/bff/store/indexedDbStore.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/studio/src/bff/index.ts apps/studio/src/bff/store/types.ts apps/studio/src/bff/store/indexedDbStore.ts apps/studio/src/bff/store/memoryStore.ts apps/studio/src/bff/index.test.ts apps/studio/src/bff/store/indexedDbStore.test.ts
git commit -m "fix(studio): malformed workspace imports can no longer wipe the local store"
```

### Task 2: Verify and PR

**Files:**
- Modify: none planned.

- [ ] **Step 1: Changed-slice verification**

Run: targeted vitest (above); `uv run python scripts/verify.py --changed`,
then `--default` (clear `.mypy_cache` first if spurious errors appear;
Studio typecheck may be sandbox-blocked by stale node_modules — report
actual outcomes, never claim it ran clean if it did not).

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main
--head-ref origin/opencode/2026-12-11-round-034`; check `body-truth`;
update the draft PR from the plan commit.
