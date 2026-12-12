# Round 101 (malformed tool arguments) Implementation Plan

**Goal:** Malformed/non-object tool-call JSON surfaces as a per-tool error result; nothing executes with `{}`.

**Spec:** `docs/superpowers/specs/2026-12-11-round-101-malformed-tool-arguments-design.md`

## Global Constraints
- Screened rounds 1–100 by diff (R31/R58 chat bounds distinct sites; TS BFF sibling explicitly out of scope).
- TDD: RED pins first (malformed JSON executes with {} today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `apps/studio-api/tests/test_studio_chat_stream.py`: `_parse_arguments` unit pins (malformed/non-dict raise; empty → {}); stream pin (truncated add_job arguments → error frame, `_Mcp.calls == []`, no approval gate).
- [ ] Run RED: `uv run pytest apps/studio-api/tests/test_studio_chat_stream.py -q -k arguments or malformed`.
- [ ] GREEN in `chat.py`: `_parse_arguments` raises `ValueError`; dispatch loop catches per-call, emits error frame/result, records part, continues.
- [ ] Run GREEN (chat stream suites); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
