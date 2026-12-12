# Round 100 (probe client lifecycle) Implementation Plan

**Goal:** Both LLM probes close their `AsyncOpenAI` client via `async with`.

**Spec:** `docs/superpowers/specs/2026-12-11-round-100-probe-client-lifecycle-design.md`

## Global Constraints
- Screened rounds 1–99 by diff (R81 probes URL validation distinct site).
- TDD: RED pin first (close calls [] today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pin to `apps/studio-api/tests/test_studio_probes.py`: recording fake client asserts `__aexit__` ran for both `list_models` and `check_llm_health`.
- [ ] Run RED: `uv run pytest apps/studio-api/tests/test_studio_probes.py -q`.
- [ ] GREEN in `probes.py`: `async with AsyncOpenAI(...) as client:` in `list_models` and `_probe_llm_health`; extend existing `_FakeOpenAI` doubles with `__aenter__`/`__aexit__`.
- [ ] Run GREEN (probes suite); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
