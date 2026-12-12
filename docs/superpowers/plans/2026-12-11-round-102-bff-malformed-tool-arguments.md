# Round 102 (BFF malformed tool arguments) Implementation Plan

**Goal:** BFF chat surfaces malformed/non-object tool arguments as per-tool errors; nothing executes with `{}`.

**Spec:** `docs/superpowers/specs/2026-12-11-round-102-bff-malformed-tool-arguments-design.md`

## Global Constraints
- Screened rounds 1–101 by diff (R101 Python twin distinct runtime; R73 approvals gate orthogonal).
- TDD: RED pins first (truncated create_job JSON creates blank job today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `apps/studio/src/bff/chat/orchestrator.test.ts` endpoint-mock harness: truncated `create_job` JSON → error tool event, no job created, no canvas_dirty; non-object JSON arguments → same; well-formed calls still execute.
- [ ] Run RED: `npx vitest run src/bff/chat/orchestrator.test.ts` (workdir apps/studio).
- [ ] GREEN in `orchestrator.ts`: `ToolCall.argumentsError` set at parse (malformed/non-object), checked at `executeToolCalls` head → error frame + tool result + continue.
- [ ] Run GREEN (orchestrator suite); typecheck if harness allows.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; studio typecheck sandbox caveat if it alone fails).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
