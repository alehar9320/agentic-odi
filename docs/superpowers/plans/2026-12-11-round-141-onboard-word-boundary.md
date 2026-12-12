# Round 141 — onboarding word-boundary keyword counting: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-141-onboard-word-boundary-design.md`

Reuses: the existing keyword maps, weights, and confidence formula — only
the counting primitive changes, in one shared helper. `re` already imported.

## Steps

1. Branch `opencode/2026-12-11-round-141` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `apps/cli/tests/test_onboard.py` —
   - Medical-device page ("Capital Device Ltd helps hospitals" / "Medical
     device capital planning for hospital procurement teams") infers no
     scores (`{}`), no focus/primary-user/business-model, confidence 0.0
     (pre-fix: `{'api': 4}`, focus api at 1.0).
   - Genuine API/developer page ("API developer platform" /
     "Build APIs for software developers with our API gateway") still
     scores api/developer/platform at high confidence, plurals counted.
   Run the new pins; confirm substring scores first.
3. GREEN in `onboard.py`: add `_keyword_count(lowered, keyword)` counting
   whole-word occurrences (`\b{keyword}s?\b`); use it in both
   `_infer_from_text` and `infer_baseline`'s domain loop.
4. QA: onboard suite; `ruff check` + `ruff format --check`; then
   `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
