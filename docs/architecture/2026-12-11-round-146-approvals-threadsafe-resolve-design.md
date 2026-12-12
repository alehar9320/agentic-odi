# Round 146 — `ApprovalRegistry.resolve` from a non-loop thread hangs the turn until the full timeout

## The flaw

`ApprovalRegistry.open` (`apps/studio-api/.../studio/approvals.py:79`)
captures the running loop only to create the future, then discards it;
`resolve()` (lines 93-99) calls `future.set_result(decision)` directly on
whatever thread invokes it. `asyncio.Future.set_result` schedules waiter
callbacks via `loop.call_soon`, which is **not thread-safe** and does not
wake a loop it didn't run on — so when `resolve()` is called off the loop
thread, the awaiting turn sleeps on until its `wait_for` timer fires.
Verified first-hand on `origin/main`:

```
thread resolves at 0.21s
decision ApprovalDecision(approved=True) elapsed 6.0   (timeout=6, default is 300s)
```

The registry is `threading.Lock`-guarded — thread-safe by design intent —
yet the one cross-thread delivery it performs bypasses the loop's
thread-safe entry point. With the production default timeout of 300s, any
off-loop resolver (sync embeddings, tests, shutdown paths, a future
worker-thread approver) turns an instant user click into a five-minute hang
or a lost approval. The in-loop route (`POST /api/approvals/{id}`) works
today, which is exactly why the bug survives: every existing test resolves
from the loop thread.

Screening: `approvals.py` is touched by zero of 145 prior round branches
(diff-screened). No prior round changed `resolve` delivery.

## Root cause

The loop captured at `open()` is thrown away, so `resolve()` has no
thread-safe way to reach the waiter. `Future.set_result` assumes it is
called from the future's own loop thread; from any other thread it neither
wakes the loop nor schedules visibly — callbacks sit queued until the loop
next wakes for an unrelated reason (here: the waiter's own timeout timer,
which is what makes the full timeout elapse before delivery).

## Decision

Deliver through the loop that owns the future, thread-safely:

- Store the captured loop beside each pending future
  (`_pending[id] = (future, loop)`).
- `resolve()` pops the entry under the existing lock (exactly-once
  semantics unchanged: unknown/already-resolved still raises
  `ApprovalNotFoundError`), then schedules delivery with
  `loop.call_soon_threadsafe(_deliver)`, where `_deliver` re-checks
  `future.done()` on the loop thread before `set_result` — so a timeout
  cancellation racing the delivery can never raise `InvalidStateError`.
- `discard()`/`cancel_all()` keep their semantics (mechanical unpack of
  the stored tuple); same-loop resolution is behavior-identical, just
  delivered one loop tick later via the threadsafe queue.

## Atomic steps

1. RED pins in `apps/studio-api/tests/test_studio_approvals.py`: a resolver
   thread answering after ~0.2s wakes `wait_for_decision` promptly
   (decision approved, elapsed well under a 6s timeout — pre-fix it sleeps
   to the timeout and returns `None`/late); double-resolve from threads
   still raises `ApprovalNotFoundError` exactly once. Confirm the hang
   first.
2. GREEN in `approvals.py`: store `(future, loop)` per pending id;
   deliver via `loop.call_soon_threadsafe` with an on-loop `done()` guard.
3. Run approvals suite + `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

`asyncio`'s documented thread-safe scheduling entry point
(`call_soon_threadsafe`) and the registry's existing lock/pop exactly-once
discipline. No new dependency.
