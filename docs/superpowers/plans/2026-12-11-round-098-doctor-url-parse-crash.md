# Round 98 (doctor URL parse crash) Implementation Plan

**Goal:** Doctor URL helpers return `None` on malformed URLs instead of crashing the report.

**Spec:** `docs/superpowers/specs/2026-12-11-round-098-doctor-url-parse-crash-design.md`

## Global Constraints
- Screened rounds 1–97 by diff (R79 _redact and R81 probes.py distinct sites).
- TDD: RED pins first (ValueError Invalid IPv6 URL today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `apps/cli/tests/test_doctor.py`: `_url_port`/`_url_host` on `http://[::1/mcp` → None without raising; valid URLs unchanged; out-of-range port → None (guard).
- [ ] Run RED: `uv run pytest apps/cli/tests/test_doctor.py -q -k url`.
- [ ] GREEN in `doctor.py`: wrap `urlsplit` in `_url_port` try block; guard `_url_host` identically.
- [ ] Run GREEN (doctor suite); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
