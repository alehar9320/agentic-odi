# Round 81 (probe URL validation) Implementation Plan

**Goal:** `is_endpoint_reachable` returns `False` (never raises, never guesses localhost) for malformed URLs.

**Spec:** `docs/superpowers/specs/2026-12-11-round-081-probe-url-validation-design.md`

## Global Constraints
- Screened rounds 1–80 (doctor auth probes r17 and MCP token scope r74 distinct sites).
- TDD: RED pins first (bad-port ValueError crash today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Replace/extend pins in `apps/studio-api/tests/test_studio_probes.py`: invalid port → False without raising; empty host → False and socket never called; scheme-less → False and socket never called; keep scheme-default-port pin green.
- [ ] Run RED: `uv run pytest apps/studio-api/tests/test_studio_probes.py -q`.
- [ ] GREEN in `probes.py`: require http/https scheme + hostname; catch `(OSError, ValueError)`.
- [ ] Run GREEN (probes + mcp_data suites); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
