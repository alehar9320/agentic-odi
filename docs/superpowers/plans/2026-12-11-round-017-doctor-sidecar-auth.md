# Round 17 (doctor sidecar auth + status) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** `odi doctor`'s sidecar probes present the issued studio token when one exists and surface HTTP error statuses as failures with the status in the detail — no more false pass on 401, no more false MCP-down verdict.

**Architecture:** `_studio_headers()` in `doctor.py` (load-only token-file read via the shared env/path convention) attached by `_get`/`_post`; both helpers map status ≥ 400 to `(False, "HTTP <code>: <detail>")` before any JSON parsing. Check functions unchanged.

**Tech Stack:** Python 3.10+, httpx (already a CLI dependency), pytest with monkeypatched `httpx.get/post` fakes.

**Spec:** `docs/superpowers/specs/2026-12-11-round-017-doctor-sidecar-auth-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–16 areas (round 4's cli token work is `backend.py`/`chat.py`, not `doctor.py`).
- Reuse ladder: token reading mirrors the established env/path convention (PR #1463 later replaces it with the core loader on rebase). Provenance: n/a.
- TDD: doctor tests written and watched failing before the helper changes.
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

## Review Focus

- Gated sidecar, token file present: probes carry `Authorization: Bearer <token>`; `/api/config` 200 payload drives real config (existing pass path).
- Gated sidecar, no token file: probe gets 401 → `(False, "HTTP 401: …")` → `check_studio_api` warns with the status visible (never false-passes).
- 401 with structured error body: detail uses `error.message`, not a translated blob.
- 500 with plain-text body: detail carries status + truncated text, returns failure.
- Transport error: unchanged `(False, "ConnectError: …")` shape (existing pin).
- 200 JSON/text: unchanged `(True, payload)` behaviour (existing pins).
- `/health` port probe: unchanged (open route, no header needed; `_tcp` path untouched).

---

### Task 1: Authenticated, status-aware probe helpers

**Files:**
- Modify: `apps/cli/src/agentic_odi_cli/doctor.py` (`_studio_headers()`, `_get()`, `_post()`)
- Test: `apps/cli/tests/test_doctor.py` (`_Response` gains `status_code`; new header/status tests; existing helper test updated for the new fake signature)

**Interfaces:**
- Consumes: token file at `$AGENTIC_ODI_STUDIO_TOKEN` or `~/.config/agentic-odi/studio-token` (load-only).
- Produces: `_get(url, timeout) -> tuple[bool, Any]`, `_post(url, body, timeout) -> tuple[bool, Any]` — same signatures; `False` payloads now include HTTP status text on HTTP errors.

- [ ] **Step 1: Write the failing tests**

```python
class _Response:
    def __init__(self, payload, *, text="plain", status_code=200):
        self._payload = payload
        self.text = text
        self.status_code = status_code
    def json(self): ...  # unchanged

def test_http_helpers_attach_the_studio_token_when_present(monkeypatch, tmp_path):
    seen = {}
    def fake_get(url, timeout=None, **kwargs):
        seen.update(kwargs)
        return _Response({"ok": True})
    monkeypatch.setattr(doctor.httpx, "get", fake_get)
    token_file = tmp_path / "studio-token"; token_file.write_text("tok123\n")
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(token_file))
    assert doctor._get("http://x", 0.01) == (True, {"ok": True})
    assert seen["headers"] == {"Authorization": "Bearer tok123"}

def test_http_helpers_surface_an_http_error_status(monkeypatch):
    monkeypatch.setattr(doctor.httpx, "get",
        lambda url, timeout=None, **kw: _Response({"error": {"message": "Unauthorized"}}, status_code=401))
    ok, payload = doctor._get("http://x", 0.01)
    assert ok is False
    assert "401" in payload and "Unauthorized" in payload
```

Plus: no-token-file → no Authorization header; `check_studio_api` warns
(with 401 in detail) when `_get` returns the 401 failure tuple.

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest apps/cli/tests/test_doctor.py -q`
Expected: FAIL — 401 currently returns `(True, error_dict)` with no headers sent (reproduced); new fakes also need `status_code`/`headers` kwargs the current helpers don't pass.

- [ ] **Step 3: Implement**

Add `_studio_headers()` (env/path read, strip, `None`-safe) and a shared
`_unwrap(response)` used by both helpers: status ≥ 400 → `(False,
f"HTTP {code}: {detail}")` with detail from `error.message` or truncated
text; else existing JSON/text success path. `_get`/`_post` pass
`headers=_studio_headers() or {}`... (pass headers dict only when present;
httpx accepts `{}` — choose `headers or None`? Keep `{}` explicit for
fake-friendliness: tests assert captured kwargs.)

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest apps/cli/tests/test_doctor.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/cli/src/agentic_odi_cli/doctor.py apps/cli/tests/test_doctor.py
git commit -m "fix(cli): doctor probes authenticate and surface HTTP status"
```

### Task 2: Verify and PR

**Files:**
- Modify: none planned. No docs claim doctor's probe behaviour beyond help text (check `docs/cli.md` doctor section only if it describes probe auth).

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`
Expected: PASS; then `uv run python scripts/verify.py --default`
(clear `.mypy_cache` first if spurious errors appear) and report actual
outcomes; claim only what ran.

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main --head-ref origin/opencode/2026-12-11-round-017`; check `body-truth`; update the draft PR from the plan commit; name the ps1 deferral with its reason.
