# Round 9 design: `POST /api/config` must not echo the profile LLM key

**Status:** approved by the round directive (next queued flaw from the
Round 1 audit). Fresh branch from `origin/main`; PRs #1448–#1459 screened.

## Screening

Rounds 1–8: core trust/strategy, MCP gate, studio chat, CLI token/updater,
REST connector, marketplace, sentinel key fill. Round 8 touched
`router.py` (`_with_stored_key`); round 9 touches `save_config` in the same
file — the shared owner of config routes, a different handler and flaw.

## The flaw (intended vs implemented)

Intent, repeated in three places: `GET /api/config` "does not return the
key" (`trust-boundaries.md` LLM-key bullet); `secrets.py:3-5` — "any script
running in the page can no longer read it; every read path returns only
whether a key is set"; `settings.py` — "the sidecar never returns its
value". The GET handler enforces it at `router.py:308-311` by blanking
`api_key` in the response copy.

Implemented (`router.py:355-375`): `save_config` returns
`{"ok": True, "saved": merged}` where `merged` is `save_profile`'s return
(`probes.py:145-159`): `{**existing_profile, **non_empty_updates}` written
to `llm_profile.json` and returned verbatim. An empty submitted `api_key`
(schema default `""`, `schemas.py:50`) is skipped by the merge, so
`merged` retains any pre-existing profile key — and the response carries
it. A non-empty submitted key is echoed too.

Trigger: an install with a key in `llm_profile.json` (legacy or CLI-written;
the profile fallback at `router.py:606` still honours it). Any in-page
script — the exact threat `secrets.py` names, and one that by design can
read the studio token from `localStorage` — POSTs `/api/config` with
`{base_url, model_name}` and no key, and receives the profile credential
in `saved.api_key`, usable from attacker infrastructure for quota/billing.

Reproduced on `origin/main` (TestClient, seeded profile canary): POST
`/api/config` → 200 with `sk-PROFILE-CANARY` in the response body; the
profile file correctly retains the key.

Refutation checked: "caller must hold the studio token" — every token
holder has broad rights by design (`trust-boundaries.md:45-47`), but the
write-only-store separation exists precisely so page scripts cannot read
the key *value*; this route defeats it for profile-configured keys. The
write-only store key itself is not leaked by this route (it never enters
`llm_profile.json`), hence partial rather than total — still a documented
promise broken on a credential read path. Existing pin
`test_stored_key_is_not_echoed_by_any_route` covers only GETs and only the
store key.

## Decision

**Redact at the response, exactly as GET does.** `save_config` returns
`{**merged, "api_key": ""}`. The `save_profile` write is unchanged — the
profile file still stores the merged key for the CLI contract (pinned by
`test_saving_config_writes_the_profile_the_cli_reads`). Redaction lives in
the router (the presentation layer GET already uses), not in
`save_profile`, whose return-merged contract other internal callers may
rely on.

## Reuses

```text
Reuses: GET /config safe_defaults redaction (router.py:310), save_profile merge/write and its CLI file contract (probes.py:145-159, test_probe_cache.py:167-188)
Near-duplicates considered: none — the fix is the GET pattern applied to POST
New code and why: none — one redaction in the existing handler
Provenance: n/a — nothing copied
```

## Non-goals

- Changing what `save_profile` writes or returns internally.
- The write-only store key (already never echoed; pinned).
- Browser token seeding (open item in trust-boundaries.md).

## Verification

Red-first tests in `test_studio_secrets.py` (profile canary never in POST
response, with and without a submitted key; profile file still retains the
key), then touched suites, `verify.py --changed`/`--default` with honest
reporting (local Studio typecheck remains environmentally blocked).
