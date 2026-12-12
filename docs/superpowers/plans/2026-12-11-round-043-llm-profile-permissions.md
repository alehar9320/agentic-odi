# Round 43 (llm_profile permissions) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** Both `llm_profile.json` writers (CLI + Studio probes) delegate to a shared core `write_private_json` helper — unique temp, `0o600` file, `0o700` config dir, atomic replace, temp cleanup — so the plaintext API key is never world-readable and concurrent saves can't clobber a shared temp name.

**Architecture:** `agentic_odi_core.settings.write_private_json(path, payload)`; `profile.save_llm_profile` and `probes.save_profile` call it (keeping their stamping/merge semantics). Readers untouched.

**Tech Stack:** Python 3.10+, stdlib `tempfile`/`os`, pytest (`apps/cli/tests/test_profile.py`, `apps/studio-api/tests/test_probe_cache.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-043-llm-profile-permissions-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–42 hunks (verified: no round branch touched either writer; round 9 was the config *response echo*, a different site).
- Reuse ladder: secret-store atomic-write pattern, centralized once in core settings (both writers already depend on it). No new dependency. Provenance: sibling module in this repo.
- TDD: RED tests watched failing first (modes 0o644/0o755 reproduced).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs. Mode assertions POSIX-only (`skipif os.name != "posix"`).

## Review Focus

- CLI save: file `0o600`, dir `0o700`, round-trip load unchanged.
- Studio save (via `/api/config`): same modes on the same shared file; payload content unchanged.
- Pre-existing loose file/dir tightened on next save (replace installs 0o600 temp; dir chmod applies).
- No `.tmp` litter left in config dir after success or failure.

---

### Task 1: RED tests (CLI profile + studio probes suites)

**Files:**
- Modify: `apps/cli/tests/test_profile.py`, `apps/studio-api/tests/test_probe_cache.py`

**Interfaces:**
- Consumes: `save_llm_profile`, probes `save_profile` via `/api/config`.
- Produces: failing mode pins for both writers.

- [ ] **Step 1: Write the failing tests**

```python
@pytest.mark.skipif(os.name != "posix", reason="POSIX file modes")
def test_llm_profile_file_is_owner_only(monkeypatch, tmp_path):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    profile.save_llm_profile(profile.LLMProfile(
        base_url="http://localhost:8001/v1", api_key="secret",
        model="my-model", mcp_url="http://localhost:8000/mcp"))
    target = tmp_path / "agentic-odi" / "llm_profile.json"
    assert stat.S_IMODE(target.stat().st_mode) == 0o600
    assert stat.S_IMODE(target.parent.stat().st_mode) == 0o700
```
Studio: after the existing config-save POST, assert the same two modes on
`tmp_path / "agentic-odi" / "llm_profile.json"`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest apps/cli/tests/test_profile.py apps/studio-api/tests/test_probe_cache.py -q`
Expected: FAIL — modes are 0o644/0o755.

- [ ] **Step 3: Implement core helper + delegate both writers**

`settings.py`: `write_private_json` (parent mkdir + best-effort 0o700,
mkstemp unique temp, json.dump+flush+fsync, chmod 0o600, os.replace,
unlink-on-failure). `profile.py`: delegate (keep stamping).
`probes.py`: delegate via `settings.write_private_json` (keep merge).

- [ ] **Step 4: Run tests to verify they pass**

Run: both suites above. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/agentic_odi_core/settings.py apps/cli/src/agentic_odi_cli/profile.py apps/studio-api/src/agentic_odi_studio_api/studio/probes.py apps/cli/tests/test_profile.py apps/studio-api/tests/test_probe_cache.py
git commit -m "fix(core): llm_profile.json writes are owner-only and atomic in both writers"
```

### Task 2: Verify and PR

**Files:**
- Modify: none planned.

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`, then `--default`
(clear `.mypy_cache` first if spurious errors appear) and report actual
outcomes.

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main
--head-ref origin/opencode/2026-12-11-round-043`; check `body-truth`;
update the draft PR from the plan commit.
