# Round 157 — local backend drops `get_outcomes(sort=…)`

## Flaw

`sort` is a declared `get_outcomes` contract argument honoured by the
service and the MCP tool, but `LocalBackend._get_outcomes`
(`apps/cli/src/agentic_odi_cli/backend.py`) builds its kwargs from only
`job_id`/`step_id`/`limit`/`offset` and never reads `sort`.

Verified first-hand (insertion order alpha, zebra, mango; importance
5/9/7): backend `sort="insertion"` returns opportunity order
(zebra, mango, alpha); backend `sort="insertion", limit=1` returns
[zebra] instead of the first-inserted [alpha] — a silently wrong subset,
not just wrong ordering; backend `sort="bogus"` silently defaults while
the service raises `ValueError: Unknown outcome sort: bogus`.

## Root cause

The local handler predates the `sort` parameter (or was never updated when
it was added to the contract/service/MCP). The omission is silent because
the service default (`opportunity_score`) always applies.

## Fix

Forward `sort` when present in `_get_outcomes`, and translate the
service's bare `ValueError` (unknown sort) into `BackendError` so the CLI
surfaces it as a one-line error, matching the R136 threshold precedent and
MCP parity. Default (no `sort` arg) behaviour is unchanged.

## Verification

- Pins in `apps/cli/tests/test_backend.py`: insertion sort returns
  insertion order locally; insertion+limit returns the first-inserted
  row; a bogus sort raises `BackendError`.
- `uv run python scripts/verify.py --changed`.

## Reuse

Reuse rung: existing pattern. Forwarding follows the handler's existing
`limit`/`offset` kwarg idiom; the `ValueError`→`BackendError` translation
is the local backend's established error surface. No new mechanism.
