# Round 68 — One permanently-failing outbox record blocks every later write forever

## The flaw

`drainPending` (`apps/studio/src/bff/outbox.ts:106-123`) sends records in
`listOutbox` order and lets the first `send` rejection escape:

```ts
for (const record of records) {
  if (record.state !== "pending") continue;
  await options.send(record);              // throws -> drain aborts
  await options.store.putOutbox({ ...record, state: "acknowledged", attempts: record.attempts + 1, ... });
}
```

One poison record (server 400, entity deleted server-side, malformed
payload) throws on every drain at the head of the queue; every record
behind it is never attempted. Offline-created jobs/steps/outcomes/evidence
stay stuck in the browser indefinitely.

Worse, the failure is invisible: `attempts` is incremented only on the
acknowledged path, and `last_error`/`state: "failed"` exist in
`OutboxRecord` (`store/types.ts:103,121`) but the drain never writes them.
No attempt accounting, no dead-lettering, no signal the queue is wedged.
(Scout reproducer, independently confirmed by reading: send-always-throws
`r1` + healthy `r2` over 3 drains → attempts sent `r1,r1,r1`; both records
remain `pending/attempts=0/err=null`.)

## Root cause

The drain loop models sending as all-or-nothing: success is recorded
per-record, failure is terminal for the whole run and recorded nowhere.
There is no per-record failure state machine (pending → retry → failed),
although the type already anticipates one.

## Decision

Per-record failure accounting with dead-lettering, inside `drainPending`:

- `send` rejection is caught per record: persist `attempts + 1` and a
  bounded `last_error` (error message, sliced), keep `state: "pending"`,
  and **continue** with the next record.
- When attempts reach `maxAttempts` (new `DrainOptions.maxAttempts`,
  default `DEFAULT_MAX_ATTEMPTS = 5`), the record transitions to
  `state: "failed"` (dead-letter): retained in the outbox, never retried,
  visible to `listOutbox` consumers instead of silently wedging the queue.
- Dependents are protected: a record whose `depends_on` ids are present in
  the drained set but not acknowledged this run is skipped (stays pending,
  no attempt burned). Today all enqueue sites pass `depends_on: []`, so
  this is future-proofing with pinned tests, not a behavior change.
- Success clears `last_error` and acknowledges as today.
- `DrainOutcome` gains `failed: number` (records dead-lettered this run);
  `drainPending` returns `{ sent, failed }` internally. Additive only.

Transient failures still retry on later drains (triggers already re-drain);
only the attempt ceiling dead-letters. No error-classification by HTTP
status: the drain has no status contract from `send`, and attempt-count
bounding is the transport-agnostic best practice here.

## Non-goals

- No retry/backoff scheduling (callers own drain triggers; attempts are
  counted, timing is not modelled).
- No UI surfacing of `failed` records (out of scope; state is now durable
  and queryable via `listOutbox`, which is the precondition).
- No change to lock/lease guard mechanics.

## Reuse

- Existing `OutboxRecord.attempts`/`last_error`/`"failed"` state — the type
  already defined this state machine; the drain now drives it.
- Existing `MemoryLocalStore` + `outbox.test.ts` harness extended with
  failure-path pins.
- Screened rounds 1–67: no round touched `bff/outbox.ts` (round 34 touched
  workspace import in `store/types.ts`, round 37 canvas deletion — distinct
  sites).
