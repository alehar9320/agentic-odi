# Round 32 (--backend auto fallback) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** `AutoBackend` falls back to MCP only when the local store is unavailable (`StoreUnavailableError` from locked/unopenable errors, or unknown-tool `NotImplementedError`); domain `BackendError`s (not-found/validation/corrupt) surface locally and never consult MCP, and locked-store `OperationalError`s surface as typed unavailable errors instead of tracebacks.

**Architecture:** New `StoreUnavailableError(BackendError)` in `backend.py`; `LocalBackend.call` mapping clauses (StoreCorrupt→plain BackendError, OperationalError/OSError/StoreError→unavailable, pydantic/domain unchanged); `AutoBackend.call` predicate narrowed to `(StoreUnavailableError, NotImplementedError)`.

**Tech Stack:** Python 3.10+, sqlite3, pytest (`apps/cli/tests/test_backend.py`, `test_backend_edges.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-032-backend-auto-fallback-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–31 hunks (rounds 4/11 touched this file's token transport; round 17 doctor probes are a different surface; round 25 touched core-side corrupt-store wire codes).
- Reuse ladder: `BackendError` subclassing, existing announce-once fallback structure, IntentStore's StoreError mapping. No new dependency. Provenance: n/a.
- TDD: RED tests watched failing first (wrong-store answer; raw OperationalError; existing locked test re-typed).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- Local not-found (real store A) via AutoBackend: MCP spy never called; `BackendError` with the not-found message.
- Local validation refusal via AutoBackend: MCP never called.
- Locked local (`sqlite3.OperationalError` from a handler) via LocalBackend: `StoreUnavailableError` (a `BackendError` subclass).
- Locked local via AutoBackend: falls back once, announces once (existing test, re-typed to `StoreUnavailableError`).
- Corrupt local: plain `BackendError`, not unavailable, no fallback.

---

### Task 1: RED tests in `test_backend.py`

**Files:**
- Modify: `apps/cli/tests/test_backend.py` (re-type the locked-store fallback fake; add domain-no-fallback, locked-wrapping, and corrupt-no-fallback pins)

**Interfaces:**
- Consumes: `AutoBackend`, `LocalBackend`, `_LOCAL_HANDLERS` patch point.
- Produces: failing pins for wrong-store fallback and raw lock errors.

- [ ] **Step 1: Write the failing tests**

```python
def test_auto_backend_does_not_fall_back_on_a_local_not_found(tmp_path, monkeypatch):
    backend = AutoBackend(db_path=str(tmp_path / "a.db"))
    calls = []
    monkeypatch.setattr(backend._mcp, "call", lambda tool, args: calls.append(tool))
    with pytest.raises(BackendError, match="Job not found"):
        backend.call("get_job", {"job_id": "missing"})
    assert calls == []

def test_local_backend_wraps_locked_store_sqlite_errors(monkeypatch):
    backend = LocalBackend(db_path=":memory:")
    def locked(self, args): raise sqlite3.OperationalError("database is locked")
    monkeypatch.setitem(backend_module._LOCAL_HANDLERS, "get_jobs", locked)
    with pytest.raises(StoreUnavailableError):
        backend.call("get_jobs", {})
```
(plus corrupt-store handler pin: `StoreCorrupt` → plain `BackendError`, not unavailable.)

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest apps/cli/tests/test_backend.py -q`
Expected: FAIL — MCP consulted on not-found; raw `OperationalError` escapes; `StoreUnavailableError` missing.

- [ ] **Step 3: Implement the unavailable type and narrowed predicate**

`backend.py`: add `StoreUnavailableError(BackendError)`; in
`LocalBackend.call` add mapping clauses (corrupt→plain, operational/OS/
StoreError→unavailable); narrow `AutoBackend.call` except tuple. Update
the existing locked-fallback test fake to raise `StoreUnavailableError`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest apps/cli/tests/test_backend.py apps/cli/tests/test_backend_edges.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/cli/src/agentic_odi_cli/backend.py apps/cli/tests/test_backend.py
git commit -m "fix(cli): --backend auto falls back only when the local store is unavailable"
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
--head-ref origin/opencode/2026-12-11-round-032`; check `body-truth`;
update the draft PR from the plan commit.
