# Round 69 — Job created and deleted while offline resurrects in the canvas

## The flaw

`applyPendingWrites` (`apps/studio/src/bff/pending.ts`) overlays queued
outbox writes onto a canvas read. It filters out ids with a pending delete
(lines 132–155), then the create loop (lines 157–179) re-adds **any** active
create whose id is absent from the filtered list:

```ts
if (record.entity === "job" && !jobs.some((job) => job.id === record.local_id)) {
  jobs.push(pendingJob(record.local_id, record.payload));
}
```

Sequence: user creates a job offline (`createJob` enqueues create,
`bff/index.ts:93`), then deletes it (`deleteJob` enqueues delete for the
same id, `index.ts:113`) — no queue compaction. The delete filters the row;
the create loop then sees the id missing and pushes it back as a live
`pending` card. The job reappears on every reload until both records
acknowledge: the user's delete visibly does not take effect. Same shape
for steps, outcomes, and evidence.

Scout reproducer (node/esbuild bundle): records
`[create job-x "Ghost", delete job-x]` over an empty canvas →
`jobs: [{"id":"job-x","name":"Ghost",…,"pending":true}]`.

## Root cause

The overlay computes create/delete sets independently and applies them in
fixed phases (filter deletes, then add creates) instead of folding the
queue in order. Last-operation-wins per id is the overlay's contract
("a pending delete hides it"), but phase ordering lets an earlier create
outrank a later delete.

## Decision

Fold create/delete per entity in queue order before applying:

- Replay active records in the order given (`listOutbox` is
  created-ordered): `create` adds to created-set and removes from
  deleted-set; `delete` adds to deleted-set and removes from created-set.
- Canvas filtering and pending-marking use the folded sets; the create
  loop adds only ids in the folded created-set (never an effectively
  deleted id).
- Updates unchanged (mark surviving rows pending; a later delete still
  hides the row via the folded deleted-set).

Create→delete and delete→create(same id) both resolve to the last queued
operation, which is the only order-consistent reading of the outbox.

## Non-goals

- No outbox compaction at enqueue time (create+delete could cancel in
  `bff/index.ts`, but the overlay must be correct for any record sequence
  already persisted; compaction is a separate optimization).
- No change for single-operation queues (the common case is byte-identical).
- No ordering changes: input order is the queue order `listOutbox`
  guarantees (`byCreated`).

## Reuse

- Existing `idsFor`/`idOf` helpers and per-entity pending constructors.
- New `pending.test.ts` (none existed) mirroring `outbox.test.ts` record
  fixtures; test-map regenerated via `scripts/docs_index.py --write`.
- Screened rounds 1–68: round 68 touched `bff/outbox.ts` drain only;
  round 37 touched canvas deletion in TS store — distinct sites.
