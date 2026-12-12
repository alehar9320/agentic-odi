# Round 32 — `--backend auto` falls back to MCP on domain errors (wrong store), and misses real lock errors

## The flaw

`AutoBackend` (`apps/cli/src/agentic_odi_cli/backend.py`) is documented as
"prefer the local store, and reach for the MCP server **if it fails**" —
specifically its docstring intent: a *locked or unreachable* local store
must not make every command fail when an MCP server is running. The
implementation defeats both halves of that intent:

1. **It falls back on domain errors.** `LocalBackend.call` flattens every
   failure — pydantic `ValidationError`, domain `OdiError` (not-found,
   validation refusals), and handlers' own `BackendError`s such as
   `job_not_found(...)` — into one undifferentiated `BackendError` string.
   `AutoBackend.call` catches `(BackendError, NotImplementedError)`
   indiscriminately and **replays the identical tool+args against MCP**.
   Verified first-hand: with local store A empty, `get_job` for an id that
   exists only in store B returns B's row (and announces "Local store
   unavailable"); `add_outcome` against a B-only job creates the outcome in
   B while A stays empty. Any not-found/validation refusal in the
   configured `--db` silently reads/writes a *different store*; multi-call
   commands can split across stores, and a retry after a partial local
   commit can duplicate remotely.
2. **It miss­es the failures it exists for.** A genuinely locked local
   SQLite store raises raw `sqlite3.OperationalError`, which neither
   `LocalBackend.call` (no such except clause) nor `AutoBackend.call`
   (catches only `BackendError`/`NotImplementedError`) handles — verified
   first-hand: `OperationalError: database is locked` propagates as a raw
   traceback instead of the intended MCP fallback.

## Root cause

One error type (`BackendError`) is used for three semantically different
signals — "the local store answered: domain refusal", "the local store
could not be reached", and "the remote server could not be reached" — and
the fallback predicate is written against that merged type. Flattening at
the `LocalBackend.call` boundary destroys exactly the information
`AutoBackend` needs to decide, and the one error class that signals true
unavailability (`sqlite3.OperationalError`/"database is locked", plus
unopenable-store `StoreError`s from `IntentStore`) was never mapped into
the backend's vocabulary at all. The existing fallback test even encodes
the confusion: it simulates a locked store by raising a generic
`BackendError("local store is locked")`.

## Why it matters

Store identity is the CLI's core promise (`--db` selects *the* workspace).
Silently answering from a different store on not-found/validation is data
corruption by misdirection: reads return another workspace's rows, writes
land in the wrong database, and split-brain command sequences produce
state no single store can explain. Inverted, the locked-store case — the
one scenario auto mode exists for — crashes with a traceback. Both
directions violate the documented intent in `AutoBackend`'s own docstring.

## Decision

Give unavailability its own type and make fallback predicate on it alone:

1. **New `StoreUnavailableError(BackendError)`** in `backend.py` — a
   subclass, so every existing `except BackendError` handler (CLI error
   rendering, tests) keeps working unchanged.
2. **`LocalBackend.call` maps store-reachability failures to it:**
   - `sqlite3.OperationalError` (locked/busy during a call) and `OSError`
     (unopenable/unwritable path surfaces during lazy service init inside
     the handler call) → `StoreUnavailableError`;
   - `StoreError` (IntentStore's unopenable-store refusal) →
     `StoreUnavailableError`;
   - `StoreCorrupt` **stays a plain `BackendError`** (domain verdict: the
     file is damaged; silently using another store would mask corruption —
     same reasoning as round 25's wire-code split);
   - pydantic/domain errors and handlers' own `BackendError`s (not-found,
     validation) stay plain `BackendError`, exactly as today.
3. **`AutoBackend.call` falls back only on `(StoreUnavailableError,
   NotImplementedError)`** (unknown local tool), never on plain
   `BackendError`. Its announce-once behavior and "raise local error from
   MCP error" behavior are unchanged.
4. Update the existing fallback test to raise `StoreUnavailableError`
   (the type a locked store now actually produces through `LocalBackend`).

MCP-side failures are untouched: `MCPBackend` already raises plain
`BackendError` for unreachable servers, which surfaces to the user as
today when both stores are unavailable.

## Non-goals

- No change to `LocalBackend`'s user-facing error messages for domain
  failures (same strings; only the unavailable mapping is new).
- No retry/backoff around locked stores beyond the existing busy timeout;
  fallback is the remedy, as designed.
- No change to `--backend local`/`mcp` selection or env resolution.
- Corrupt-store handling beyond the type split above (recovery UX belongs
  to the boot-integrity surfaces, rounds 25 lineage).

## Reuse

- `BackendError`'s existing message/suggestion shape — the subclass
  inherits it, so CLI rendering is unchanged.
- `IntentStore`'s existing `StoreError` ("could not be opened for writing")
  mapping for unopenable stores, and sqlite3's `OperationalError` for
  locked-at-call-time; both already exist in the stack below.
- `AutoBackend`'s announce-once + raise-local-from-MCP structure, narrowed
  predicate only.
- Existing backend test fakes (`monkeypatch` on `_local.call`/`_mcp.call`)
  in `test_backend.py`.
- No new dependency; provenance n/a.
