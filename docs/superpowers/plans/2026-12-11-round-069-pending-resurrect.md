# Round 69 (pending resurrect) Implementation Plan

**Goal:** `applyPendingWrites` folds create/delete in queue order; a deleted-after-create id never reappears.

**Spec:** `docs/superpowers/specs/2026-12-11-round-069-pending-resurrect-design.md`

## Global Constraints
- Screened rounds 1–68 (outbox drain r68 and TS deletion r37 are distinct sites).
- TDD: RED pins first (create+delete job resurrects today).
- Sandbox disk nearly full / stale node_modules: vitest single-file runs; new test file needs test-map regen (`scripts/docs_index.py --write`).

### Task 1: RED→GREEN
- [ ] Create `apps/studio/src/bff/pending.test.ts`: create+delete (job/step/outcome/evidence) → absent; delete-then-create same id → present pending; create-only still added; delete-only still hides; update marks pending.
- [ ] Run RED: `npx vitest run src/bff/pending.test.ts` (workdir apps/studio).
- [ ] GREEN in `pending.ts`: ordered fold of created/deleted sets per entity; create loop gated on folded created-set; regen test-map.
- [ ] Run GREEN (pending + outbox suites); commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; studio typecheck sandbox caveat if it alone fails).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
