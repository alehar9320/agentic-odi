# Round 99 — Doctor `_get`/`_post` ignore HTTP status: 500 responses reported as success

## The flaw

`_get`/`_post` (`apps/cli/src/agentic_odi_cli/doctor.py:168-187`) return
`(True, payload)` for every completed HTTP response, whatever its status:

```python
response = httpx.get(url, timeout=timeout)
...
return True, response.json()   # or response.text
```

Verified first-hand on `origin/main` (patched transports):

```
GET  500 {"error": ...} -> (True, {'error': ...})
POST 503 {"healthy": False} -> (True, {'healthy': False})
GET  404 "nope" -> (True, 'nope')
```

Downstream misdiagnosis per caller:

- `check_studio_api` (line 423): a 500 JSON error body is a dict, so it
  passes the `isinstance(payload, dict)` guard and is merged as if it
  were configuration; the check can report "Studio API answered" for a
  sidecar that just 500'd.
- `check_llm_endpoint` (line 498): a 500 from the health route reads as
  `healthy` falsy → "No model is reachable" — blaming the model for a
  sidecar failure.
- `check_studio_port` (line 400) survives only because it also checks
  `payload.get("status") == "ok"`.

Doctor's entire purpose is accurate diagnosis; status-blind transport
helpers turn server errors into wrong-remedy advice.

## Root cause

The helpers model transport success (no exception) as request success.
`httpx` does not raise for 4xx/5xx by default, and nobody added the
status gate — the `(ok, payload)` contract implicitly promised
"the endpoint answered successfully", but only the exception path
enforced any part of it.

## Decision

Gate on status at the helper boundary, preserving payload detail:

- Parse the body exactly as today (JSON, else text).
- `status_code >= 400` → `(False, payload)`; otherwise `(True, payload)`.
- Callers' existing `not ok` branches then produce their intended
  warnings with the error payload as detail (unchanged shapes).

Redirects (3xx) keep today's behavior (no `raise_for_status`, followed
or not by httpx defaults) — only error statuses change verdicts.

## Non-goals

- No retry/backoff or redirect policy changes.
- No caller-side payload-shape changes (dict/status checks stay).
- Round 79's redaction and Round 98's URL-parse guards in this file are
  distinct sites, untouched.

## Reuse

- Existing `(ok, payload)` tuple contract and caller warn branches —
  helpers start honoring the contract callers already assume.
- `httpx.Response.status_code` — no new dependency.
- Screened rounds 1–98 by diff: doctor rounds (79 redaction, 98 URL
  parsing) touched different helpers in this file.
