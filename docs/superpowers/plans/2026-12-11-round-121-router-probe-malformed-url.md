# Round 121 — router probe malformed URL: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-121-router-probe-malformed-url-design.md`

Reuses: the probe's existing unavailable-is-a-value contract and TTL cache.
No new dependency.

## Steps

1. Branch `opencode/2026-12-11-round-121` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `packages/core/tests/test_router.py` — parametrized
   malformed URLs (`http://localhost:99999/v1`, `http://localhost:abc/v1`,
   `http://[::1/v1`, `http://localhost:-1/v1`) with `ttl_seconds=0` →
   `is_available() is False`, no raise. Existing unreachable/cache pins stay
   green. Run the new pins; confirm they raise `ValueError` first.
3. GREEN in `packages/core/src/agentic_odi_core/router.py`: widen `_probe`'s
   `except OSError` to `except (OSError, ValueError)`.
4. QA: router suite; `ruff check` + `ruff format --check`; then
   `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
