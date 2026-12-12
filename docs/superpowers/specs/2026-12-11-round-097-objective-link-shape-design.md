# Round 97 — Malformed objective-link entries crash with raw `KeyError`/`TypeError` instead of `ValidationError`

## The flaw

`_resolve_objective_links` (`services.py:2781-2783`) subscripts each entry
unguarded:

```python
field = str(entry["field"])
objective = self._resolve_objective(field, str(entry["text"]))
```

Verified first-hand on `origin/main` via `add_outcome(objectives=…)`:

```
[{'field': 'method'}]  -> KeyError: 'text'
[{'bogus': 1}]         -> KeyError: 'field'
['method']             -> TypeError: string indices must be integers
[None]                 -> TypeError: 'NoneType' object is not subscriptable
```

`objectives` arrives from MCP/API JSON payloads (agent-supplied).
Every other validation failure in this service raises the domain
`ValidationError` (unknown objective, out-of-range scores, invalid
statements — all funnel to typed 400s at the API layer). Malformed link
*shape* alone escapes as a raw builtin crash: a 500 with a traceback
where callers expect a named, actionable validation error.

## Root cause

The resolver validates link *targets* exhaustively (exact vision match,
unknown names the existing entries) but never validates link *shape*.
Shape assumed the happy-path dicts its own callers construct; external
JSON callers were never in the model.

## Decision

Validate entry shape at the resolver boundary, mirroring the module's
`_validate_update` discipline:

- Each entry must be a mapping carrying both `field` and `text`;
  anything else raises `ValidationError` naming the entry index.
- Present-but-non-string values keep today's `str()` coercion (they then
  fail target resolution as unknown objectives, as now).
- Resolution semantics (exact match, dedupe, orphan-empty-list) unchanged.

## Non-goals

- No change to `_resolve_objective` target matching or error text for
  unknown objectives.
- No schema-layer duplication: the service is the contract boundary all
  transports (MCP, Studio API, CLI) funnel through.

## Reuse

- `ValidationError` — the service's established domain error (Rounds
  21/24 write-path validation precedent).
- Existing objective-link tests in `test_service.py` extended.
- Screened rounds 1–96 by diff: `update_outcome` validation rounds
  (21/24/57/71) touched scores/claims/bands in the same method —
  `_resolve_objective_links` body untouched.
