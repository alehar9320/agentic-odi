# Round 9 (POST /api/config key echo) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `POST /api/config` never returns a model key value — neither a pre-existing profile key retained by the merge nor a key supplied in the request — while the profile file write stays byte-identical.

**Architecture:** Redact at the presentation layer exactly as `GET /config` does: `save_config` returns `{**merged, "api_key": ""}`. `save_profile` (merge + atomic write) is untouched.

**Tech Stack:** Python 3.10+, FastAPI/TestClient, pytest.

**Spec:** `docs/superpowers/specs/2026-12-11-round-009-config-key-echo-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–8 areas — touch none of those hunks (round 8's `_with_stored_key` change in the same file stays as-is).
- Reuse ladder: no new dependency/helper; reuse the GET redaction pattern. Provenance: n/a.
- TDD: echo tests watched failing before the redaction exists.
- Sandbox disk nearly full, Studio `node_modules` stale: targeted pytest/vitest evidence; report tier outcomes honestly.

## Review Focus

- Seeded profile key + POST with no key in body: canary absent from response; profile file still contains the key (CLI contract).
- POST supplying a key: canary absent from response; file updated with it (existing `test_saving_config_writes_the_profile_the_cli_reads` pin stays green).
- `saved` shape otherwise unchanged: `base_url`/`model`/`mcp_url` merged values still returned, `ok: true` preserved.
- Write-only store key: still never echoed anywhere (existing `test_stored_key_is_not_echoed_by_any_route` stays green; this round extends coverage to POST + profile key).
- Probe-cache invalidation on save: unchanged behaviour (existing `test_saving_config_drops_the_cached_verdict` stays green).

---

### Task 1: Redact the saved response

**Files:**
- Modify: `apps/studio-api/src/agentic_odi_studio_api/studio/router.py:355-375` (`save_config`)
- Test: `apps/studio-api/tests/test_studio_secrets.py` (after `test_stored_key_is_not_echoed_by_any_route`; uses existing `isolate_secrets` XDG fixture and `_client()`)

**Interfaces:**
- Consumes: `save_profile(updates) -> dict` (unchanged), `SaveConfigRequest` (unchanged).
- Produces: `POST /api/config -> {"ok": True, "saved": {**merged, "api_key": ""}}`; profile file write unchanged.

- [ ] **Step 1: Write the failing tests**

```python
def test_saving_config_never_echoes_the_profile_key(tmp_path: Path) -> None:
    profile = tmp_path / "agentic-odi" / "llm_profile.json"
    profile.parent.mkdir(parents=True, exist_ok=True)
    profile.write_text(json.dumps({
        "base_url": "http://x/v1", "api_key": "sk-PROFILE-CANARY",
        "model": "m", "mcp_url": "http://localhost:8000/mcp",
    }), encoding="utf-8")
    client = _client()

    response = client.post("/api/config", json={"base_url": "http://x/v1", "model_name": "m2"})

    assert response.status_code == 200
    assert "sk-PROFILE-CANARY" not in response.text
    assert response.json()["saved"]["api_key"] == ""
    # The write still lands: the CLI reads this file, key included.
    assert "sk-PROFILE-CANARY" in profile.read_text(encoding="utf-8")


def test_saving_config_never_echoes_a_supplied_key() -> None:
    client = _client()
    response = client.post("/api/config", json={
        "base_url": "http://x/v1", "api_key": "sk-SUPPLIED-CANARY", "model_name": "m",
    })
    assert "sk-SUPPLIED-CANARY" not in response.text
    assert response.json()["saved"]["api_key"] == ""
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest apps/studio-api/tests/test_studio_secrets.py -q`
Expected: FAIL — canary present in `saved.api_key` today (both tests).

- [ ] **Step 3: Implement**

In `save_config`, change the return to
`{"ok": True, "saved": {**merged, "api_key": ""}}` with a comment citing
the GET route's redaction. Do not touch `save_profile`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest apps/studio-api/tests/test_studio_secrets.py apps/studio-api/tests/test_probe_cache.py -q`
Expected: PASS (echo tests green; CLI file-contract and probe-invalidation pins green).

- [ ] **Step 5: Commit**

```bash
git add apps/studio-api/src/agentic_odi_studio_api/studio/router.py apps/studio-api/tests/test_studio_secrets.py
git commit -m "fix(studio-api): never echo the profile key from POST /api/config"
```

### Task 2: Verify and PR

**Files:**
- Modify: none planned. No OpenAPI shape change (response is a plain dict; `api_key` key remains, value blanked as on GET).

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`
Expected: Python steps pass. Studio typecheck may fail locally on stale
`node_modules` (missing-module TS2307s, environmental, untouched by this
diff) — report exactly what happened. Then attempt
`uv run python scripts/verify.py --default` and report its actual outcome
the same way; claim only what ran.

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main --head-ref origin/opencode/2026-12-11-round-009`; check `body-truth`; update the draft PR from the plan commit; list tiers and caveats honestly.
