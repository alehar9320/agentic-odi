# Round 81 — `is_endpoint_reachable` crashes on invalid ports and probes localhost for host-less URLs

## The flaw

`is_endpoint_reachable` (`apps/studio-api/.../studio/probes.py:178-187`)
guesses instead of validating:

```python
parsed = urlparse(url)
host = parsed.hostname or "localhost"
port = parsed.port or (443 if parsed.scheme == "https" else 80)
with socket.create_connection((host, port), timeout=timeout):
    return True
except OSError:
    return False
```

Reproduced first-hand on `origin/main`:

- `http://localhost:99999/mcp` → uncaught `ValueError: Port out of range`
  (`parsed.port` raises; only `OSError` is caught). Every caller
  (`fetch_canvas`, `call_mcp_tool`, chat reachability, `/health/mcp`
  route) takes a 500 instead of the graceful unreachable verdict the
  probe exists to provide.
- `http://:8000/mcp` (empty host) → silently probes `localhost:8000`;
  if a local MCP happens to listen there, a garbage URL is judged
  reachable and downstream code connects to the garbage URL itself.
- `localhost:8000/mcp` (no scheme) → `urlparse` reads `localhost` as the
  scheme, host is `None`, probes `localhost:80` — wrong host *and* port,
  reported as the verdict for the caller's URL.

## Root cause

The probe treated URL parsing as infallible string-splitting and filled
gaps with guesses (localhost, scheme-default port). Reachability is a
security-adjacent verdict (it decides seed-fallback vs live-connect and
surfaces in health routes); guessing the target means the verdict can be
about a different machine than the caller named, and malformed ports
escape the error contract entirely.

## Decision

Validate before probing; never guess the target:

- Require an `http`/`https` scheme and a non-empty hostname; anything
  else is unreachable (`False`) without opening a socket.
- Catch `ValueError` alongside `OSError` (invalid/out-of-range ports,
  malformed bracketed hosts raised by `urlparse`) → `False`.
- Scheme-default ports (443/80) for explicit-port-less URLs unchanged.

## Non-goals

- No change to callers' fallback behavior (seed canvas, typed
  `MCP_UNREACHABLE`) — they already handle `False` correctly.
- No DNS resolution semantics change (`create_connection` still resolves).
- Round 74's token-origin scoping is the sibling fix in `mcp_data`;
  this round is the probe's own URL contract.

## Reuse

- Existing port-default test pins (443/80) preserved; the
  `defaults_the_host` pin is replaced — its assertion (`False` for
  `http://:1/mcp`) still holds, now because no socket is opened.
- Screened rounds 1–80: probes' LLM classification and doctor probes
  (round 17) are distinct sites; `is_endpoint_reachable` untouched.
