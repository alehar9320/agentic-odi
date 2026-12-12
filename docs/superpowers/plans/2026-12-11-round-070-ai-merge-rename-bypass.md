# Round 70 (ai-merge rename bypass) Implementation Plan

**Goal:** Gate 5 blocks protected-file renames, infra-path touches, and `./`-prefixed sensitive paths.

**Spec:** `docs/superpowers/specs/2026-12-11-round-070-ai-merge-rename-bypass-design.md`

## Global Constraints
- Screened rounds 1–69 (round 38 `_pages` flattening is a distinct site).
- TDD: RED pins first (rename/infra/./ cases earn label today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `tests/scripts/test_pr_ai_merge.py`: rename protected away → set(); rename onto protected path → set(); rename workflow (unlisted) away → set() via previous_filename sensitive check; direct `infra/...` touch → set(); `./.github/workflows/ci.yml` → set(); backslash variant → set(); rename `pyproject.toml` away → set(); normal small rename (non-sensitive→non-sensitive) → {LABEL}.
- [ ] Run RED: `uv run pytest tests/scripts/test_pr_ai_merge.py -q`.
- [ ] GREEN in `scripts/pr_ai_merge.py`: `_normalize_path`; `SENSITIVE_PREFIXES = (".github/", ".ci/", "infra/")`; protected gate on removed-or-renamed × {filename, previous_filename} (normalized both sides); sensitive+dependency checks over current+previous paths.
- [ ] Run GREEN (ai_merge + labels suites); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
