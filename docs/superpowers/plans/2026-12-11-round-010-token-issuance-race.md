# Round 10 (token issuance split-brain race) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Concurrent first-launch issuers converge on one token: exactly one `O_EXCL` creator wins, losers re-read and return the winner's token, and an abandoned empty create is recovered — in both `studio/paths.issue_token` and `mcp_server._studio_token`.

**Architecture:** Mirror the same create-exclusive algorithm in both established issuer copies: fast path unchanged; generate candidate; `os.open(O_CREAT|O_EXCL)`; on `FileExistsError` poll-read the winner's token (bounded), else unlink-if-still-empty and retry (bounded attempts, then `RuntimeError`).

**Tech Stack:** Python 3.10+ stdlib (`os`, `time`, threads in tests), pytest.

**Spec:** `docs/superpowers/specs/2026-12-11-round-010-token-issuance-race-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–9 areas — touch none of those hunks (round 4's `_http_app`/`main` in `mcp_server.py` stays as-is).
- Reuse ladder: no new dependency (`O_EXCL` is stdlib). Provenance: n/a.
- TDD per issuer: deterministic interleave tests watched failing before each fix.
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

## Review Focus

- Winner creates (empty file visible) then writes; loser generation delayed past the winner's write: loser returns the winner's token and the file is unchanged (both issuers).
- Abandoned empty file, no writer: issuer recovers (unlink + create) and returns the token now in the file, mode `0600`.
- Existing token file: returned verbatim, tightened, never rotated (existing pins stay green in both suites).
- Write failure mid-issue: partial file unlinked, exception propagates (existing behaviour preserved).
- Bounded behaviour: a perpetually contested/abandoned file raises after bounded attempts instead of spinning or diverging silently.
- Single-process happy path unchanged: file contents, modes (0600 file / 0700 dir), and idempotence pins stay green.

---

### Task 1: `studio/paths.issue_token` converges

**Files:**
- Modify: `apps/studio-api/src/agentic_odi_studio_api/studio/paths.py:69-92` (`issue_token`; add `import time`)
- Test: `apps/studio-api/tests/test_studio_paths.py`

**Interfaces:**
- Consumes: `token_path()`, `_tighten()`, `TOKEN_FILE_MODE`/`TOKEN_DIR_MODE` (existing).
- Produces: `issue_token() -> str` unchanged signature; concurrent callers (threads or processes) all return the one token in the file.

- [ ] **Step 1: Write the failing tests**

```python
def test_issue_token_converges_on_a_concurrent_issuers_token(tmp_path, monkeypatch) -> None:
    path = tmp_path / "studio-token"
    path.touch()  # the winner has created but not yet written
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(path))
    real = secrets.token_urlsafe
    def slow(_n: int) -> str:
        time.sleep(0.3)
        return real(_n)
    monkeypatch.setattr(secrets, "token_urlsafe", slow)
    result: dict[str, str] = {}
    thread = threading.Thread(target=lambda: result.update(token=issue_token()))
    thread.start()
    time.sleep(0.05)
    path.write_text("winner-token", encoding="utf-8")
    thread.join(timeout=5)
    assert result["token"] == "winner-token"
    assert path.read_text(encoding="utf-8") == "winner-token"


def test_issue_token_recovers_an_abandoned_empty_file(tmp_path, monkeypatch) -> None:
    path = tmp_path / "studio-token"
    path.touch()
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(path))
    token = issue_token()
    assert token and path.read_text(encoding="utf-8") == token
    assert _mode(path) == 0o600
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest apps/studio-api/tests/test_studio_paths.py -q`
Expected: FAIL — the interleave test's issuer truncate-writes its own token over the winner's (split-brain); recovery test passes already (pin).

- [ ] **Step 3: Implement create-exclusive issuance**

Restructure `issue_token` per the spec: bounded attempts (3); fast path
unchanged; generate candidate; mkdir+chmod dir; `O_EXCL` create; on
`FileExistsError` poll-read (~50 × 10ms) for the winner's token → tighten
(guarded) and return it; if still empty, unlink only when still empty and
retry; exhausted attempts → `RuntimeError`. Winner write-failure still
unlinks the partial file and re-raises.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest apps/studio-api/tests/test_studio_paths.py -q`
Expected: PASS (7 tests).

- [ ] **Step 5: Commit**

```bash
git add apps/studio-api/src/agentic_odi_studio_api/studio/paths.py apps/studio-api/tests/test_studio_paths.py
git commit -m "fix(studio-api): token issuance converges via create-exclusive"
```

### Task 2: `mcp_server._studio_token` converges identically

**Files:**
- Modify: `apps/mcp-server/src/agentic_odi_mcp_server/mcp_server.py:136-162` (`_studio_token`; `import time` if absent)
- Test: `apps/mcp-server/tests/test_studio_token.py` (mirror tests; generation seam is `os.urandom`)

**Interfaces:**
- Consumes: `_token_path()`, `_tighten_token()` (swallows `OSError`), `_TOKEN_FILE_MODE`/`_TOKEN_DIR_MODE` (existing).
- Produces: `_studio_token() -> str` unchanged signature; cross-process convergence with the studio-api issuer (same file, same algorithm).

- [ ] **Step 1: Write the failing tests**

Mirror Task 1's two tests against `_studio_token`, delaying `os.urandom`
instead of `secrets.token_urlsafe`; winner token assertion identical.

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest apps/mcp-server/tests/test_studio_token.py -q`
Expected: FAIL — same truncate-clobber interleave.

- [ ] **Step 3: Implement the identical algorithm**

Same structure as Task 1 (candidate from `os.urandom(24).hex()`, `O_EXCL`
create at `_TOKEN_FILE_MODE`, bounded winner poll, unlink-if-still-empty
retry, `RuntimeError` when exhausted, partial-write unlink preserved).

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest apps/mcp-server/tests/test_studio_token.py apps/mcp-server/tests -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/mcp-server/src/agentic_odi_mcp_server/mcp_server.py apps/mcp-server/tests/test_studio_token.py
git commit -m "fix(mcp-server): token issuance converges via create-exclusive"
```

### Task 3: Verify and PR

**Files:**
- Modify: none planned. No doc claims change (`trust-boundaries.md` already promises first-starter issuance; this makes it true under concurrency).

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`
Expected: PASS. Then `uv run python scripts/verify.py --default` and report
its actual outcome (local Studio typecheck may fail on stale `node_modules`
if selected; this diff touches no Studio files, so it should not be).

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main --head-ref origin/opencode/2026-12-11-round-010`; check `body-truth`; update the draft PR from the plan commit; list tiers honestly.
