# Round 68 (outbox poison) Implementation Plan

**Goal:** `drainPending` records per-record failures, dead-letters after max attempts, and never wedges behind one poison record.

**Spec:** `docs/superpowers/specs/2026-12-11-round-068-outbox-poison-design.md`

## Global Constraints
- Screened rounds 1–67 (outbox drain untouched; `depends_on` always [] at enqueue sites today).
- TDD: RED pins first (r2 never sent when r1 throws; attempts stay 0).
- Sandbox disk nearly full / stale node_modules: run vitest single-file; report actual outcome.

### Task 1: RED→GREEN
- [ ] Add pins to `apps/studio/src/bff/outbox.test.ts`: failing head record does not block later record in same drain (attempts+last_error persisted, state pending); record dead-letters to "failed" at maxAttempts and is not retried later; dependent skipped while dependency unacknowledged; success clears last_error; outcome.failed counts dead-lettered.
- [ ] Run RED: `npx vitest run src/bff/outbox.test.ts` (workdir apps/studio).
- [ ] GREEN in `outbox.ts`: per-record try/catch, attempts/last_error persistence, `DEFAULT_MAX_ATTEMPTS` + `DrainOptions.maxAttempts`, depends_on skip via in-run state map, `{sent, failed}` return, `DrainOutcome.failed`.
- [ ] Run GREEN (outbox suite); typecheck if harness allows.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; studio typecheck sandbox caveat if it alone fails).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
