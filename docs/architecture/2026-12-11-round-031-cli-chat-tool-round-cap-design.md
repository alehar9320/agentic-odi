# Round 31 — CLI chat tool loop is unbounded: runaway rounds re-execute mutations and grow history until OOM

## The flaw

`ChatSession.ask` (`apps/cli/src/agentic_odi_cli/chat.py:401-436`) loops
`while True`: stream a completion, if it carries tool calls execute every
call immediately (`_call_tool`, whose MCP exceptions are converted into
`"Error calling …"` tool results fed back to the model), append
assistant+tool messages, and repeat. There is **no round counter and no
exit condition** other than the model voluntarily answering without tool
calls.

Consequences, verified with a fake model that always emits one `add_job`
call (bounded repro: the fake itself stopped after 10 rounds; 10 tool
executions had already happened):

- **Runaway cost:** every round is a paid model call plus full-history
  resend; history grows by two messages per round, unbounded — the scout's
  unbounded repro executed >2.7M tool calls in 20s and was OOM-killed.
- **Duplicate mutations:** each round re-executes the mutating tool call
  (add_job/delete_…), so a model stuck repeating a call duplicates writes
  per user message. Even an MCP that always raises cannot stop the loop:
  the exception becomes a tool result the model retries from.
- **No honest exit:** the user gets neither an answer nor an explanation;
  the turn only ends if the model happens to stop calling tools.

The Studio chat loop already carries the intended invariant:
`MAX_TOOL_ROUNDS = 3` with a "reached the limit … ask me to continue"
exhausted-note exit (`apps/studio-api/.../studio/chat.py`). The CLI loop is
the parity gap — same product, same model behavior, one surface unbounded.

## Root cause

The CLI session was written as a straightforward stream-execute-repeat loop
without the turn budget the Studio loop was later given. `_call_tool`'s
deliberate error-to-tool-result conversion (so the model can recover from a
bad call) removes the last natural stopping signal, and `ask`'s
checkpoint/rollback only triggers on raised exceptions — a loop that never
raises never reaches it. Nothing in the loop counts rounds.

## Decision

Mirror the Studio invariant in the CLI loop:

1. Add module-level `MAX_TOOL_ROUNDS = 3` in `chat.py` (same value and
   semantics as Studio's), documented as the per-turn tool-round budget.
2. `ask()` runs at most `MAX_TOOL_ROUNDS` stream-execute rounds. A round
   with no tool calls still returns its content exactly as today (existing
   happy-path behavior unchanged).
3. On exhaustion — the last budgeted round still produced tool calls (which
   are executed, keeping assistant/tool history well-formed) — append a
   final assistant message with the limit note ("I reached the limit of
   {MAX_TOOL_ROUNDS} tool rounds for this turn. Ask me to continue…") and
   return it (prefixed by any content already streamed this turn),
   **without** another model call. The next user turn resumes cleanly from
   valid history.
4. Exception/checkpoint rollback behavior is unchanged (a raised turn
   still truncates to the checkpoint); the cap only adds the voluntary
   exit the loop lacked.

Tool-call *count within* a round is not separately capped (Studio parity):
the budget is rounds, matching the surface users already know.

## Non-goals

- No change to `_call_tool`'s error-to-result conversion, streaming,
  reasoning display, or tool normalization.
- No configurability of the cap (env/config) — Studio's is a constant;
  parity means same constant, same semantics.
- No change to Studio's loop; this round brings CLI to its existing standard.

## Reuse

- Studio's `MAX_TOOL_ROUNDS = 3` constant, exhausted-note wording pattern,
  and turn-budget semantics (`apps/studio-api/.../studio/chat.py:67,998,1231-1238`).
- `ask()`'s existing checkpoint/rollback and message-append structure —
  the cap is a bounded `for` over the same body, not a new loop.
- Existing CLI chat test fakes (`_FakeStream`/`_FakeCompletions`/`_FakeMCP`
  in `test_chat_cli.py`) extended with an always-tool-call completion.
- No new dependency; provenance n/a (parity with sibling surface).
