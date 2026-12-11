# Round 11 (core-unified token helper) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One implementation of the per-install token path/load/issue lives in `agentic_odi_core.settings`; `studio/paths.py`, `mcp_server.py`, and the CLI backend/chat delegate to it, and the token path honours `XDG_CONFIG_HOME` via the existing `config_dir()`.

**Architecture:** Add `studio_token_path()` / `load_studio_token()` / `issue_studio_token()` (+ modes/env constants) to core `settings.py` implementing the create-exclusive algorithm once; turn each app's copy into a thin delegate keeping its existing names; CLI gains `_mcp_headers()`/`_mcp_transport()` reading through core (lazy import, as PR #1451 designed but without its own path copy).

**Tech Stack:** Python 3.10+ stdlib, pytest (core + app suites), pydantic settings module conventions.

**Spec:** `docs/superpowers/specs/2026-12-11-round-011-unified-token-helper-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–9 hunks. Overlap with PR #1451 (unmerged) is expected in `backend.py`/`mcp_server.py` token helpers — note sequencing in the PR body.
- Reuse ladder rung 1 (refactor-to-share): the three copies collapse to core; no new dependency, no new workspace edge (all three apps already depend on core).
- TDD: core tests written first and watched failing (helpers do not exist yet).
- Sandbox disk nearly full / stale `node_modules`: targeted pytest evidence; report tier outcomes honestly.

## Review Focus

- `AGENTIC_ODI_STUDIO_TOKEN` set: every consumer resolves exactly that path (env wins over XDG/default in all three apps).
- `XDG_CONFIG_HOME` set, no env override: token path is `$XDG_CONFIG_HOME/agentic-odi/studio-token` in all three apps (today: `~/.config/...` — the divergence being fixed).
- Neither set: `~/.config/agentic-odi/studio-token` everywhere (unchanged default).
- Existing token file (either historical format): returned verbatim by load and by issue fast-path; tightened to 0600/0700; chmod refusal never raises.
- Concurrent issuance through mixed facades (studio issue + MCP issue): convergence (round‑10 algorithm, now single-sourced).
- CLI: token file present → `Authorization` header on the transport; absent/empty → no header (foreign/ungated servers unaffected).
- Architecture diagram unchanged and still true: `tests/test_architecture.py` green with no new edges.

---

### Task 1: Core token helpers in `settings.py`

**Files:**
- Modify: `packages/core/src/agentic_odi_core/settings.py` (constants + `studio_token_path`/`load_studio_token`/`issue_studio_token` + private read/await/tighten helpers)
- Create: `packages/core/tests/test_core_studio_token.py`

**Interfaces:**
- Consumes: `config_dir()` (same module), `_raw()` env discipline (same module).
- Produces: `STUDIO_TOKEN_ENV`, `TOKEN_FILE_MODE`, `TOKEN_DIR_MODE`, `studio_token_path() -> Path`, `load_studio_token() -> str | None`, `issue_studio_token() -> str`.

- [ ] **Step 1: Write the failing tests**

```python
def test_token_path_honours_xdg_config_home(monkeypatch, tmp_path) -> None:
    monkeypatch.delenv("AGENTIC_ODI_STUDIO_TOKEN", raising=False)
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    assert studio_token_path() == tmp_path / "agentic-odi" / "studio-token"

def test_token_path_env_override_wins(monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(tmp_path / "custom"))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    assert studio_token_path() == tmp_path / "custom"

def test_token_path_defaults_under_home(monkeypatch, tmp_path) -> None:
    monkeypatch.delenv("AGENTIC_ODI_STUDIO_TOKEN", raising=False)
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))
    assert studio_token_path() == tmp_path / ".config" / "agentic-odi" / "studio-token"
```

Plus load/issue behaviour ported from the app suites: load `None` when
absent; loose existing token tightened unrotated; issue writes 0600 under
permissive umask; idempotent; concurrent-issuer convergence (delayed
`secrets.token_urlsafe` interleave, mirrored from round 10);
abandoned-empty recovery; refused chmod does not raise.

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest packages/core/tests/test_core_studio_token.py -q`
Expected: FAIL — helpers do not exist yet (ImportError/AttributeError).

- [ ] **Step 3: Implement in `settings.py`**

`studio_token_path` via `_raw(STUDIO_TOKEN_ENV)` else
`config_dir() / "studio-token"`. Load: read+strip, `None` when
absent/empty, tighten guarded (swallow `OSError`). Issue: the round‑10
create-exclusive algorithm verbatim in structure (attempts=3, poll-read
50×10ms, unlink-if-still-empty retry, partial-write unlink, tighten
guarded, parent-chmod guarded), generation `secrets.token_urlsafe(32)`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest packages/core/tests/test_core_studio_token.py packages/core/tests/test_settings.py -q`
Expected: PASS (adjust filename if the settings suite is named differently).

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/agentic_odi_core/settings.py packages/core/tests/test_core_studio_token.py
git commit -m "feat(core): one unified per-install token helper in settings"
```

### Task 2: Delegate the studio-api and MCP facades

