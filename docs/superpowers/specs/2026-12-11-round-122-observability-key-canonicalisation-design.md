# Round 122 — log redactor leaks canonical hyphenated secret keys (`x-api-key`, `api-key`, …)

## The flaw

`_is_sensitive` (`apps/studio-api/.../studio/observability.py:49-55`) matches
keys by exact set membership on the lowercased key, plus substring markers
`token`/`secret`/`password`/`api_key` (underscore form). Separator and
spelling variants of the same secret names sail through verbatim. Verified
first-hand on `origin/main`:

```
_is_sensitive('x-api-key')    -> False   # the canonical header name leaks
_is_sensitive('api-key')      -> False
_is_sensitive('passwd')       -> False
_is_sensitive('credentials')  -> False
_is_sensitive('quote_text')   -> False   # customer words leak
_is_sensitive('transcript_text') -> False
_is_sensitive('bearer')       -> False
redact({'x-api-key': 'sk-live-123',
        'nested': {'api-key': 'sk-live-456', 'passwd': 'hunter2',
                   'quote_text': 'customer words'}})
  -> all three secrets/words pass into the log line verbatim
```

The module's contract is explicit: "Keys whose values must never reach a log
line" (`observability.py:19`), and the turn log feeds diagnostics. `x-api-key`
is *the* canonical header name; `quote_text`/`transcript_text` are exactly
the customer-words shapes the redactor exists to catch (the exact keys
`quote`/`transcript` are already listed — their suffixed variants are not).
Over-redaction in the safe direction also occurs: `prompt-tokens` is
redacted while `prompt_tokens` is (correctly) allowed, because the
non-sensitive allowlist is exact-match only.

Screening: `observability.py` is touched by zero of 121 prior round branches
(diff-screened). No prior round changed `_is_sensitive` matching.

## Root cause

Matching on raw spelling instead of canonical form. The sensitive-name
vocabulary is written with underscores (`api_key`, `access_token`,
`customer_words`); real-world keys arrive hyphenated, suffixed, prefixed,
or camelCased, and none of those transformations are undone before lookup.
Substring markers inherit the same blind spot (`api_key` never matches
`api-key`; `password` never matches `passwd`).

## Decision

Canonicalise keys before matching — one normalization, applied identically
to the allowlist, the sensitive set, and the candidate key:

- Canonical form: lowercase, keep only `[a-z0-9]` (drops `-`, `_`, spaces,
  and dots; camelCase collapses because lowercasing removes the boundary
  that mattered, e.g. `apiKey` → `apikey`, `x-api-key` → `xapikey`).
- `NON_SENSITIVE_KEYS` checked first in canonical form, so the token-count
  exception (`prompt_tokens`) also covers `prompt-tokens` consistently.
- `SENSITIVE_KEYS` checked in canonical form.
- Substring markers on the canonical form, extended to the missing
  vocabulary: `token`, `secret`, `password`, `passwd`, `apikey`,
  `credential`, `authorization`, `bearer`, `quote`, `transcript`.
  (`xapikey` ⊃ `apikey`; `quotedtext` ⊃ `quote`; `credentials` ⊃
  `credential`.)

Over-redaction stays on the safe side (a key merely *containing* a marker
is redacted, as today for `token`), and the three documented count keys
remain the only exception. No schema or call-site change: `redact` and
`log_turn` signatures are untouched.

## Atomic steps

1. RED pins in `apps/studio-api/tests/test_studio_observability.py`:
   hyphenated `x-api-key`/`api-key` (top-level and nested) redacted;
   `passwd`/`credentials` redacted; `quote_text`/`transcript_text` never
   reach the dumped log; `bearer` redacted; `prompt-tokens` allowed like
   `prompt_tokens`. Existing pins (counts allowed, nested/list/cyclic
   behavior) stay green.
2. Add `_canonical_key` and canonical sets/markers in `observability.py`;
   rewrite `_is_sensitive` to match on canonical form.
3. Run observability suite + `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The module's existing sensitive/allowlist vocabulary — canonicalised rather
than replaced. No new dependency.
