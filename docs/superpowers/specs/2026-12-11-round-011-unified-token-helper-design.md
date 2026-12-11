# Round 11 design: one token helper in core, three facades removed

**Status:** approved by the round directive (next queued flaw from the
Round 1 audit). Fresh branch from `origin/main`; PRs #1448–#1461 screened.

## Screening

Rounds 1–10: core trust/strategy, MCP gate, studio chat, CLI token/updater,
REST connector, marketplace, sentinel fill, config echo, token-issuance
race (round 10 changed both issuers in place). Round 11 is the
refactor-to-share those rounds deferred: it moves the (now identical)
issuance algorithm and path/load logic into `packages/core`, and reduces
`studio/paths.py`, `mcp_server.py` token helpers, and the CLI's token
reading to delegates. Files overlap rounds 4/10 by necessity — this is
the consolidation those rounds explicitly recorded as follow-up.

## The flaw (three diverged copies of one credential)

The per-install token file is written/read by three restated copies:

- `studio/paths.py` (`token_path/load_token/issue_token/_tighten`) —
  authoritative copy, `secrets.token_urlsafe(32)`.
- `mcp_server.py` (`_token_path/_configured_token/_studio_token/
  _tighten_token`, mirror comment at `:115-118`) —
  `os.urandom(24).hex()` generation, swallowed-chmod tightening.
- CLI: on `main` it sends no token at all (`backend.py` `_call_mcp` passes
  the bare URL); PR #1451's branch added a third restated path reader.

Divergence already observable: both token copies resolve
`~/.config/agentic-odi/studio-token` **ignoring `XDG_CONFIG_HOME`**, while
`profile_path` in the same `paths.py` module honours it via core
`config_dir()` (`settings.py:80-90`) — reproduced: with
`XDG_CONFIG_HOME=/tmp/xdg-demo`, `profile_path` lands under the XDG dir
and both token paths land in `~/.config`. `settings.py` also declares
"every `AGENTIC_ODI_*` variable is read in exactly one place" — except
`AGENTIC_ODI_STUDIO_TOKEN`, restated in three modules. Round 10 had to
implement the race fix twice (and round 4's CLI fix would make a third
path copy); the copies differ in generation format and chmod-error
handling, so the next fix drifts again.

Refutation checked: "apps may not import each other" — true, and the
reason mirrors exist — but all three apps already depend on
`packages/core` (architecture diagram), and core is where `config_dir()`
and env discipline already live. No new workspace edge is needed.

## Decision

**Single implementation in `agentic_odi_core.settings`**: `studio_token_path()`
(env override `AGENTIC_ODI_STUDIO_TOKEN`, else `config_dir()/studio-token`),
`load_studio_token() -> str | None` (tighten-on-read, chmod failures
swallowed — the MCP copy's forgiving semantics), and
`issue_studio_token() -> str` (the round‑10 create-exclusive algorithm,
`secrets.token_urlsafe(32)` generation, 0600/0700 modes). Constants
`STUDIO_TOKEN_ENV`, `TOKEN_FILE_MODE`, `TOKEN_DIR_MODE` live there too.

Facades keep their existing names/signatures so no caller changes:
`studio/paths.py` delegates (`token_path/load_token/issue_token`, modes
re-exported); `mcp_server.py` delegates (`_token_path/_studio_token/
_configured_token`, modes re-exported as `_TOKEN_*`); CLI
`backend._mcp_headers()` lazy-imports core's loader (backend deliberately
keeps core out of its top-level imports for `--version` lightness) and
`_call_mcp`/chat go through a shared `_mcp_transport()` as in PR #1451 —
but reading via core, not a fourth path copy.

Behaviour deltas, stated plainly:

- **XDG:** token path now follows `config_dir()` (identical when
  `XDG_CONFIG_HOME` is unset). An XDG-relocating install's existing token
  at `~/.config/...` is orphaned and a fresh convergent one is issued at
  the XDG path on next start; all processes move together because all
  delegate to the one resolver.
- **MCP-issued format:** new tokens are urlsafe-32 instead of hex-24 when
  the MCP server wins the create race; readers are format-agnostic
  (strip-and-compare), and previously issued tokens of either format
  remain valid.
- **Chmod failures** during tighten/read no longer propagate from the
  studio loader (previously unguarded `_tighten`); boot never fails on a
  refused chmod.

Merge sequencing vs PR #1451 (unmerged): whichever lands second rebases a
small conflict in `backend.py`/`mcp_server.py` token helpers — round 11's
core delegation supersedes round 4's local `_mcp_headers` copy and the
`_configured_token` removal. Noted in the PR body.

## Reuses

```text
Reuses: config_dir() XDG resolution and env discipline (packages/core settings.py), the round-10 create-exclusive algorithm now in both issuers, existing facade names/signatures at every call site
Near-duplicates considered: none left — that is the point; three restated copies collapse to one implementation plus thin delegates
New code and why: studio_token_path/load_studio_token/issue_studio_token in core settings.py (the single source); CLI transport helper promoted from PR #1451's design but reading via core
Provenance: n/a — nothing copied
```

## Non-goals

- Changing the gate (`main()`'s conditional on `main` is PR #1451's to
  remove; this round only changes where `_studio_token` gets its value).
- Migrating `llm_profile.json` or secrets-store paths (already
  `config_dir()`-based via `profile_path`).
- Removing facade names (`token_path`, `_token_path`, …) — callers/tests
  keep working; deletion can be a later cleanup once facades are unused.

## Verification

Red-first core tests (XDG path resolution, env override, load/tighten,
issue modes + convergence + abandoned-empty recovery), existing app
suites as regression pins (paths, MCP token, CLI backend), architecture
test (no new edges), then `verify.py --changed`/`--default` with honest
reporting (local Studio typecheck remains environmentally blocked).
