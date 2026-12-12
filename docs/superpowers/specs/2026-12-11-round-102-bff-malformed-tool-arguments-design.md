# Round 102 — BFF chat executes malformed tool arguments as `{}` (blank-name creates)

## The flaw

The browser BFF orchestrator parses streamed tool-call arguments at
`orchestrator.ts:879-885`:

```ts
for (const call of toolCalls.values()) {
  try {
    call.argumentsObj = JSON.parse(call.arguments || "{}");
  } catch {
    call.argumentsObj = {};
  }
}
```

Malformed JSON (the common streaming-truncation failure) and non-object
JSON (`[1,2]`, `"x"`, `null`) collapse to empty/falsy arguments, and
`executeToolCalls` then dispatches with fabricated defaults. Verified by
reading the switch: `create_job` coerces `name: String(... ?? "")` — a
truncated `{"name": "Foo` call creates a **blank-named job**; `delete_job`
with `{}` deletes `String(undefined)` = `"undefined"` id (notFound error
output, but still an executed call shape the model never made); `add_step`
creates a step with empty name/order 0. The sidecar Python path had the
identical flaw, fixed in Round 101 (`_parse_arguments` raises; dispatch
converts to a per-tool error result without executing). The BFF fallback
path — taken precisely when the sidecar is unreachable — kept the old
tolerance.

## Root cause

Same parse-boundary conflation as Round 101: "arguments absent" and
"arguments malformed" indistinguishable downstream. The TS executor's
defensive `String(... ?? "")` coercions then manufacture plausible-looking
parameters from nothing.

## Decision

Mirror Round 101 in the BFF executor:

- Parse loop records `argumentsError` on the `ToolCall` for malformed JSON
  and for parsed non-objects (arrays, primitives, null); empty input still
  parses to `{}` (legitimate no-argument calls).
- `executeToolCalls` checks `argumentsError` before the running event:
  emits a `tool`/`error` frame with the denial/error text, records the
  tool result output for the model's next round, and `continue`s without
  dispatching — no approval prompt, no canvas mutation, no `canvas_dirty`.
- Error text mirrors the sidecar: `Error calling {name}: malformed tool
  arguments JSON: …` / `tool arguments must be a JSON object`.

## Non-goals

- No change to well-formed argument handling or tool switch coercions
  for present fields (missing-field validation stays downstream).
- Round 73's BFF approval gate (unmerged branch) is orthogonal: malformed
  calls never reach policy checks in either design; merge order between
  the two branches is independent (both touch `executeToolCalls` head —
  dedupe at merge is trivial).
- Deterministic-command path (user-typed imperatives) untouched.

## Reuse

- Round 101's sidecar contract verbatim (error text, no-execute rule) —
  the two chat paths must not disagree on what a malformed call is.
- Existing endpoint SSE mock harness in `orchestrator.test.ts`.
- Screened rounds 1–101 by diff: Round 101 fixed the Python twin;
  Round 73 (unmerged) added the approvals gate in this same executor —
  parse-site handling untouched by both.
