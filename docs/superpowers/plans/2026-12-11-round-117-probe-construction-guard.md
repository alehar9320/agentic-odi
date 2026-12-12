# Round 117 — probe construction guard: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-117-probe-construction-guard-design.md`

Reuses: the probes' existing classify-and-report machinery. No new dependency.

## Steps

1. Branch `opencode/2026-12-11-round-117` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `apps/studio-api/tests/test_studio_probes.py` —
   - Real `AsyncOpenAI`, `api_key=""`, `OPENAI_API_KEY` deleted via
     monkeypatch, `is_endpoint_reachable` stubbed `True`:
     `list_models` → `([], "auth: ...")`; `check_llm_health` →
     `(False, "auth: ...")`; neither raises.
   - Fake `AsyncOpenAI` constructor raising `RuntimeError`: both probes
     report `(…, "error: boom"-family)` instead of raising.
   - `classify_llm_error` on a missing-credentials `OpenAIError` → `auth`.
   Run the new pins; confirm they raise `OpenAIError` before the fix.
3. GREEN in `probes.py`: move `AsyncOpenAI(...)` construction inside the
   existing `try` in `list_models` and `_probe_llm_health`; add the
   missing-credentials → `auth` rung in `classify_llm_error`.
4. QA: probes test suites; `ruff check` + `ruff format --check`; then
   `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification (incl. Round 100 merge-union note),
   regenerate diff summary, `body-truth` OK, `gh pr edit`, `gh pr ready`.
