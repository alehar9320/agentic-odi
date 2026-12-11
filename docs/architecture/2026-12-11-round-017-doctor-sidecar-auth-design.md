# Round 17 design: doctor's sidecar probes must authenticate and surface HTTP status

**Status:** approved by the round directive (fresh audit candidate;
`install.ps1` parity deferred because no PowerShell runtime exists in
this sandbox or its CI test path to validate it — see Non-goals).
Fresh branch from `origin/main`; PRs #1448–#1468 screened.

## Screening

Rounds 1–16: core trust/strategy, MCP gate, studio chat, CLI
token/updater, REST origin/async, marketplace identity/fetcher/async,
key fill/echo, token unification/convergence, preset badge, installer
signature. `apps/cli/src/agentic_odi_cli/doctor.py` was touched by none
of them (round 4 touched `backend.py`/`chat.py`).

## The flaw (requested vs effective, plus status-blind parsing)

The sidecar gates every `/api` route behind the per-install bearer token
(round 4, PR #1451, makes MCP match). `odi doctor` probes that sidecar
three ways, all broken against a gated server:

- `check_studio_api` → `_get(GET /api/config)` with **no Authorization
  header** → 401.
- `check_mcp_endpoint` → `_post(POST /api/health/mcp)` unauthenticated → 401.
- `check_llm_endpoint` → `_post(POST /api/health/llm)` unauthenticated → 401.

`_get`/`_post` (`doctor.py:168-187`) compound it: they ignore
`response.status_code` entirely and return `(True, response.json())` for
*any* status, so a 401 error body `{"error": {...}}` is parsed as a
successful payload. Downstream:

- `check_studio_api`: error dict has no `defaults` → config becomes
  `{**error, **{}}` → `mcp_url` falls back to the default → TCP-probes
  the default MCP port → **passes** ("Studio API answered") on an
  unauthenticated 401, with `studio.config` holding no real `base_url`/
  `api_key`/`model_name` for the LLM check behind it.
- `check_mcp_endpoint`: `payload.get("reachable")` falsy on the error
  dict → **fails** ("MCP server is not reachable", remedy: start MCP) for
  a healthy MCP.
- `check_llm_endpoint`: posts empty config, gets 401-as-success, reports
  `healthy` missing → warn with no detail.

Reproduced on `origin/main` (fake 401 transport): `_get` returns
`(True, {"error": ...})` with no headers sent, and `check_studio_api`
reports `pass` against that 401.

Refutation checked: "doctor is a local diagnostic, the sidecar is
loopback" — the gate exists precisely because loopback neighbours are
not all the owner (`trust-boundaries.md`); a diagnostic that false-passes
and false-fails against the *gated* server it exists to diagnose is
worse than useless. The open `/health` route used by
`check_studio_port` is unaffected and stays unauthenticated by design.

## Decision

Fix at the probe helpers, the one seam all three checks share:

1. **Present the issued token when one exists.**
   `_studio_headers()` reads the token file through the same convention
   every other local client uses (env `AGENTIC_ODI_STUDIO_TOKEN`, else
   `~/.config/agentic-odi/studio-token`; load-only, never mints) and
   `_get`/`_post` attach `Authorization: Bearer …` when present, nothing
   otherwise. (PR #1463 moves the canonical loader into
   `agentic_odi_core.settings`; whichever lands second swaps this reader
   for the core one-liner — noted in the PR body.)
2. **Surface HTTP status.** `_get`/`_post` return `(False, "HTTP <code>: <detail>")`
   for status ≥ 400, where detail is the error body's `error.message`
   when present, else the (truncated) body text. Transport errors keep
   today's `(False, "Type: message")` shape. 2xx/3xx JSON/text handling
   unchanged.
3. No check-level logic changes: with (1)+(2), a healthy gated sidecar
   answers 200 to doctor's probes (real config, real reachability), and
   a genuinely unauthenticated/unreachable one warns/fails with the
   status visible in the detail instead of a false pass.

## Reuses

```text
Reuses: load-only token-file convention every other local client uses (env override, profile-dir file), doctor's existing Check/remedy surfaces, _tcp probe for the sidecar-down path (unchanged)
Near-duplicates considered: agentic_odi_core.settings.load_studio_token (PR #1463, unmerged) — doctor will delegate to it on rebase; a local reader here keeps this round independent and is the established mirror pattern (CLI already restates conventions in backend.py)
New code and why: _studio_headers() + status surfacing in _get/_post — no existing doctor helper authenticates or reads status
Provenance: n/a — nothing copied
```

## Non-goals

- `install.ps1` signature parity (round 16's follow-up): no PowerShell
  runtime exists in this sandbox (`pwsh` absent) and CI exercises
  `install.ps1` only post-release against published assets, so shipping
  untested PowerShell syntax would be unverifiable here. Deferred to a
  round where pwsh is available (local or CI job), recorded in the PR.
- Changing `/health` (open by design) or any sidecar route.
- Surfacing the token value anywhere in doctor output (headers only).

## Verification

Red-first tests in `apps/cli/tests/test_doctor.py` (401 surfaces as
failure with status detail instead of parsed success; Authorization
header attached iff a token file exists; `check_studio_api` no longer
false-passes on a 401 payload), then doctor suite, `verify.py --changed`,
and `--default` with honest reporting.
