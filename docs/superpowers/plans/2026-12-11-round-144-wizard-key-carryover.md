# Round 144 — wizard key carry-over by endpoint: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-144-wizard-key-carryover-design.md`

Reuses: the wizard's resolved `base_url` as endpoint identity. No new
prompt, no new seam.

## Steps

1. Branch `opencode/2026-12-11-round-144` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `apps/cli/tests/test_chat_wizard.py` —
   - Provider switch (openai config → anthropic preset) with Enter at the
     key prompt saves an empty key under the new endpoint (never the
     previous provider's secret).
   - Manual Base URL edit with Enter at the key prompt likewise clears.
   - Same-endpoint reconfiguration keeps the current key.
   Run the new pins; confirm the carried-over credential first.
3. GREEN in `wizard.py` step 3: typed key wins; empty input inherits
   `current_config.api_key` only when the final `base_url` equals the
   current config's `base_url`, else defaults to empty.
4. QA: wizard + chat-wizard suites; `ruff check` + `ruff format --check`;
   then `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
