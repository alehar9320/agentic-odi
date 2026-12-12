# Round 74 (MCP token origin) Implementation Plan

**Goal:** Sidecar bearer token is attached only to loopback MCP URLs.

**Spec:** `docs/superpowers/specs/2026-12-11-round-074-mcp-token-origin-design.md`

## Global Constraints
- Screened rounds 1–73 (server-side bearer gating r4, issuance r9/r11/r43 distinct; connectors origin r59 distinct site).
- TDD: RED pins first (evil.example transport carries Bearer today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Pins in `apps/studio-api/tests/test_studio_mcp_data.py`: move the two existing token-presented tests to `http://127.0.0.1:8000/mcp`; add foreign (`https://evil.example/mcp`) and LAN (`http://192.168.1.5:8000/mcp`) → no Authorization header; loopback variants (`localhost`, `[::1]`) → header present.
- [ ] Run RED: `uv run pytest apps/studio-api/tests/test_studio_mcp_data.py -q`.
- [ ] GREEN in `mcp_data.py`: import `is_loopback_base` from `sharing`; `_client` attaches token only when loopback.
- [ ] Run GREEN (mcp_data + studio-api suites); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
