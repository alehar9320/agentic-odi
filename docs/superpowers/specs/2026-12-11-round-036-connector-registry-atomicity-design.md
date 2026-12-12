# Round 36 — connector registry loses concurrent updates and can be bricked by a crash mid-write

## The flaw

`ConnectorRegistry` (`packages/connectors/src/agentic_odi_connectors/registry.py`)
persists every connector configuration to one shared JSON file
(`connectors.json`), written by two first-party processes by design: the
CLI and the Studio sidecar (`apps/studio-api/.../studio/connectors.py`
names the CLI/sidecar sharing explicitly). Two defects compound:

1. **Lost updates.** `add`/`delete` are load-modify-save with no locking
   (`registry.py:42-49, 76-81` on main). Two processes (or threads) that
   load the same state and then save interleave last-writer-wins: the
   first registration silently vanishes. Verified first-hand by
   interleaving two registries' load/save: final registry `['from-B']`,
   `from-A` lost with no error anywhere.
2. **Corruptible in-place writes.** `_save` opens the live file with
   `"w"` (truncating it immediately) and streams JSON into it. A crash,
   kill, or power loss mid-write leaves unparseable JSON; every subsequent
   registry operation then raises a raw `json.JSONDecodeError`, bricking
   connector management until manual file surgery. Verified: truncated
   file → `JSONDecodeError: Expecting ',' delimiter` on `list_all()`.

## Root cause

The registry was written as a single-process convenience store: `add`
does load-check-append-save assuming it is the only writer, and `_save`
treats the destination file as scratch space rather than the only copy of
the user's connector configuration (URLs, tool arguments — sometimes
credentials). Both assumptions are false in the shipped topology (CLI +
sidecar share the file; processes get killed). The codebase already knows
the correct pattern — the secret store (`studio/secrets.py`) writes a
unique temp file and `os.replace`s it, explicitly so "a partial write can
never be mistaken for the store", and the settings store does the same —
but the registry never adopted it.

## Why it matters

Silent loss of user connector configuration (registrations the user made,
gone without error) and a single-file store that one unlucky kill corrupts
permanently, in a path two shipped processes share concurrently. This is
the exact failure pair (concurrency + crash atomicity) the secret store's
comments already call out by name for the same topology.

## Decision

Adopt the secret store's proven pattern, plus an advisory lock around the
read-modify-write:

1. **Atomic `_save`**: serialize to a unique temp file in the same
   directory (`tempfile.mkstemp`, prefix derived from the destination
   name), `os.replace` it over the destination only after the write
   completes, flush/fsync before replace, and unlink the temp on any
   failure. A crash mid-write leaves the previous complete file intact;
   readers (lock-free) always see a complete old or complete new file.
   Temp files are 0o600 (mkstemp default, matching the secret store) —
   connector settings can carry credentials, and all legitimate readers
   are same-user processes.
2. **Advisory lock for mutations**: `add`/`delete` hold an exclusive lock
   on a `<path>.lock` sibling for the whole load-check-modify-save cycle
   (`fcntl.flock` on POSIX, `msvcrt.locking` on Windows — stdlib only, no
   new dependency). The lock file is not unlinked after use (unlinking a
   live lock file breaks mutual exclusion for the next opener). Reads stay
   lock-free, safe because replaces are atomic.
3. Duplicate/unknown-kind/not-found semantics and error types are
   unchanged; the lock only serializes the existing critical sections.

Already-truncated files from a pre-fix crash are not auto-repaired
(`_load` still surfaces the JSON error) — resurrecting partial user config
automatically would risk inventing data; the fix makes new corruption
impossible rather than guessing at old repairs.

## Non-goals

- No file-format change (`{"connectors": [...]}` stays), no new registry
  API, no cross-machine/network filesystem guarantees beyond advisory
  locking on the local filesystem the CLI and sidecar share.
- No change to connector kinds, validation order (kind check before load),
  or error types/messages.
- No lock for reads (atomic replace makes them safe without one).

## Reuse

- `studio/secrets.py`'s unique-temp + `os.replace` + cleanup-on-failure
  pattern (same codebase, same shared-file topology, explicitly documented
  predecessor).
- `studio/settings.py`'s temp-then-replace saving as a second in-tree
  precedent.
- Stdlib `fcntl`/`msvcrt` advisory locking — no new dependency (the
  updater's `O_EXCL` fail-fast lock in `cli/update.py` is for a different
  semantic: refusing concurrent updates vs serializing short mutations).
- Existing registry tests (`test_registry.py`, `test_catalog.py`) as pins.
- Provenance: n/a — pattern adopted from sibling modules in this repo.
