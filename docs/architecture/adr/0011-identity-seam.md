# 0011 — Every local record carries a workspace and an author now

- **Status:** proposed
- **Date:** 2026-11-25

## Context

The browser-first Studio writes jobs, steps, outcomes, evidence, observations
and conversations straight into IndexedDB. Those records have no owner: no
`workspace_id`, no author, and `authHeaders()` was hard-wired to the sidecar
token. Adding accounts later would therefore mean migrating every record and
touching every call site.

## Decision

`apps/studio/src/bff/auth/session.ts` defines an `AuthSession` seam:

- `workspaceId()` — a stable id per browser profile, stored under
  `studio.workspace.id` (the same profile-scoped home as `studio.displayName`).
- `actor()` — the person making the change. Today one `local` actor whose
  display name comes from settings, defaulting to `You`.
- `headers(target)` — the credential a call carries. `sidecar` returns the
  per-install bearer token; `remote` returns nothing.

`LocalAnonymousSession` is the only implementation. `authHeaders()` in
`studioApi.ts` delegates to `session.headers("sidecar")`, so it is unchanged in
behaviour and now has one place to change.

`LocalDataService` and `LocalMemoryService` stamp `workspace_id`, `created_by`
and `updated_by` on every create, and only `updated_by` on every edit. A record
written before the seam is stamped by `runIdentityBackfill`, which runs on the
open connection after migration 6 commits (a read-then-write cannot await
inside the upgrade transaction).

The fields are optional on the storage types: a row imported from an older
export legitimately lacks them until the backfill or the next write.

The backfill is **resumable, not one-shot**. It stamps one store per
transaction and writes an `identity_backfill` row into `meta` naming each store
only after that store's writes have landed, and `open()` calls it on every
open. A run that dies partway therefore leaves a marker with the stores it
finished, and the next open completes the rest. Gating it on `oldVersion < 6`
would lose that: migration 6 commits before any stamping starts, so the second
open sees a current schema, runs no upgrade, and the unfinished stores keep no
owner forever. A marker written for a different `DB_VERSION` is treated as
absent, so a later schema change re-runs the backfill rather than trusting
progress it cannot vouch for.

## Alternatives considered

- **Wait for accounts and migrate then.** Rejected: the migration cost grows with
  every record written between now and then, and it would touch every call site
  at once instead of one seam.
- **Make the fields required on the storage types.** Rejected: an import of an
  older export legitimately lacks them, so the types would lie; the backfill and
  every new write set them, and the tests pin that.
- **Stamp inside the upgrade transaction.** Rejected: IndexedDB deactivates a
  versionchange transaction across an `await`, so a read-then-write backfill
  there throws `InvalidStateError`; it runs on the open connection instead.

## Consequences

- Exports carry who made each change, and the data is ready to move into an
  account without a migration.
- The backfill self-heals: a wipe or an import clears `meta` with the rest of
  the workspace (`clearAll`), so the marker goes too and the next open stamps
  the rows that returned. Records that already carry an owner keep it, so
  re-running never overwrites a real workspace or author.
- Adding OIDC later is a second `AuthSession` implementation plus a
  `RemoteSyncTarget`, not a schema change.
- No server-side authorization exists yet; a `workspace_id` on a record is a
  label, not an access control.