**Files:**
- Modify: `apps/studio-api/src/agentic_odi_studio_api/studio/paths.py` (delegate `token_path`/`load_token`/`issue_token`; re-export modes; drop local `_tighten` if unused elsewhere — grep first)
- Modify: `apps/mcp-server/src/agentic_odi_mcp_server/mcp_server.py` (`_token_path`, `_configured_token`, `_studio_token`, `_tighten_token` → delegates; keep `_TOKEN_FILE_MODE`/`_TOKEN_DIR_MODE`/`TOKEN_PATH_ENV` names as aliases)

**Interfaces:**
- Consumes: core helpers from Task 1.
- Produces: unchanged facade names/signatures; `main()`'s gate wiring on `main` unchanged (PR #1451 owns that).

- [ ] **Step 1: Run the existing facade suites first (regression pins)**

Run: `uv run pytest apps/studio-api/tests/test_studio_paths.py apps/mcp-server/tests/test_studio_token.py -q`
Expected: PASS today (9 tests) — these must stay green untouched, except
`test_token_path_falls_back_to_the_profile_directory` which now resolves
through `config_dir()` (identical result with XDG unset; the suite's
isolated envs set `AGENTIC_ODI_STUDIO_TOKEN`).

- [ ] **Step 2: Implement delegation**

`paths.py`: `token_path = studio_token_path`-style delegates (keep
function defs for docstrings), modes imported from core. `mcp_server.py`:
`_token_path` delegates; `_studio_token()` returns `issue_studio_token()`;
`_configured_token()` returns `load_studio_token() or ""`;
`_tighten_token` delegates to core's guarded tighten (keep name; grep
callers first). No behavioural change beyond Task 1's stated deltas
(XDG path, urlsafe generation, swallowed chmod).

- [ ] **Step 3: Run facade + full app suites**

Run: `uv run pytest apps/studio-api/tests/test_studio_paths.py apps/mcp-server/tests -q`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add apps/studio-api/src/agentic_odi_studio_api/studio/paths.py apps/mcp-server/src/agentic_odi_mcp_server/mcp_server.py
git commit -m "refactor(apps): delegate token path/load/issue to core"
```

### Task 3: CLI presents the token through core

**Files:**
- Modify: `apps/cli/src/agentic_odi_cli/backend.py` (`_mcp_headers()` via lazy core import, `_mcp_transport()`, `_call_mcp` transport), `apps/cli/src/agentic_odi_cli/chat.py` (`_try_connect_mcp` + reconnect via `_mcp_transport`)
- Test: `apps/cli/tests/test_backend_edges.py` (token-present/absent transport tests, mirroring PR #1451's but through core)

**Interfaces:**
- Consumes: `agentic_odi_core.settings.load_studio_token` (lazy import inside the helper — backend keeps core out of top-level imports).
- Produces: `_mcp_headers() -> dict[str, str] | None`, `_mcp_transport(url) -> StreamableHttpTransport`; `_call_mcp` behaviour otherwise unchanged.

- [ ] **Step 1: Write the failing tests**

Token file (env → tmp with `tok123`): fake `fastmcp.Client` captures a
transport whose `headers == {"Authorization": "Bearer tok123"}`; absent
file → no `Authorization` header. (Uses the real `StreamableHttpTransport`
construction, as in PR #1451's tests.)

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest apps/cli/tests/test_backend_edges.py -q -k token`
Expected: FAIL — no such helper/tests on `main` yet.

- [ ] **Step 3: Implement**

Add the two helpers to `backend.py` (lazy core + fastmcp imports), switch
`_call_mcp` to `Client(_mcp_transport(mcp_url), ...)`, and route
`chat.py` connect/reconnect through `_mcp_transport` (reconnect reuses the
client `_try_connect_mcp` already built).

- [ ] **Step 4: Run tests, commit**

Run: `uv run pytest apps/cli/tests/test_backend_edges.py apps/cli/tests/test_backend.py apps/cli/tests/test_chat_cli.py apps/cli/tests/test_chat_runtime.py -q`
Expected: PASS.
Commit: `fix(cli): present the issued studio token via the core helper`

### Task 4: Docs, architecture, verify, PR

**Files:**
- Modify: `docs/architecture/trust-boundaries.md` (token bullet: issuer location now core `settings.py`, XDG-aware path), `docs/architecture/reuse.md` only if it gains/loses a canonical-owner row (token row does not exist today — skip unless the table implies the mirrors).

- [ ] **Step 1: Doc touch** — trust-boundaries token bullet.

- [ ] **Step 2: Architecture + changed-slice verification**

Run: `uv run pytest tests/test_architecture.py -q` (no new edges expected),
then `uv run python scripts/verify.py --changed`, then
`uv run python scripts/verify.py --default` — report actual outcomes
(local Studio typecheck may fail on stale `node_modules` if selected;
this diff touches no `apps/studio` files but does touch `uv.lock`-free
areas — record precisely).

- [ ] **Step 3: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main --head-ref origin/opencode/2026-12-11-round-011`; check `body-truth`; update the draft PR from the plan commit; name the two behaviour deltas (XDG path, MCP token format) and the PR #1451 rebase note.
