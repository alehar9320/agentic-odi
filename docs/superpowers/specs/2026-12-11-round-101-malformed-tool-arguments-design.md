# Round 101 — Malformed tool-call JSON silently becomes `{}` and executes

## The flaw

`_parse_arguments` (`apps/studio-api/.../studio/chat.py:431-436`) collapses
every failure to an empty dict:

```python
def _parse_arguments(raw: str) -> dict[str, Any]:
    try:
        parsed = json.loads(raw or "{}")
    except json.JSONDecodeError:
        return {}
    return parsed if isinstance(parsed, dict) else {}
```

Verified by reading the dispatch loop (lines 1091-1207): truncated model
JSON (`{"name": `), non-object JSON (`[1,2]`, `"x"`), and empty arguments
are indistinguishable downstream. The tool then **executes with `{}`** —
the approval gate (when on) asks the person to approve a blank call, and
the backend receives fabricated empty parameters whose validation errors
or defaults bear no relation to what the model emitted. A streaming
truncation (the common cause: tool-call arguments split across chunks and
cut short) becomes a phantom tool call instead of a named failure the
model can repair — the loop already has an error-result path for exactly
this recovery pattern (`Error calling {name}: …` feeds back as a tool
result, lines 1176-1181).

## Root cause

Parse failure was treated as absence of arguments. The two cases have
opposite meanings: empty `arguments` from the model is a legitimate
no-parameter call; malformed JSON is a broken call that must not execute.
Collapsing them at the parse boundary makes every downstream consumer
(gate prompt, backend validation, model retry) reason about a call that
was never made.

## Decision

Fail the call, feed the model the error, execute nothing:

- `_parse_arguments` raises `ValueError` for malformed JSON
  ("malformed tool arguments JSON: …") and for non-object JSON
  ("tool arguments must be a JSON object"). Empty/whitespace input still
  parses to `{}` (legitimate no-argument calls).
- The dispatch loop catches the parse error per tool call: increments
  counters, emits a `tool`/`error` frame, records the tool part as
  `error`, appends the error as the tool result message (so the model
  can retry with well-formed JSON next round), and continues — no
  approval gate, no backend dispatch for that call.

## Non-goals

- No change to the BFF TypeScript orchestrator's identical tolerance
  (separate round candidate; keeping this round to the sidecar contract).
- No change to tool-call streaming accumulation (`_collect_tool_calls`).
- Well-formed non-dict JSON is malformed for this API by definition
  (tool arguments are objects) — named error, not coercion.

## Reuse

- Existing per-tool error-result path (`Error calling {name}: …`,
  counters, `_record_tool_part`, messages append) — the parse failure
  joins it instead of inventing a parallel channel.
- Existing `_FakeStream`/`_Mcp` chat-stream test harness.
- Screened rounds 1–100 by diff: Round 31 bounded CLI chat rounds and
  Round 58 capped Studio chat inputs — argument parsing untouched.
