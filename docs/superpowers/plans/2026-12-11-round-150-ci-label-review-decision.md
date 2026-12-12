# Round 150 — CI labeler folded review decision: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-150-ci-label-review-decision-design.md`

Reuses: GitHub's folded `reviewDecision` the workflow already fetches, with
the existing history scan retained as the absent-key fallback.

## Steps

1. Branch `opencode/2026-12-11-round-150` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `tests/scripts/test_ci_label.py` —
   - Folded `APPROVED` with superseded `CHANGES_REQUESTED` in history and
     CI in progress → `{LABEL}`.
   - Folded `CHANGES_REQUESTED` after an approval in history → blocked
     (`set()`).
   - Existing fallback pins (no folded key) unchanged.
   Run the new pins; confirm superseded-blocks failure first.
3. GREEN in `scripts/ci_label.py`: when `review_decision` is truthy use
   `== "CHANGES_REQUESTED"`, else the existing scan; name the key in
   `--facts` help.
4. QA: ci-label suite; `ruff check` + `ruff format --check`; then
   `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
