# Round 8 design: the `"local"` sentinel must not block the stored-key fallback

**Status:** approved by the round directive (next queued flaw from the
Round 1 audit). Fresh branch from `origin/main`; PRs #1448–#1458 screened.

## Screening

Rounds 1–7: core trust/strategy, MCP gate, studio chat, CLI backend/chat
token + updater, REST connector, marketplace. Round 8 touches
`studio/router.py` (`_with_stored_key`) and the Studio settings module —
round 4 touched `studio/chat.py`, a different file in the same app.

## The flaw (requested vs effective credential)

Intent, `docs/architecture/trust-boundaries.md` (LLM key): the key lives
in the sidecar's write-only store and "every request that would carry an
empty key is filled from that store (then the profile default)". The
router states the same contract at `router.py:583-606`: a request carrying
an empty key is answered with the held key, origin-gated so it cannot be
harvested by a foreign `base_url`.

Participants:

- **SPA (producer of the sentinel):**
  `SettingsContext.tsx:18-23` ships `EMPTY_CONFIG.api_key = "local"`.
  `persisted()` (`:35-50`) deliberately strips `api_key`, so after any
  reload `loadSettings()` (`:94-107`) returns `api_key: "local"` — not
  empty. `StudioContext` sends it verbatim on chat/health/models requests.
- **Sidecar (consumer):** `_with_stored_key` (`router.py:594-595`) returns
  *any* non-empty value untouched; the fill fires only on `""`. So the
  sentinel short-circuits the store/profile fill the docstring promises.

Trigger: configure a remote OpenAI-compatible provider + real key in
Settings (sidecar write-only store), reload the page, send any chat,
health probe, or model list. Request carries `api_key: "local"`; the
sidecar calls the provider with `Bearer local`; auth fails and the turn
silently demotes to the deterministic offline reply. The first session
after clearing storage works (settings seeded from `GET /api/config` carry
`""`), which is why this survives casual testing.

Refutation checked: `"local"` is the documented default key for
self-hosted models (`probes.py` fallback; `_with_stored_key` itself
returns `"local"` via `defaults()`), and Ollama ignores it — so the
default topology works. But after a reload the SPA sends `"local"` even
when a real stored key exists for a remote provider; the sentinel's
*meaning* ("no key in the browser; use the sidecar's") is accepted by the
server as a *literal* credential. Authority reconciliation failure:
effective credential ≠ requested semantics ≠ configured credential.

Reproduced on `origin/main` (unit level):
`_with_stored_key("", configured) == "sk-stored"` but
`_with_stored_key("local", configured) == "local"` with the same stored key.

## Decision

Both participants, defence in depth (each alone closes the reload path;
together they remove the ambiguity):

1. **SPA stops manufacturing the sentinel.** `EMPTY_CONFIG.api_key = ""`.
   `readLegacyApiKey`'s "shipped default is not a secret" check (`:63`)
   compares against the literal `"local"` instead of `EMPTY_CONFIG`, so a
   legacy stored `"local"` is still never migrated as if it were a secret.
2. **Sidecar treats the exact sentinel as empty for fill purposes.**
   In `_with_stored_key`: a value of `"local"` takes the fill path
   (origin-gated store, then profile default); any other non-empty value
   is returned untouched (existing pin). On a foreign origin the supplied
   `"local"` is returned as supplied — nothing is filled, nothing leaks,
   and a caller deliberately using `"local"` against its own endpoint is
   unaffected. With no stored/profile key on the configured origin the
   fallback already returns `"local"`, preserving self-hosted behaviour.

## Reuses

```text
Reuses: _with_stored_key origin gate and store/profile fill order (router.py:583-606), defaults() "local" fallback (existing pin test_studio_api.py:181-185), persisted() key-stripping (SettingsContext.tsx:35-50)
Near-duplicates considered: none — the sentinel string "local" is already the documented default key in probes/defaults; this round interprets it consistently instead of inventing a new marker
New code and why: none — one-line SPA default plus the sentinel branch in the existing helper
Provenance: n/a — nothing copied
```

## Non-goals

- Changing the origin gate or fill order (store → profile default).
- `POST /api/config` echoing the profile key (next queued flaw, own round).
- OpenAPI/schema changes: `_with_stored_key` is internal; the SPA change
  alters a default value, not any contract shape.
- Round‑4 leftovers (workflow-scoped pushes for `8f22780`/`d9be19bfd`).

## Verification

Red-first tests on both sides: server sentinel fill (configured origin),
sentinel preserved on foreign origin without leaking the stored key,
sentinel with no stored key still falls back to `"local"`; SPA
`loadSettings()` yields `""` after reload and a legacy stored `"local"`
is not migrated. Then touched suites, `verify.py --changed`/`--default`
with honest reporting (local `node_modules` is stale; single-file vitest
runs fine, typecheck may not — see PR body).
