# Round 134 — release instructions assets fetch: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-134-release-instructions-assets-design.md`

Reuses: `release_assets.py`'s correct `gh api` invocation and the
already-expected full-release-JSON parse shape. No new dependency.

## Steps

1. Branch `opencode/2026-12-11-round-134` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `tests/scripts/test_release_instructions.py` —
   - The recorded `gh api` argv is exactly
     `["gh", "api", "repos/alehar9320/agentic-odi/releases/tags/v0.7.0"]`
     (no `--json`/`assets` args).
   - A `CalledProcessError` from the assets fetch propagates out of `main`
     (no asset-less publish).
   Run the new pins; confirm they fail first (invalid argv recorded;
   silent `[]` degradation).
3. GREEN in `scripts/release_instructions.py`: drop `"--json", "assets"`
   from the `gh api` argv and remove the `try/except CalledProcessError:
   assets = []` degradation around it, matching the uncaught
   `gh release view` call above.
4. QA: release-instructions suite + `ruff check` + `ruff format --check`;
   then `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
