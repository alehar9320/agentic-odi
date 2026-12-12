# Round 10 design: token issuance must converge under concurrent first launches

**Status:** approved by the round directive (next queued flaw from the
Round 1 audit). Fresh branch from `origin/main`; PRs #1448–#1459 screened.

## Screening

Rounds 1–9: core trust/strategy, MCP gate (`_http_app` in `mcp_server.py`),
studio chat, CLI token/updater, REST connector, marketplace, sentinel
fill, config echo. Round 10 touches the token *issuers* —
`studio/paths.py:issue_token` (untouched by all prior rounds) and
`mcp_server.py:_studio_token` (round 4 changed `main()`/`_http_app` in the
same file, not the issuer).

## The flaw

Both issuers follow check-then-truncate:

- `studio/paths.py:69-92`: if the file exists and is non-empty, tighten and
  return it; otherwise generate a token, `mkdir`, then
  `os.open(O_WRONLY|O_CREAT|O_TRUNC, 0o600)` and write.
- `mcp_server.py:136-162`: the identical shape with `os.urandom(24).hex()`.

Two processes starting concurrently on a fresh install (sidecar + MCP
server, or two sidecars) can both observe "absent", both generate
*different* tokens, and both truncate-write. Last writer wins the file;
the other process keeps its own token in memory (`app.py:361` captures the
token once at `create_app`; round 4's `_http_app()` does the same). The
canvas/chat clients reload the file token per call (`mcp_data._client`),
so the split-brain surfaces as legitimate local processes 401-ing each
other until restart. The documented launcher is sequential (2s sleep —
round 4), which masks but does not remove the race for manual concurrent
starts.

Reproduced deterministically on `origin/main` for both issuers: pre-create
the empty file a winner creates before writing, delay the loser's token
generation, let the winner write `winner-token`, then the loser
truncate-writes its own — the winner's token is clobbered and the two
holders diverge.

Refutation checked: "first launch is sequential in `dev.py`" — true for
that launcher, but the token file's contract (`paths.py:3-5`) is that
"every local process shares the same key for one install", and nothing
enforces single-launch. Creation-vs-existence must be atomic at the
filesystem level, which `O_EXCL` provides.

## Decision

**Create-exclusive, then converge on the winner.** Both issuers get the
same algorithm (they are established mirrors — apps may not import each
other, `mcp_server.py:115-118`):

1. Fast path unchanged: existing non-empty file → tighten, return verbatim.
2. Generate a candidate token, `mkdir` the parent (exist-ok), then
   `os.open(O_WRONLY|O_CREAT|O_EXCL, 0o600)`.
3. On `FileExistsError` (lost the race): poll-read the file for a bounded
   window (~0.5s; the winner's single write lands microseconds after its
   create) and return the winner's token, tightened. If the file stays
   empty past the window it is an abandoned create from a crashed issuer:
   re-check emptiness, unlink, and retry the whole attempt (bounded
   attempts, then `RuntimeError` — fail loud at boot rather than diverge).
4. Winner path unchanged: write via the opened fd, unlink partial file on
   write failure (existing behaviour), tighten as today.

No new dependency, no lock file, no cross-process protocol beyond the
filesystem the token already lives on. `load_token` is unchanged (a
created-but-unwritten read returns `None`; callers that need a token call
the issuer).

## Reuses

```text
Reuses: both issuers' existing fast paths, modes (0600/0700), tighten helpers, and partial-write cleanup; the mirror convention between studio/paths.py and mcp_server.py
Near-duplicates considered: a single core-owned issuer (agentic_odi_core) — the queued core-unification candidate; this round fixes both mirrors identically and leaves unification as its own round, since mcp-server/studio-api/cli each restate the path today and migrating all three is a larger change
New code and why: bounded converge/retry loop in each issuer — no existing helper provides create-exclusive semantics
Provenance: n/a — nothing copied
```

## Non-goals

- Core-unified token path/load/issue helper (single source of truth):
  recorded follow-up candidate; this round keeps the established mirrors.
- Changing token format, file location, modes, or `load_token` semantics.
- File locking (`flock`) — `O_EXCL` create is the atomic primitive needed;
  stale-lock cleanup would be new failure surface.

## Verification

Red-first deterministic interleave tests in both issuers' test files
(delayed generation + winner writes mid-race → issuer converges on the
winner's token, file unchanged), abandoned-empty-file recovery, then
touched suites, `verify.py --changed`, and `--default` with honest
reporting (local Studio typecheck remains environmentally blocked).
