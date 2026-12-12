# Round 132 — device-ID issuance race: concurrent first launches mint split-brain device identities

## The flaw

`resolve_device_id`
(`packages/core/src/agentic_odi_core/events.py`, `resolve_device_id`)
issues the per-install device id by check-then-truncate with no
exclusivity: read the file (missing → empty), generate a UUID, `write_text`
it, chmod. Every caller that reads an absent/empty file before another
writer lands mints its **own** id, and readers during another writer's
truncate also see empty and mint their own. Verified first-hand on
`origin/main` (20 threads released by a barrier, three trials):

```
trial 0: distinct=19 file=8da35fa5 matching_file=1/20
trial 1: distinct=14 file=0b7fdc52 matching_file=1/20
trial 2: distinct=16 file=7ad711f5 matching_file=1/20
```

First-launch concurrency is the normal case, not an edge: Studio spawns the
sidecar and the MCP server and the user may run the CLI simultaneously, each
in its own process. Every race loser keeps a phantom device ID for its
whole lifetime while the file holds someone else's — events from one
install are attributed to many devices, defeating the identity/dedup
assumptions downstream (`sync_state`, funnel attribution, diagnostics).

Screening: `events.py` is touched by zero of 131 prior round branches
(diff-screened for `resolve_device_id` changes — none). The studio token
rounds (R010/R011) hardened a different file's issuance, not this function.

## Root cause

Creation is not atomic. The read-check-write sequence has no mutual
exclusion between independent processes: `write_text` truncates/creates
unconditionally, so N concurrent first-launchers produce N candidate IDs
and the last writer wins the file while every caller keeps its own return
value. There is also no recovery path for the dual case — a file left empty
by an issuer that crashed between create and write is treated exactly like
a missing file by every subsequent caller, forever re-racing.

## Decision

Make creation exclusive, with losers converging on the winner's ID — the
same create-exclusive idiom the CLI updater's lock already uses
(`os.open(O_CREAT|O_EXCL|O_WRONLY)`, update.py `_acquire_lock`):

- Fast paths unchanged: `AGENTIC_ODI_DEVICE_ID` env override, and an
  existing non-empty file, return exactly as today.
- Creation: `os.open(device_path, O_CREAT|O_EXCL|O_WRONLY, 0o600)`; the
  single winner writes its id in one `os.write`, closes, tightens mode
  (best-effort), and returns it.
- `FileExistsError` losers poll-read the file briefly (the winner writes
  immediately after creating): the first non-empty content is returned.
- A file still empty after the poll window is a crashed issuer's husk:
  unlink it (best-effort) and retry the exclusive create, bounded attempts;
  after the bound, return whatever content landed or raise `OSError`.
  The poll window (100 ms of 2 ms reads) is orders of magnitude wider than
  the create→write gap, so reclaiming a live winner's file is not a
  practical outcome.
- Owner-only mode is preserved (open mode `0o600` plus the existing
  best-effort tighten), and the hex-32 random format is unchanged.

## Atomic steps

1. RED pins in `packages/core/tests/test_events.py`: 20 barrier-released
   threads converge on one id equal to the file content; a pre-existing
   empty file is recovered (id minted, persisted, reused). Confirm the
   concurrency pin fails first (split-brain ids).
2. GREEN in `events.py`: exclusive-create issuance with poll-and-reclaim
   loser path in `resolve_device_id` (add `time`/`suppress` imports).
3. Run events suite + `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The updater lock's established `O_CREAT|O_EXCL` create-exclusive idiom
(`agentic_odi_cli/update.py` `_acquire_lock`), adapted from lock possession
to identity convergence. No new dependency.
