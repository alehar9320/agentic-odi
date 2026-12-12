# Round 73 — Browser BFF chat executes destructive tools with no approval, despite `approvals: true`

## The flaw

The Studio UI always sends `approvals: true` (`StudioContext.tsx:2645`).
The sidecar honors it: mutating tool calls pause behind an
`ApprovalRegistry` gate (`studio/chat.py:1096-1113`, SSE `approval` frame,
`POST /api/approvals/{id}` resolves).

The browser BFF fallback path — taken on transport failure
(`studioApi.ts:942-943`: `bff.chat.stream(request, …)`) — never reads
`request.approvals`. `ChatOrchestrator.executeToolCalls`
(`bff/chat/orchestrator.ts:893`) runs `create_job`/`update_job`/
`delete_job`/`add_step`/`update_step`/`delete_step`/`add_outcome`/
`update_outcome`/`delete_outcome` unconditionally. A prompt-injected or
compromised model endpoint deletes canvas data in a turn the user
explicitly opted into approvals. (Scout-verified with a temporary vitest:
endpoint returns `delete_job`, `approvals: true` → no approval event,
job gone.)

## Root cause

The fallback path was built as a capability fallback (answer locally when
the sidecar is unreachable) without carrying the sidecar's safety
contract. The approval gate lives server-side; the in-browser executor
reimplements tool execution but not the gate, and the request flag that
opted into gating is silently dropped at the boundary.

## Decision

Fail closed locally, mirroring the sidecar's semantics:

- `executeToolCalls` gains the request's `approvals` flag. When true,
  mutating tools are **not executed**: the call's output is a denial
  (model-visible, like the sidecar's `_denial_result`), a
  `tool`/`declined` event is emitted, no `canvas_dirty` fires, and the
  turn continues.
- Mutating set mirrors the sidecar (`chat.py:106-111`): every canvas-
  writing tool, excluding the deliberately ungated `remember` and
  `render_ui`, and excluding reads (`get_canvas`,
  `compute_opportunity`, `evaluate_outcome`).
- No interactive local approval prompt is invented: a browser-side
  approval event would render a prompt whose answer POSTs to a sidecar
  registry that has no such gate (the transport failure that caused the
  fallback). Collecting approvals in-page is a follow-up requiring an
  in-process resolver wired through `StudioContext`; until then,
  refusals name that limitation honestly.

When `approvals` is absent/false, behavior is unchanged (the sidecar's
own default is also ungated execution).

## Non-goals

- Deterministic responder commands (user-typed imperatives like
  "add job …") — the typed command is the consent; deletes aren't in
  that grammar. Untouched.
- Browser-model (Built-in AI) tool paths beyond `executeToolCalls` —
  single caller today (endpoint path); gate lives in the shared executor.
- No change to sidecar approval registry/protocol.

## Reuse

- Sidecar `_LOCAL_UNGATED_TOOLS` precedent (`remember`, `render_ui`) and
  `_denial_result` philosophy (declined ≠ error; turn continues, model
  informed) — `chat.py:629-647`.
- Existing `toolEvent`/`toolResultEvent` emitters and `orchestrator.test.ts`
  endpoint-mock harness (extended with SSE tool-call fixtures).
- Screened rounds 1–72: round 31 bounded CLI chat rounds and round 58
  capped Studio chat inputs — the BFF executor's approval surface untouched.
