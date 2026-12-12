# Round 144 — `/connect` wizard saves the previous provider's API key under the new provider's endpoint

## The flaw

Step 3 of `run_connect_wizard`
(`apps/cli/src/agentic_odi_cli/wizard.py:55-67` in the scout's numbering;
the `api_key = raw_key if raw_key else (current_config.api_key or "")`
line) defaults the API key to the *current* config's key unconditionally —
even when the user just switched providers. Verified first-hand on
`origin/main` (current config OpenAI `sk-OPENAI-SECRET`; user picks
`anthropic`, presses Enter at the hidden key prompt):

```
saved profile: anthropic  https://api.anthropic.com/v1  sk-OPENAI-SECRET
```

A live OpenAI key is persisted paired with `api.anthropic.com` (or any new
`other` base URL) and will be sent to that endpoint on the next chat —
silently, since the step-6 summary prints provider/URL/model/MCP but never
the key. The same carry-over fires on a manual Base URL edit with the
provider unchanged: the key is bound to the *endpoint it was issued for*,
but the wizard treats it as bound to the *user*, so any endpoint change
leaks the old credential to the new destination (and guarantees a confusing
401 there).

Screening: `wizard.py` is touched by zero of 143 prior round branches
(diff-screened). No prior round changed the key defaulting.

## Root cause

The empty-key fallback reads the previous config's key without asking
whether the destination is still that config's endpoint. Preset selection
and the Base URL prompt both can change `base_url` in steps 1-2, but step 3
defaults as if neither happened — the one field that must never be carried
across endpoints is the one carried unconditionally.

## Decision

Bind the carry-over to the endpoint, not the user:

- Typed key (non-empty after strip) always wins, exactly as today.
- Empty key input inherits the current key **only when the final
  `base_url` equals the current config's `base_url`** (same-endpoint
  reconfiguration, the legitimate "press Enter to keep my key" flow).
- When the endpoint changed — preset switch or manual URL edit — the key
  defaults to empty: the user must type the new provider's key, and the
  saved profile never pairs a credential with an endpoint it was not
  issued for.

Comparison is on the final resolved `base_url` string (after prompt +
default resolution), so re-selecting the same provider/endpoint keeps the
key, while any URL change — including a trailing-slash difference, which
fails closed by requiring re-entry — clears it. No prompt text, summary, or
profile shape changes.

## Atomic steps

1. RED pins in `apps/cli/tests/test_chat_wizard.py`: provider switch with
   Enter at the key prompt saves an empty key (not the previous provider's)
   under the new endpoint; manual Base URL change likewise clears; same
   endpoint reconfiguration keeps the key. Confirm the carried-over
   credential first.
2. GREEN in `wizard.py` step 3: gate the `current_config.api_key` fallback
   on `base_url == (current_config.base_url or "")`.
3. Run wizard + chat-wizard suites + `ruff check`/`ruff format`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The wizard's existing resolved-`base_url` value as the endpoint identity —
the same field the summary already prints. No new prompt, no new seam.
