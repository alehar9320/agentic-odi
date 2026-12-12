# Round 36 (connector registry atomicity) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** Concurrent `add`/`delete` from two registry instances (CLI + sidecar) never lose an update (advisory-locked read-modify-write), and a failure mid-save leaves the previous complete `connectors.json` intact (unique temp + atomic replace, secret-store pattern).

**Architecture:** `_locked()` context manager (flock/msvcrt on `<path>.lock` sibling) wraps `add`/`delete` critical sections; `_save` writes via `tempfile.mkstemp` in the destination dir, fsyncs, `os.replace`s, unlinks temp on failure. Reads unchanged (lock-free, safe under atomic replace).

**Tech Stack:** Python 3.10+, stdlib `fcntl`/`msvcrt`/`tempfile`, pytest (`packages/connectors/tests/test_registry.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-036-connector-registry-atomicity-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–35 hunks (verified: no round branch touched `registry.py`; rounds 6/12/13/15 touched marketplace/fetcher code in `connectors.py`/`marketplace.py`, not the registry).
- Reuse ladder: secret-store temp+replace pattern; stdlib advisory locking. No new dependency. Provenance: sibling modules in this repo.
- TDD: RED tests watched failing first (deterministic slow-load interleave loses a registration; mid-save crash truncates the live file).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- Two racing `add`s (slow-load monkeypatch forcing overlap): both registrations survive.
- Save failure halfway (json.dump raising after partial write): previous file still parses with prior connectors; no temp litter left behind.
- Serial behavior unchanged: duplicate/unknown/not-found errors and messages, list/get/delete semantics (existing pins green).
- Lock file persists as sibling (not unlinked) — intentional, documented in code.

---

### Task 1: RED tests in `test_registry.py`

**Files:**
- Modify: `packages/connectors/tests/test_registry.py`

**Interfaces:**
- Consumes: `ConnectorRegistry.add/list_all`, `ConnectorConfig`.
- Produces: failing pins for lost update and mid-save corruption.

- [ ] **Step 1: Write the failing tests**

```python
def test_concurrent_adds_do_not_lose_registrations(tmp_path, monkeypatch):
    path = tmp_path / "connectors.json"
    original_load = ConnectorRegistry._load
    def slow_load(self):
        loaded = original_load(self)
        time.sleep(0.05)  # force the load-modify-save windows to overlap
        return loaded
    monkeypatch.setattr(ConnectorRegistry, "_load", slow_load)
    registries = [ConnectorRegistry(path), ConnectorRegistry(path)]
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(r.add, ConnectorConfig(name=n, kind="mcp", settings={"url": "http://x"}))
                   for r, n in zip(registries, ["from-a", "from-b"])]
        for f in futures: f.result(timeout=30)
    assert {c.name for c in ConnectorRegistry(path).list_all()} == {"from-a", "from-b"}

def test_failed_save_leaves_the_previous_file_intact(tmp_path, monkeypatch):
    registry = _registry(tmp_path)
    registry.add(ConnectorConfig(name="good", kind="mcp", settings={"url": "http://x"}))
    def crashing_dump(payload, handle, **kw):
        handle.write('{"connectors": [{"name": "partial"')
        raise RuntimeError("killed mid-write")
    monkeypatch.setattr("agentic_odi_connectors.registry.json.dump", crashing_dump)  # adapt to impl
    with pytest.raises(RuntimeError):
        registry.add(ConnectorConfig(name="bad", kind="mcp", settings={"url": "http://y"}))
    monkeypatch.undo()
    assert [c.name for c in registry.list_all()] == ["good"]
```
(Adapt the crash patch point to the implementation's serialization call.)

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest packages/connectors/tests/test_registry.py -q`
Expected: FAIL — one registration lost; truncated live file raises JSONDecodeError on list.

- [ ] **Step 3: Implement lock + atomic save**

`registry.py`: `_locked()` context manager (fcntl/msvcrt, `<name>.lock`
sibling, never unlinked); wrap `add`/`delete` bodies; `_save` via
`mkstemp` unique temp + fsync + `os.replace` + temp cleanup on failure.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest packages/connectors/tests/test_registry.py packages/connectors/tests/test_catalog.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/connectors/src/agentic_odi_connectors/registry.py packages/connectors/tests/test_registry.py
git commit -m "fix(connectors): registry writes are locked and atomic, never lost or torn"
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
--head-ref origin/opencode/2026-12-11-round-036`; check `body-truth`;
update the draft PR from the plan commit.
