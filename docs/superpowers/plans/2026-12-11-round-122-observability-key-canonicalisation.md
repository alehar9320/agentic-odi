# Round 122 — observability key canonicalisation: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-122-observability-key-canonicalisation-design.md`

Reuses: the module's existing sensitive/allowlist vocabulary, canonicalised.
No new dependency, no call-site change.

## Steps

1. Branch `opencode/2026-12-11-round-122` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `apps/studio-api/tests/test_studio_observability.py` —
   - `redact({"x-api-key": CANARY, "nested": {"api-key": CANARY}})` → both `[redacted]`.
   - `passwd` and `credentials` values redacted.
   - `quote_text` / `transcript_text` customer words never appear in the dumped redaction.
   - `bearer` value redacted.
   - `prompt-tokens` allowed with its value, like `prompt_tokens`.
   - `log_turn` with `x-api-key=...` drops the field entirely (no name, no value).
   Run the new pins; confirm they fail (leaks) first.
3. GREEN in `observability.py`: add `_canonical_key` (lowercase, keep
   `[a-z0-9]`); derive canonical non-sensitive/sensitive sets from the
   existing constants; rewrite `_is_sensitive` to check canonical
   allowlist, then canonical sensitive set, then canonical substring
   markers `(token, secret, password, passwd, apikey, credential,
   authorization, bearer, quote, transcript)`.
4. QA: observability suite; `ruff check` + `ruff format --check`; then
   `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
