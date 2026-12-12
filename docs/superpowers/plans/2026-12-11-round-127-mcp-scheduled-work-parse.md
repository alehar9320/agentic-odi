# Round 127 — MCP scheduled-work parse: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-127-mcp-scheduled-work-parse-design.md`

Reuses: `tool_result_text` from `agentic_odi_core.remote` and the
steps/outcomes warnings pattern in the same function. No new dependency.

## Steps

1. Branch `opencode/2026-12-11-round-127` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `apps/studio-api/tests/test_studio_mcp_data.py` using the
   existing `_FakeClient` result-object shape —
   - Hydration with `list_scheduled_work` payload
     `[{"id": "work-1", "name": "nightly"}]` (plus one job) →
     `scheduled_work` populated, provenance reason `mcp_live`.
   - Malformed scheduled payload (`"not json"`) with a healthy job →
     `scheduled_work == []`, a warning naming scheduled work present,
     provenance reason `partial_hydration`.
   Run the new pins; confirm they fail (empty + silent) first.
3. GREEN in `mcp_data.py`: parse scheduled work via
   `json.loads(tool_result_text(raw_scheduled))`; in its except block follow
   the sibling pattern (`msg` + `log.warning(msg)` + `warnings.append(msg)`).
4. QA: mcp_data suite; `ruff check` + `ruff format --check`; then
   `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
