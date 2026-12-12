# Round 124 — non-object secrets file crashes model-key endpoints with raw `AttributeError`/`TypeError`

## The flaw

`_read` (`apps/studio-api/.../studio/secrets.py:44-51`) returns
`json.loads(...) or {}` with no shape check. Truthy non-dict JSON (a list, a
string, a number — a truncated, hand-edited, or restored
`studio-secrets.json`) flows straight into the callers. Verified first-hand
on `origin/main`:

```
store = '["not","a","dict"]'  -> load_model_key()/model_key_status(): AttributeError 'list' object has no attribute 'get'
                                set_model_key(): TypeError list indices must be integers or slices, not str
store = '"just a string"'     -> AttributeError/TypeError (str)
store = '42'                  -> AttributeError/TypeError (int)
store = 'null'                -> silently treated as {} (load None, set overwrites)
```

Every model-key read/write endpoint 500s with an unhandled traceback on such
a file, instead of the module's documented fail-closed behavior ("A store
that cannot be written fails closed: the caller sees an error"). The
sibling settings store already guards exactly this
(`studio/settings.py` `_read`: `parsed if isinstance(parsed, dict) else {}`);
the secrets store — the one holding credentials — does not. All router call
sites already catch `SecretStoreError` (router.py:306, 319, 343, 604, 1794,
1824), so the typed error has a designed landing place; the raw
`AttributeError`/`TypeError` bypass it entirely.

Screening: `secrets.py` is touched by zero of 123 prior round branches
(diff-screened). No prior round changed `_read`'s shape handling.

## Root cause

`json.loads(...) or {}` conflates three different things — valid object,
absent/falsy content, and wrong-shaped content — into one return value.
The `or {}` rescues falsy non-objects (`null`, `0`, `""`) into a silent
empty store while truthy non-objects pass through unchecked and crash the
first `.get()` or item assignment downstream.

## Decision

Enforce the store's shape at the read seam, in the module's existing
fail-closed idiom:

- `_read` parses the file, then requires `isinstance(parsed, dict)`;
  anything else raises `SecretStoreError("The secret store could not be
  read.")` — the exact signal already raised for unparseable JSON, and the
  exact exception every router call site already translates (status routes
  report not-configured/500 per their existing branches; the write route
  fails closed).
- A `null`/scalar/list store is corrupt by definition (the writer only ever
  writes objects), so it fails closed rather than being silently treated
  as empty — matching how invalid JSON already behaves today. A *missing*
  file still reads as `{}` (no key set), unchanged.

## Atomic steps

1. RED pins in `apps/studio-api/tests/test_studio_secrets.py`: parametrized
   non-object payloads (list, string, number, null) → `load_model_key`,
   `model_key_status`, and `set_model_key` all raise `SecretStoreError`;
   route-level pin that GET/PUT model-key return 500 (fail closed, no
   traceback leak). Existing pins (valid round-trip, non-dict *entry*
   ignored, unwritable/unreadable fail-closed) stay green.
2. Shape-check the parsed JSON in `_read` as above.
3. Run secrets suite + `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The sibling settings store's `isinstance(parsed, dict)` idiom, adapted to
this module's fail-closed `SecretStoreError` contract instead of its
return-empty one. No new exception type, no new dependency.
