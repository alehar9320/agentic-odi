# Round 73 (BFF approval gate) Implementation Plan

**Goal:** Local BFF chat declines mutating tool calls when `approvals: true` instead of executing them ungated.

**Spec:** `docs/superpowers/specs/2026-12-11-round-073-bff-chat-approval-bypass-design.md`

## Global Constraints
- Screened rounds 1–72 (rounds 31/58 chat bounds are distinct sites; sidecar gate is the precedent, not a repeat).
- TDD: RED pins first (delete_job executes today under approvals:true).
- Sandbox disk nearly full / stale node_modules: vitest single-file runs in apps/studio.

### Task 1: RED→GREEN
- [ ] Add pins to `apps/studio/src/bff/chat/orchestrator.test.ts` (endpoint SSE mock): approvals:true + delete_job → job intact, declined tool event, no canvas_dirty; approvals:true + get_canvas → executes; approvals absent + delete_job → executes (guard).
- [ ] Run RED: `npx vitest run src/bff/chat/orchestrator.test.ts` (workdir apps/studio).
- [ ] GREEN in `orchestrator.ts`: `MUTATING_TOOLS` set (9 canvas writers, excl. remember/render_ui/reads); `executeToolCalls(calls, onEvent, approvals)` declines mutating calls with denial output + declined event; pass `request.approvals === true` from `streamEndpoint`.
- [ ] Run GREEN (orchestrator suite); commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; studio typecheck sandbox caveat if it alone fails).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
