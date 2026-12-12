# Round 91 (preset validation types) Implementation Plan

**Goal:** `validate_connector_config` raises `ConfigurationError` (never raw type errors) for wrong-typed inputs.

**Spec:** `docs/superpowers/specs/2026-12-11-round-091-preset-validation-types-design.md`

## Global Constraints
- Screened rounds 1–90 by diff (round 41 env expansion distinct site).
- TDD: RED pins first (list kind → TypeError today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to connector preset tests: non-dict configs, list kind, int health_url → ConfigurationError; uppercase HTTP scheme accepted; valid preset passes.
- [ ] Run RED: `uv run pytest packages/connectors/tests -q -k preset or validate`.
- [ ] GREEN in `__init__.py`: isinstance guards in `validate_connector_config` (dict check, str kind, str+case-insensitive scheme) and dict-guard in loader reporting.
- [ ] Run GREEN (connectors suites); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
