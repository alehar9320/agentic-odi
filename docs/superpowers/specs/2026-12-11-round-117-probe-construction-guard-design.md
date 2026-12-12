# Round 117 — LLM probes crash on an empty API key: client construction sits outside the "never raises" guard

## The flaw

Both probes document and implement a "never raises" contract
(`probes.py:232-233`: "a failed probe is a message the picker can show, not a
500"; inline `# a probe reports a failure, it never raises`) — but each
constructs `AsyncOpenAI` **before** its `try:` block:

- `list_models`: `probes.py:238` construction, `try:` at line 239.
- `_probe_llm_health`: `probes.py:260` construction, `try:` at line 261.

The OpenAI SDK refuses an empty/missing key at construction time. Verified
first-hand on `origin/main` (`OPENAI_API_KEY` unset, reachable endpoint):

```
list_models('http://127.0.0.1:<port>/v1', '')           -> RAISED OpenAIError: Missing credentials...
_probe_llm_health('http://127.0.0.1:<port>/v1', '', 'm') -> RAISED OpenAIError: Missing credentials...
```

An empty resolved key is the routine foreign/custom-origin case: the stored
-key lookup returns `""` for a non-configured origin and `ChatRequest.api_key`
defaults to `""`. So `POST /api/models` / the health route return a bare 500,
and in chat the exception escapes the health gate instead of demoting to the
deterministic offline reply. The guard that exists (around the request await)
never sees the failure because it happens one line earlier.

Screening: prior `probes.py` rounds 081 (URL validation in
`is_endpoint_reachable`), 100 (client lifecycle — `async with`, construction
still outside the inner try on that branch), 110 (`checked_at` wall clock).
None wraps construction. Round 100's `async with AsyncOpenAI(...)` form is an
unmerged sibling: at merge, construction stays inside the `try` as
`async with` within it, and both test-fake sets union.

## Root cause

Constructor placement, not error handling. The `try/except` was written
around the awaited request, implicitly assuming SDK construction is inert.
It is not: credential resolution happens at construction and raises
`OpenAIError` before any request exists.

## Decision

Make the never-raises contract cover construction, in both probes:

1. Move `AsyncOpenAI(...)` construction inside the existing `try:` whose
   `except Exception` already classifies and reports. Any constructor failure
   (missing credentials, malformed config) becomes the same
   `(status, detail)` report as a request failure.
2. Classify the SDK's missing-credentials error as `auth` in
   `classify_llm_error` (text check on the message, alongside the existing
   `AuthenticationError` rung), so an empty key reads as "add a key in
   Settings" rather than leaking raw SDK wording ("Missing credentials.
   Please pass an `api_key`, `workload_identity`, ...") into the picker.

No signature change; reachable-endpoint pre-checks and all in-request error
classification are unchanged.

## Atomic steps

1. RED pins in `apps/studio-api/tests/test_studio_probes.py`:
   - Real `AsyncOpenAI` with `api_key=""` and `OPENAI_API_KEY` unset
     (reachable stubbed `True`): `list_models` returns `([], "auth: ...")`,
     `check_llm_health` returns `(False, "auth: ...")` — no raise.
   - A fake `AsyncOpenAI` whose constructor raises `RuntimeError("boom")`:
     both probes report instead of raising (generic construction guard).
   - Direct `classify_llm_error(OpenAIError("Missing credentials..."))` → `auth`.
   - Regressions: existing success/offline/connection-error pins stay green.
2. Move construction inside the `try` in both functions; add the
   missing-credentials rung to `classify_llm_error`.
3. Run probes suites + `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.
   Note the Round 100 merge union (`async with` construction inside the try).

## Reuses

The probes' own existing classify-and-report machinery. No new dependency.
