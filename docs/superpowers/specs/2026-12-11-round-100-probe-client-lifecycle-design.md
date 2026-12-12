# Round 100 — LLM probes never close their `AsyncOpenAI` clients

## The flaw

Both probe entry points construct an SDK client and abandon it:

```python
client = AsyncOpenAI(base_url=base_url, api_key=api_key, timeout=2.0)
page = await asyncio.wait_for(client.models.list(), timeout=2.0)
```

(`probes.py:238` `list_models`, `:260` `_probe_llm_health`.) An
`AsyncOpenAI` instance owns an `httpx.AsyncClient` with a connection
pool; the SDK's contract is to close it (`aclose()` / async context
manager). Verified first-hand on `origin/main` with a recording fake:
after `list_models` and `_probe_llm_health`, close calls = `[]` — no
`aclose`, no context-manager exit, nothing.

In the long-running sidecar these probes run on health checks and every
model-picker listing. Each call leaks a client (transport, pool, SSL
context where applicable) to garbage-collection resurrection warnings
and file-descriptor churn under repetition — `probe_llm_health`'s TTL
cache bounds the cached route, but `check_llm_health` (uncached, "every
call re-checks") and `list_models` construct per call.

## Root cause

Clients were treated as configuration objects rather than owned
resources. The SDK offers an async context manager precisely for this
one-shot pattern; the probe code — written for one-line convenience —
never adopted it, and no test double recorded lifecycle, so the leak
was invisible in CI.

## Decision

Own the clients with `async with` at both construction sites:

```python
async with AsyncOpenAI(base_url=base_url, api_key=api_key, timeout=2.0) as client:
    page = await asyncio.wait_for(client.models.list(), timeout=2.0)
```

Exit (success, classified failure, or cancellation via the surrounding
`wait_for`) closes the underlying transport deterministically. Timeout,
error classification, and return contracts unchanged.

Test fakes gain `__aenter__`/`__aexit__` (the real SDK client's
protocol), and a new pin records that both probes close their client.

## Non-goals

- No shared/long-lived client pooling (per-probe clients with
  deterministic close match the existing no-cache probe design).
- No change to probe TTL caching in `probe_llm_health`.
- Round 81's URL validation in the same file is untouched.

## Reuse

- The SDK's own async context-manager protocol (no new dependency).
- Existing `_FakeOpenAI` test doubles, extended with the protocol they
  must now satisfy.
- Screened rounds 1–99 by diff: Round 81 touched `is_endpoint_reachable`
  in this file; client lifecycle untouched.
