# Round 79 — Doctor diagnostics leak query-string secrets despite redaction

## The flaw

`_redact()` (`apps/cli/src/agentic_odi_cli/doctor.py:100-121`) strips URL
userinfo and the exact env `AGENTIC_ODI_API_KEY` value — nothing else.
Secrets carried in URL query strings or fragments pass through into both
human and `--json` doctor output (both render paths funnel through
`_redact`: `Check.as_dict`, `render_human`).

Reproduced first-hand on `origin/main`:

```
https://mcp.example.com/mcp?exaApiKey=SUPERSECRET&x=1
  -> unchanged
failed at https://mcp.example.com/mcp?api_key=SUPERSECRET&x=1 end
  -> unchanged
https://user:pass@example.com/mcp?token=SUPERSECRET
  -> https://***@example.com/mcp?token=SUPERSECRET   (userinfo gone, token kept)
https://example.com/mcp#access_token=SUPERSECRET
  -> unchanged
```

The query shape is not hypothetical: marketplace/preset MCP URLs carry
per-service keys as query params (`?exaApiKey=…`), and doctor summaries
embed the full configured `mcp_url` (`check_mcp_endpoint`,
`doctor.py:459-479`). A user pasting doctor output into a bug report
publishes those keys.

## Root cause

Redaction was modeled on the two shapes the author enumerated (userinfo,
env value) instead of on where credentials can appear in diagnostic text:
URL query/fragment parameters are the dominant carrier for MCP preset
URLs, and neither render path scrubs them.

## Decision

Extend `_redact` with a URL secret-scrub pass, keeping existing passes:

1. Every `http(s)://` URL anywhere in the text (bare or sentence-embedded)
   has its query — and `key=value` fragment — rewritten segment-wise:
   parameters whose names denote credentials get value `***`; all other
   segments pass through byte-identical (order, encoding, non-secret
   params preserved).
2. Secret-param detection: normalized name tokens
   (`key`, `token`, `secret`, `password`, `auth`, `credential`, …),
   camelCase-aware, plus squashed `*apikey`/`*accesskey` endings.
   `monkey=banana` and `author=x` are not secrets and stay untouched.
3. Existing userinfo redaction and env-value replacement run unchanged
   (userinfo first, env value last).

Opaque fragments (no `=`) are not key=value pairs and are left alone —
indistinguishable from anchors.

## Non-goals

- No scheme-less URL handling (diagnostic URLs here are http(s)).
- No entropy-based secret detection (would false-positive on ids/hashes).
- Profile-key exact-value scrubbing beyond the env value: profile keys
  reach doctor text only inside URLs (covered above) or not at all —
  `/api/config` blanks the key doctor-side.

## Reuse

- Existing `_redact_userinfo` + env replace passes, untouched.
- `urllib.parse` (already imported) for URL split/rebuild; segment-wise
  query rewrite preserves encoding of untouched params.
- Screened rounds 1–78: round 17 made doctor probes authenticate —
  output redaction itself untouched; distinct site.
