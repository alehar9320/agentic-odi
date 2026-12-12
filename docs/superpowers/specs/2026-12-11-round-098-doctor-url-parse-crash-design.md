# Round 98 — Doctor URL helpers crash on malformed bracketed hosts, aborting the whole report

## The flaw

`_url_port`/`_url_host` (`apps/cli/src/agentic_odi_cli/doctor.py:190-199`)
call `urllib.parse.urlsplit(url)` outside any guard:

```python
def _url_port(url: str) -> int | None:
    parts = urllib.parse.urlsplit(url)          # can raise ValueError here
    try:
        return parts.port or (443 if parts.scheme == "https" else 80)
    except ValueError:
        return None

def _url_host(url: str) -> str | None:
    return urllib.parse.urlsplit(url).hostname  # can raise ValueError
```

Verified first-hand on `origin/main`:

```
http://[::1/mcp        _url_port CRASH ValueError Invalid IPv6 URL
http://[::1/mcp        _url_host CRASH ValueError Invalid IPv6 URL
http://[::1]:99999/mcp _url_port -> None   (port guard works)
```

`urlsplit` itself raises on malformed bracketed IPv6 hosts *before* the
existing try block. Callers were written for the `None` contract —
`check_studio_api` guards `if host and port:` (line 435) and
`check_mcp_endpoint` skips on missing host/port (line 471) — but the
helpers crash before returning. `run_doctor` (lines 552-571) appends
check results sequentially with no per-check exception handling, so one
malformed `mcp_url` in studio config aborts the entire diagnostic report
with a traceback — from the tool whose job is diagnosing why the Studio
will not start. Doctor output is routinely pasted into bug reports; a
crashing doctor on a typo'd config URL defeats it completely.

## Root cause

The port guard was placed around the `.port` property (the known raiser)
while the equally-raising `urlsplit` call sat outside it — and
`_url_host` never got a guard at all. URL parsing was treated as
infallible string-splitting, the same assumption Round 81 removed from
the studio-api probe.

## Decision

Make both helpers total: any parse failure returns `None`, restoring the
callers' existing skip/warn paths.

- `_url_port`: move `urlsplit` inside the existing `try/except ValueError`.
- `_url_host`: wrap the split/hostname access in the same guard.
- Downstream behavior unchanged: missing host/port already skip with
  reasons (`Could not parse …`, guarded TCP checks).

## Non-goals

- No change to check_studio_api/check_mcp_endpoint logic beyond what
  the `None` contract already handles.
- No per-check exception isolation in `run_doctor` (broader design;
  helpers becoming total removes this crash class at its source).
- Round 81's probes.py fix is the studio-api sibling — distinct file.

## Reuse

- The helpers' own existing `except ValueError: return None` idiom in
  `_url_port`, extended to cover the split.
- Existing doctor tests (offline report shape) extended with
  malformed-URL pins.
- Screened rounds 1–97 by diff: Round 79 touched `_redact` in this file;
  Round 81 fixed the studio-api probe twin — doctor helpers untouched.
