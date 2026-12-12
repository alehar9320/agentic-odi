# Round 152 — claims fence spans: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-152-claims-fence-bypass-design.md`

Reuses: `_mask_code`'s existing span semantics (fences anywhere on a line,
unterminated runs to EOF), lifted into one shared span helper. No new
dependency.

## Steps

1. Branch `opencode/2026-12-11-round-152` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `apps/studio-api/tests/test_studio_claims.py` beside
   `test_a_marker_inside_a_fence_is_literal` —
   - Same-line fence: claims before and after survive (fence line itself
     yields none; pre-fix strands everything after it).
   - Tilde fence: only the real claim after the fence survives (pre-fix
     fence contents are read as claims).
   Run the new pins; confirm both failures first.
3. GREEN in `claims.py`: add `_fence_spans` (triple-backtick/tilde spans);
   generalise `_mask_code`'s fence branch to either marker via the shared
   span definition; `split_claims` skips lines intersecting a fence span
   instead of toggling on line starts.
4. QA: claims suite; `ruff check` + `ruff format --check`; then
   `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
