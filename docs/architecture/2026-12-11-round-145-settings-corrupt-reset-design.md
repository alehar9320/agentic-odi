# Round 145 — corrupt `studio.json` is silently read as empty settings, then overwritten — destroying salvageable config

## The flaw

`StudioSettings._read`
(`apps/studio-api/.../studio/settings.py:51-60`) conflates three distinct
states into `{}`: a *missing* file (legitimate first run), an *unreadable*
file (`OSError`), and a *corrupt or non-object* file (`ValueError` from
`json.loads`, or a parsed non-dict). `__init__` adopts that `{}` as the
in-memory values, and the next `update()` writes them back over the path —
permanently destroying whatever was salvageable. Verified first-hand on
`origin/main`:

```
studio.json = '{"base_url": "https://api.example.com/v1", "model": "m1",
                "mcp_url": "http://localhost:8000/mcp", BROKEN'   (torn write)
StudioSettings(path).redacted() -> all fields "" (no error)
.update({"model": "m2"}) -> file becomes exactly {"model": "m2"}
      (base_url/mcp_url unrecoverable; no error ever named the corrupt file)
A non-object file ('["not","a","dict"]') behaves identically.
```

A torn write (power loss mid-save — `_write` uses tmp+`replace`, so this
takes an odd truncation/manual edit/restore), a hand edit with a typo, or a
file written in a different shape is indistinguishable from first-run, and
the very next settings save — from any surface — silently ratifies the loss.
This is the same silent-reset class R124 closed for the secrets store
(non-object JSON now fails closed there); the settings store, holding the
endpoint/model/MCP configuration, never got the guard. The existing pin
`test_an_empty_file_is_not_a_crash` even encodes the conflation: it writes
unparseable text and asserts empty defaults.

Screening: `studio/settings.py` is touched by zero of 144 prior round
branches (diff-screened). Distinct from R124 (secrets store, crash-not-reset)
and from the queued profile.py non-object *crash* spare (CLI profile loader,
different file/mechanism).

## Root cause

`_read` treats every failure to produce a dict as "no settings yet". The
missing-file case is the only one that means that; corrupt and unreadable
cases mean "the user's saved configuration is damaged" — information the
current code discards at read time and then destroys at write time, because
`update()` unconditionally persists the in-memory dict back over the path
without ever re-checking that the on-disk file was parseable.

## Decision

Distinguish absent from corrupt at the read seam, fail closed at both
seams, mirroring the secrets store's R124 posture:

- **Missing or empty file → `{}`** (unchanged first-run behavior; a
  whitespace-only file likewise holds nothing salvageable).
- **Present, non-empty, unparseable or non-object file →
  `ConfigurationError` naming the path** (the core settings error type,
  whose contract is exactly "a named value could not be parsed"), raised by
  `_read` at construction — a corrupt store fails loud at boot instead of
  booting empty. Other `OSError`s (missing included) still read `{}`: an
  unwritable/blocked profile directory keeps its existing degradation
  contract (boot succeeds; writes fail loudly on the same path), so no
  salvageable bytes can be overwritten there either.
- **`update()` re-validates before writing:** it re-reads the on-disk file
  through the same guard first, so a file corrupted *after* construction
  (external edit, torn write by another process) is refused rather than
  overwritten — the salvageable bytes stay on disk for the user to repair.

The existing empty-file pin is narrowed to what it should always have
meant (a truly empty file is first-run, not a crash); corrupt content gets
its own fail-closed pins.

## Atomic steps

1. RED pins in `apps/studio-api/tests/test_studio_settings.py`: torn JSON
   with salvageable fields raises `ConfigurationError` naming the path at
   construction and the file bytes are untouched; non-object JSON likewise;
   `update()` after external corruption raises and leaves the corrupt bytes
   intact; missing/empty file still reads defaults. Confirm silent reset
   first.
2. GREEN in `studio/settings.py`: `_read` distinguishes
   missing/empty (`{}`) from corrupt/non-dict
   (`ConfigurationError` naming the path); `update()` re-validates via
   `_read()` before writing.
3. Run settings + secrets suites + `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

R124's fail-closed shape check for JSON stores and core
`ConfigurationError` as the named-configuration-error type. No new error
type, no new dependency.
