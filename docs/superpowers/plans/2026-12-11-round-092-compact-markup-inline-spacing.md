# Round 92 (compact markup inline spacing) Implementation Plan

**Goal:** `_compact_markup` preserves rendered inline spaces while still dropping inter-block whitespace.

**Spec:** `docs/superpowers/specs/2026-12-11-round-092-compact-markup-inline-spacing-design.md`

## Global Constraints
- Screened rounds 1–91 by diff (R51 fence escaping and R39/R42/R60 build_site sites distinct).
- TDD: RED pins first (inline spaces deleted today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `website/tests/test_docs_render.py` for `_compact_markup`: inline `</a> <strong>` space preserved; spaces around inline `<code>` preserved; block-between whitespace dropped; `<pre>` content byte-identical.
- [ ] Run RED: `uv run pytest website/tests/test_docs_render.py -q -k compact`.
- [ ] GREEN in `build_site.py`: route non-protected segments through `_collapse`; strip only whole-result ends.
- [ ] Run GREEN (docs render + website suites); ruff check/format if python files touched by ruff config.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
