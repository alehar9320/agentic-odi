# Round 127 — Studio MCP canvas silently drops all scheduled work (`str(CallToolResult)` parsed as JSON)

## The flaw

In `fetch_canvas` (`apps/studio-api/.../studio/mcp_data.py:112-121`), the
scheduled-work fetch parses its result with `json.loads(str(raw_scheduled))`.
Every sibling fetch in the same function (`get_jobs` line 105, steps 133,
outcomes 146, evidence 158) goes through `tool_result_text(...)`, which
extracts the text payload from a FastMCP `CallToolResult`. `str()` of a real
`CallToolResult` is its repr (`content=[TextContent(...)]`), never JSON — so
parsing always fails. Verified first-hand on `origin/main` with a fake client
returning the real result shape (`SimpleNamespace(content=[SimpleNamespace(text=...)])`,
the same shape the existing test fake already uses):

```
fetch_canvas('http://mcp') with list_scheduled_work returning
  [{"id": "work-1", "name": "nightly"}]
  -> scheduled_work: [] | warnings: [] | provenance reason: mcp_live
     (plus a log-only "Failed to fetch scheduled work … Expecting value")
```

Under the MCP backend, scheduled agent work is invisible in the Studio
canvas while provenance claims a clean `mcp_live` hydration with no
warnings — the user concludes nothing is scheduled. The local backend
(`fetch_local_canvas`, line 218) includes scheduled work, so the two
backends disagree. Worse, the failure is log-only: unlike steps/outcomes/
evidence (lines 137-139, 150-152, 162-164), the scheduled except block never
appends to `warnings`, so `partial_hydration` provenance never fires either.
Existing tests miss it because no hydration test sets a
`list_scheduled_work` payload or asserts `scheduled_work`.

Screening: `mcp_data.py` is touched by exactly one prior round — R074
(loopback token scoping in `_client`; diff read, scheduled parsing
untouched). No prior round changed this fetch.

## Root cause

One call site bypasses the result-unwrapping helper every sibling uses,
falling back to `str()` on a structured result object. The parse failure is
then swallowed by a log-only `except` that — unlike its neighbors — does not
record a warning, so both the data loss and its invisibility are silent.

## Decision

Bring the scheduled fetch in line with its siblings, exactly:

- Parse with `json.loads(tool_result_text(raw_scheduled))`.
- On failure, follow the steps/outcomes/evidence pattern: build
  `msg = f"Failed to fetch scheduled work from MCP: {exc}"`, `log.warning(msg)`,
  and `warnings.append(msg)` — so provenance reports `partial_hydration`
  instead of a clean `mcp_live` when scheduled work could not be read.

No signature or payload-shape change; a healthy backend returns its
scheduled work on the canvas for the first time under MCP.

Scope note: the jobs parse `except` (lines 108-110) is likewise log-only;
it already uses `tool_result_text` correctly and its failure surfaces as an
empty canvas, so it is left for a separate round to keep this diff atomic.

## Atomic steps

1. RED pins in `apps/studio-api/tests/test_studio_mcp_data.py` using the
   existing `_FakeClient` result-object shape: hydration with a
   `list_scheduled_work` payload → `scheduled_work` populated, reason
   `mcp_live`; malformed scheduled payload → `scheduled_work == []`, a
   warning naming scheduled work, reason `partial_hydration`. Confirm both
   fail first (empty + silent).
2. GREEN in `mcp_data.py`: `tool_result_text` parse + `warnings.append` in
   the scheduled except block.
3. Run mcp_data suite + `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

`tool_result_text` from `agentic_odi_core.remote` — the exact helper every
sibling fetch already uses — and the steps/outcomes warnings pattern in the
same function. No new dependency.
