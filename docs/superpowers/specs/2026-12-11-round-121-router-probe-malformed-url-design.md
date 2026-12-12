# Round 121 — local-model probe crashes chat on a malformed endpoint URL instead of falling back

## The flaw

`LocalOpenAIEngine._probe` (`packages/core/src/agentic_odi_core/router.py:84-92`)
catches only `OSError`, but two of its three statements raise `ValueError`:
`urlparse(self.base_url)` raises on a malformed bracketed host, and
`parsed.port` raises on an out-of-range or non-numeric port. Verified
first-hand on `origin/main`:

```
LocalOpenAIEngine('http://localhost:99999/v1').is_available() -> RAISED ValueError: Port out of range 0-65535
LocalOpenAIEngine('http://localhost:abc/v1').is_available()   -> RAISED ValueError: Port could not be cast to integer value as 'abc'
LocalOpenAIEngine('http://[::1/v1').is_available()            -> RAISED ValueError: Invalid IPv6 URL
LocalOpenAIEngine('http://localhost:-1/v1').is_available()    -> RAISED ValueError: Port could not be cast...
```

`base_url` is a free-text settings field. Callers probe it unguarded — CLI
chat constructs the engine from config and calls `is_available()` to decide
the tier, and the Studio chat health gate does the same — so one typo'd port
kills the chat session/turn with a traceback instead of the documented
deterministic-tier fallback ("Never returns True by default" is the probe's
contract; a malformed URL is simply not available). The existing test pins
only the unreachable-but-well-formed case (`127.0.0.1:1`).

Screening: `router.py` is touched by zero of 120 prior round branches
(`git diff origin/main...<branch>` screened for `_probe`/`except OSError`
changes — none).

## Root cause

Exception-type mismatch at the probe seam: the code enumerates the failures
of the socket operation (`OSError`) but not of URL parsing, which lives in
the same `try` and fails with `ValueError` — a separate hierarchy the
`except` never sees. The availability contract ("probe, fall back if not
available") is only honored for failures that happen to be `OSError`.

## Decision

Widen the probe's catch to the failures its own body can raise:

- `except (OSError, ValueError): return False` in `_probe`, so any
  malformed endpoint — bad port, bad bracketed host, unresolvable name,
  refused connection — reads uniformly as "unavailable" and the tier
  fallback proceeds.
- Well-formed reachable endpoints still probe `True`; well-formed
  unreachable ones still return `False` via `OSError`. Caching semantics
  unchanged (a malformed URL caches as unavailable for the TTL, like any
  other negative probe).

## Atomic steps

1. RED pins in `packages/core/tests/test_router.py`: parametrized malformed
   URLs (out-of-range port, non-numeric port, malformed IPv6, negative port)
   → `is_available() is False`, no raise. Existing unreachable/cache pins
   stay green.
2. Widen `_probe`'s `except` to `(OSError, ValueError)`.
3. Run router suite + `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The probe's existing "unavailable is a value, not an exception" contract and
its TTL cache. No new dependency.
