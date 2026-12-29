# Round 55 — corpus generator has no `--out` guard: silently injects generated records into any existing store

## The flaw

`scripts/gen_corpus.py` writes the deterministic reference corpus
(`build_corpus`) into whatever SQLite path `--out` names, via
`SQLiteRepository(args.out)` and unconditional `add_job/add_step/
add_outcome/add_evidence` loops. There is no check that the target is
fresh. Pointed at an existing workspace store — a one-token typo
(`--out ~/.agentic-odi/odi.db` instead of a scratch path) — it silently
injects the generated jobs/outcomes/evidence into the person's real
store, mixing fabricated corpus data into their workspace with no
warning and no undo short of manual surgery.

Verified first-hand on `origin/main` (40aa5cdd9) against a temp store
seeded with one real user job: one generator run (`--jobs 2
--outcomes 4`) left the store holding `['real-job', 'JOB-0000',
'JOB-0001']` plus corpus steps/outcomes/evidence, exit 0, cheerful
"Wrote … to {path}" output. Re-running against its own output appends
again (duplicate events replay-overwritten by id, but the file grows
and any partial first run compounds).

Screened: no round 1–54 branch touched `scripts/gen_corpus.py`
(round 39 added the analogous guard to the *website* builder's `--out`;
this script never got one).

## Root cause

The generator was written as a developer convenience for scratch paths
(`/tmp/corpus.db` in its own usage examples) and inherited the
repository's append-friendly open semantics: `SQLiteRepository(path)`
opens-or-creates transparently, so "new store" and "my live workspace"
are indistinguishable to the caller. No freshness predicate exists
anywhere in the write path — the same missing-guard shape as round 39's
website `--out`, in a script whose output is *data injection* rather
than files, making the accident harder to detect and undo.

## Why it matters

Fabricated corpus records in a real workspace corrupt every downstream
derivation (landscape, segments, scores) and the user's trust in their
own data — the exact harm the demo corpus's `origin="demo"` labelling
(round 33) exists to prevent, here bypassed by pointing the generator
at the wrong file. The guard cost is one stat + event check; the
cleanup cost is manual store surgery.

## Decision

Refuse non-fresh targets; explicit `--force` overrides:

1. **Freshness guard in `main()`**: before writing, if `--out` exists
   and is non-empty, open it with SQLite's read-only URI mode
   (`file:...?mode=ro`) and check directly whether an `events` table
   exists and holds any row (any prior repository write, corpus or
   user), refusing if the file cannot be read as SQLite. If any event
   exists (or the file is unreadable as a store) and `--force` was not
   passed, refuse: `SystemExit` naming the path and the remedy (choose
   a fresh `--out`, or pass `--force` to intentionally regenerate into
   it). A zero-byte placeholder file counts as fresh (SQLite treats it
   as a new database); a missing path is fresh as today.
2. **`--force` flag**: documented override for intentional regeneration
   into an existing store (e.g. rebuilding a scratch corpus DB). With
   `--force`, behavior is exactly today's.
3. The guard runs before `build_corpus` writes anything and before
   `SQLiteRepository` / `IntentStore` is opened, so a refusal never
   creates tables, checkpoints WAL headers, or runs legacy outcome
   backfills — leaving the target byte-identical.

Per-record append atomicity (a crash mid-loop leaving a partial corpus
in a *fresh* store) is unchanged and out of scope: the partial file is
then non-empty, so the next run refuses without `--force` — fail-safe
direction (no silent compounding), manual deletion recovers.

## Non-goals

- No change to corpus content, counts, digest, or generation parameters.
- No transactionality across the per-record appends (fresh-store partial
  writes remain possible on crash; the guard prevents compounding).
- No change to `build_corpus` itself or repository open semantics.

## Reuse

- Round 39's website `--out` guard principle (refuse dangerous/unmarked
  targets; message names the remedy) adapted from directory trees to
  store freshness — same script-tooling family, same refusal shape.
- The `mode=ro` SQLite URI probe pattern from
  `apps/cli/src/agentic_odi_cli/doctor.py` — avoids opening
  `SQLiteRepository` / `IntentStore` (which run schema migrations and
  legacy backfills on open) so a refused probe stays strictly read-only.
- Existing gen-corpus invocation patterns (`--out` required) retained;
  `--force` is additive.
- No new dependency; provenance n/a.
