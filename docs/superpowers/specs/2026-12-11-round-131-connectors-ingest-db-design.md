# Round 131 — `odi connectors ingest` (default propose mode) ignores `--db`/backend, writes to the wrong store

## The flaw

The propose branch of `ingest_connector`
(`apps/cli/src/agentic_odi_cli/connectors.py:544-579`) constructs its own
repository with no arguments — `repo = build_repository()` (line 548) —
bypassing both the global `--db` flag (`context.config().db_path`) and the
backend seam (`--backend mcp` users get a direct local write instead of an
MCP tool call). The sibling `--apply` branch (lines 519-543) goes through
`run_tool("add_evidence", …)` and honours both. Verified first-hand on
`origin/main` (job created in the `--db` store, `AGENTIC_ODI_DB` pointing at
a different env store, fake connector returning one complaint record):

```
ingest --db flag.db connectors ingest --name gong --job-id <flag-job>   (propose is default)
  -> exit 1, JobNotFoundError: job not found: <flag-job>
  -> flag.db evidence: []        env.db evidence: []
```

The propose branch opens the env/default store, where the flag-selected job
does not exist, so `add_evidence` rejects the linkage and the whole ingest
dies after the sink append and batch dump. When the job happens to exist in
the env store too (the scout's repro), the evidence and proposal silently
land in the env store instead of the selected one. Either way the default
path of a data-ingestion command reads/writes a different database than
every other command the user ran with the same flags — records appear
missing from the project store and the default store is polluted.

Screening: `connectors.py` (CLI) is touched by zero of 130 prior round
branches (diff-screened; the only `build_repository(`-adjacent rounds are
the R126 `data export` fix in `data.py` and R032 backend fallback scoping,
neither touching this branch).

## Root cause

Propose mode was left on a direct-repository construction from before the
backend seam existed. `--apply` was migrated to `run_tool` (backend- and
flag-aware); `--propose` kept its own `ODIService(build_repository())`, so
store selection depends on which mode flag the user happened to pass —
exactly the inconsistency the backend seam was built to eliminate.

## Decision

Route propose mode through the same seam as apply mode, with no other
behavior change:

- For each draft: `run_tool("add_evidence", {…same draft fields as the
  apply branch…})`, then `run_tool("propose_outcome", {"evidence_id":
  evidence["id"]})` — the contract tool (backend handler
  `LocalBackend._propose_outcome` and the MCP `propose_outcome` tool both
  wrap `propose_outcome_from_evidence`).
- Render the returned proposal dict with the existing
  `render_saved("created", proposal, …, noun="Proposal")` call; the tool
  result carries the same `id` the manual dict rendered.
- Delete the branch-local `ODIService`/`build_repository` construction.

Store/backend resolution is then uniform across modes and commands:
`--db`, `AGENTIC_ODI_DB`, and `--backend mcp` all take effect in propose
mode exactly as in apply mode.

Scope note: per-draft failure handling in this loop (a non-candidate draft
aborting the batch after the sink append) is a separate observed flaw in
the same loop, left for its own round to keep this diff atomic; this round
changes only where the writes go.

## Atomic steps

1. RED pin in `apps/cli/tests/test_connectors_cli.py`: env store configured
   via `AGENTIC_ODI_DB`, job created only in the `--db` flag store, fake
   connector returning one complaint record; default-propose ingest with
   `--db <flag>` → exit 0, "Proposal created" rendered, evidence listed
   from the flag store, env store evidence empty. Confirm it fails first
   (wrong-store `JobNotFoundError`).
2. GREEN in `connectors.py`: replace the propose branch's direct
   repository/service construction with the two `run_tool` calls above.
3. Run connectors CLI suites + `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The apply branch's `run_tool("add_evidence", …)` payload construction in
the same function and the existing `propose_outcome` contract tool. No new
seam, no new dependency.
