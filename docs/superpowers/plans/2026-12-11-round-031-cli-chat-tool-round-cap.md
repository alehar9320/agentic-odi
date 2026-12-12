# Round 31 (CLI chat tool-round cap) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** `ChatSession.ask` executes at most `MAX_TOOL_ROUNDS` (3, Studio parity) tool rounds per turn, then returns a limit note with valid history and no further model call; normal turns are unchanged.

**Architecture:** Add `MAX_TOOL_ROUNDS = 3` to `chat.py`; convert `ask`'s `while True` to a bounded `for` accumulating streamed content; on exhaustion append+return the limit note (with prior streamed content prefixed) instead of streaming again. `_call_tool`, checkpoint rollback, and message shapes unchanged.

**Tech Stack:** Python 3.10+, pytest (`apps/cli/tests/test_chat_cli.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-031-cli-chat-tool-round-cap-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–30 hunks (rounds 4/11 touched this file's token transport only; round 17 doctor probes are a different CLI surface; Studio's cap is the pattern source, not a prior fix).
- Reuse ladder: Studio `MAX_TOOL_ROUNDS` semantics + note wording; existing CLI fakes. No new dependency. Provenance: n/a (sibling-surface parity).
- TDD: RED tests watched failing first (always-tool fake never terminates on its own — bounded in test by a fake that raises after N rounds so the suite cannot hang).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs. Never run an unbounded fake without a self-stop.

## Review Focus

- Always-tool-call fake: `ask` returns on its own; exactly `MAX_TOOL_ROUNDS` tool executions and model calls; reply carries the limit note; last message is the assistant note; tool messages pair with preceding assistant tool_calls.
- Always-error MCP fake (_call_tool errors fed back) also terminates at the cap.
- Happy path unchanged: one tool round then text returns the text (existing pin green); failed-turn rollback unchanged.

---

### Task 1: RED tests in `test_chat_cli.py`

**Files:**
- Modify: `apps/cli/tests/test_chat_cli.py` (add an always-tool-call completions fake that self-stops after 10 rounds so RED cannot hang; import `MAX_TOOL_ROUNDS` if exposed post-fix — reference the literal via the module attribute to fail cleanly pre-fix)

**Interfaces:**
- Consumes: `ChatSession.ask`, existing `_FakeMCP`/stream helpers.
- Produces: failing pins for termination-at-cap (success and error fakes).

- [ ] **Step 1: Write the failing tests**

An `_AlwaysToolCompletions` fake: each `create` returns a one-chunk stream
carrying one `add_job` tool call (fresh call id per round), raising
`RuntimeError` after 10 creates. Assert `ask` returns text containing
"tool rounds" limit wording, `len(mcp.calls) == MAX_TOOL_ROUNDS`,
`completions.calls == MAX_TOOL_ROUNDS`, and
`session.messages[-1]["role"] == "assistant"`. Error variant: MCP
`call_tool` raises; same termination assertions.

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest apps/cli/tests/test_chat_cli.py -q`
Expected: FAIL — fake's self-stop `RuntimeError` escapes after 10 executions (loop unbounded).

- [ ] **Step 3: Implement the cap**

`chat.py`: add `MAX_TOOL_ROUNDS = 3` near the top constants; bound `ask`'s
loop, accumulate streamed content, and on exhaustion append+return the
Studio-worded limit note without another model call.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest apps/cli/tests/test_chat_cli.py apps/cli/tests/test_chat_runtime.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/cli/src/agentic_odi_cli/chat.py apps/cli/tests/test_chat_cli.py
git commit -m "fix(cli): cap chat tool rounds like Studio instead of looping unbounded"
```

### Task 2: Verify and PR

**Files:**
- Modify: none planned.

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`, then `--default`
(clear `.mypy_cache` first if spurious errors appear) and report actual
outcomes.

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main
--head-ref origin/opencode/2026-12-11-round-031`; check `body-truth`;
update the draft PR from the plan commit.
