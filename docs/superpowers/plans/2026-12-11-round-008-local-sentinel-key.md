# Round 8 ("local" sentinel blocks stored-key fallback) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** After a page reload, chat/health/models against a configured remote provider use the sidecar's stored key instead of the literal `"local"` sentinel; the SPA no longer manufactures that sentinel.

**Architecture:** Two one-line-class changes at the two participants: SPA `EMPTY_CONFIG.api_key` becomes `""` (legacy-default check compares the literal `"local"`), and `_with_stored_key` treats the exact value `"local"` as empty for fill purposes while preserving it unchanged on foreign origins and when nothing is stored.

**Tech Stack:** Python 3.10+ (FastAPI sidecar), React/TypeScript (Vitest), pytest.

**Spec:** `docs/superpowers/specs/2026-12-11-round-008-local-sentinel-key-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–7 areas — touch none of those files (`router.py` ≠ round 4's `chat.py`).
- Reuse ladder: no new dependency/helper. Reuses: existing origin gate + fill order in `_with_stored_key`. Provenance: n/a.
- TDD per task, both languages: provider tests watched failing before each fix.
- Sandbox disk nearly full and `node_modules` stale (558/722 packages): single-file vitest runs; full typecheck may fail on missing modules — report honestly, CI fresh-installs. Free `/tmp/pytest-of-agent` between pytest runs.

## Review Focus

- Reloaded SPA (`api_key: "local"` from a pre-fix bundle) against configured origin with stored key: fill returns the stored key, never `"local"`.
- Foreign origin with sentinel: stored key withheld; supplied `"local"` returned as supplied (no leak, no rewrite).
- Configured origin, sentinel, no stored key: falls back to profile default `"local"` (self-hosted behaviour preserved).
- Real client key (`sk-client`): untouched on any origin (existing pin stays green).
- Empty value: unchanged behaviour on both origins (existing pins stay green).
- SPA: `loadSettings()` after reload yields `api_key === ""`; legacy stored `"local"` is not migrated as a secret; legacy real key still migrates (existing pins stay green).

---

### Task 1: Sidecar treats the sentinel as empty for fill purposes

**Files:**
- Modify: `apps/studio-api/src/agentic_odi_studio_api/studio/router.py:583-606` (`_with_stored_key`)
- Test: `apps/studio-api/tests/test_studio_api.py` (after `test_with_stored_key_uses_request_key_when_present`, :167)

**Interfaces:**
- Consumes: `load_model_key()`, `defaults()`, `_configured_provider_origin()` (all existing).
- Produces: unchanged `_with_stored_key(value: str, base_url: str) -> str` signature and origin gate.

- [ ] **Step 1: Write the failing tests**

```python
def test_with_stored_key_treats_the_local_sentinel_as_empty(monkeypatch) -> None:
    monkeypatch.setenv("AGENTIC_ODI_BASE_URL", "http://configured:9/v1")
    _patch_load_model_key(monkeypatch, "sk-stored")
    assert _with_stored_key("local", "http://configured:9/v1") == "sk-stored"


def test_with_stored_key_preserves_the_sentinel_for_a_foreign_origin(monkeypatch) -> None:
    monkeypatch.setenv("AGENTIC_ODI_BASE_URL", "http://configured:9/v1")
    _patch_load_model_key(monkeypatch, "sk-stored")
    assert _with_stored_key("local", "http://evil:1/v1") == "local"
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest apps/studio-api/tests/test_studio_api.py -q -k stored_key`
Expected: FAIL — sentinel returns `"local"` on the configured origin today (stored key bypassed); the foreign-origin test passes already (pin).

- [ ] **Step 3: Implement**

In `_with_stored_key`: compute `sentinel = value == "local"`; only
short-circuit `return value` when `value` is non-empty and not the sentinel;
on origin mismatch return the supplied `value` (preserving `"local"`);
configured-origin fill unchanged. Extend the docstring with the sentinel rule.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest apps/studio-api/tests/test_studio_api.py -q -k stored_key`
Expected: PASS (8 tests).

- [ ] **Step 5: Commit**

```bash
git add apps/studio-api/src/agentic_odi_studio_api/studio/router.py apps/studio-api/tests/test_studio_api.py
git commit -m "fix(studio-api): treat the local sentinel as empty for the key fill"
```

### Task 2: SPA stops manufacturing the sentinel

**Files:**
- Modify: `apps/studio/src/state/settings/SettingsContext.tsx:18-23` (`EMPTY_CONFIG.api_key`), `:62-63` (legacy-default comparison)
- Test: `apps/studio/src/state/settings/SettingsContext.test.ts`

**Interfaces:**
- Consumes: `persisted()` key-stripping (unchanged), `loadSettings()` merge (unchanged).
- Produces: `EMPTY_CONFIG.api_key === ""`; `readLegacyApiKey()` still returns `null` for a legacy stored `"local"`.

- [ ] **Step 1: Write the failing tests**

```ts
it("supplies no placeholder key after a reload", () => {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify({ base_url: "http://x/v1", model_name: "m", mcp_url: "http://mcp" }));
  expect(loadSettings().api_key).toBe("");
});

it("does not migrate a legacy stored shipped default", () => {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...STORED, api_key: "local" }));
  expect(readLegacyApiKey()).toBeNull();
});
```

(`loadSettings` added to the existing import list.)

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm --prefix apps/studio run test -- --run src/state/settings/SettingsContext.test.ts`
Expected: FAIL — `loadSettings().api_key` is `"local"` today.

- [ ] **Step 3: Implement**

`EMPTY_CONFIG.api_key = ""` with the existing comment context intact;
`readLegacyApiKey` compares `value !== "local"` (literal shipped default)
instead of `EMPTY_CONFIG.api_key`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm --prefix apps/studio run test -- --run src/state/settings/SettingsContext.test.ts`
Expected: PASS (6 tests). Note: full typecheck may fail locally on stale
`node_modules` (missing packages unrelated to this diff) — record honestly.

- [ ] **Step 5: Commit**

```bash
git add apps/studio/src/state/settings/SettingsContext.tsx apps/studio/src/state/settings/SettingsContext.test.ts
git commit -m "fix(studio): ship an empty api_key default instead of the local sentinel"
```

### Task 3: Verify and PR

**Files:**
- Modify: none planned. No OpenAPI/schema change (`_with_stored_key` internal; SPA default value only). No README hand-edit.

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`
Expected: Python steps pass; Studio typecheck may fail locally on stale
`node_modules` (missing-module TS2307s in files this diff does not touch)
— report exactly that, with the targeted vitest + pytest evidence. Then
attempt `uv run python scripts/verify.py --default` and report its actual
outcome the same way; do not claim either passed if it did not.

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main --head-ref origin/opencode/2026-12-11-round-008`; check `body-truth`; update the draft PR from the plan commit; list tiers and the local-environment caveat honestly.
