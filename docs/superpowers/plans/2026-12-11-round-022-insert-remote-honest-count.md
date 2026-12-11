# Round 22 (insert_remote honest count) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** `IntentStore.insert_remote` returns the number of rows actually inserted and raises `ConflictError` when an ignored `event_id` belongs to another workspace or carries a divergent `server_seq`; same-workspace re-delivery and pending-event seq advance keep working.

**Architecture:** Inside the existing per-event loop, read `cursor.rowcount` from the `INSERT OR IGNORE`; on an ignored insert, SELECT the stored row and apply `append`'s workspace check plus a server_seq divergence check before the existing seq-advance UPDATE. All inside the existing `with self.conn` transaction, so a conflict rolls back the batch.

**Tech Stack:** Python 3.10+, sqlite3, pytest (`packages/core/tests/test_intent_store.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-022-insert-remote-honest-count-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–21 hunks (none touched `insert_remote`; rounds 19/21 touched replay/live-update paths in `sqlite_repository.py`, not this method).
- Reuse ladder: `append`'s conflict pattern + `mark_synced`'s rowcount accounting, both in the same class; no new dependency. Provenance: n/a.
- TDD: RED tests watched failing first (count lies; conflict swallowed).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- Identical re-delivery: returns 0 new rows; stream unchanged.
- Mixed batch (1 new + 1 duplicate): returns 1.
- Cross-workspace id reuse: `ConflictError`, batch rolled back (no partial import).
- Divergent `server_seq` for an already-sequenced event: `ConflictError`, stored seq unchanged.
- Pending local event echoed back with a seq: still advances, counts 0 inserted (existing pin green).

---

### Task 1: RED tests in `test_intent_store.py`

**Files:**
- Modify: `packages/core/tests/test_intent_store.py` (append three tests near the existing insert_remote tests; `ConflictError` and `_remote` helper already imported/defined)

**Interfaces:**
- Consumes: `IntentStore.insert_remote`, `_remote(event_id, server_seq, workspace_id=...)` helper.
- Produces: failing tests pinning honest count + conflict behavior.

- [ ] **Step 1: Write the failing tests**

```python
def test_insert_remote_counts_only_newly_inserted_rows(store: IntentStore) -> None:
    batch = [_remote("evt-a", 1), _remote("evt-b", 2)]
    assert store.insert_remote(batch) == 2
    assert store.insert_remote(batch) == 0
    assert store.insert_remote([_remote("evt-c", 3), _remote("evt-a", 1)]) == 1


def test_insert_remote_rejects_an_event_id_owned_by_another_workspace(store: IntentStore) -> None:
    store.insert_remote([_remote("evt-a", 1)])
    with pytest.raises(ConflictError):
        store.insert_remote([_remote("evt-new", 2), _remote("evt-a", 3, workspace_id="other")])
    # The whole batch rolls back: evt-new was not imported either.
    assert [e["event_id"] for e in store.get_stream()] == ["evt-a"]


def test_insert_remote_rejects_a_divergent_server_seq(store: IntentStore) -> None:
    store.insert_remote([_remote("evt-a", 1)])
    with pytest.raises(ConflictError):
        store.insert_remote([_remote("evt-a", 9)])
    assert store.get_stream()[0]["server_seq"] == 1
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest packages/core/tests/test_intent_store.py -q`
Expected: FAIL — counts return batch size (2/2, conflict tests raise nothing).

- [ ] **Step 3: Implement the honest insert**

In `insert_remote`'s loop, capture the insert cursor; count `rowcount`;
when `rowcount == 0`, SELECT `workspace_id, server_seq` by `event_id` and:
raise `ConflictError` on workspace mismatch or on a non-NULL stored seq
differing from a non-NULL incoming seq; otherwise fall through to the
existing seq-advance UPDATE. Keep the transaction and signature unchanged.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest packages/core/tests/test_intent_store.py packages/core/tests/test_sqlite_repository.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/agentic_odi_core/intent_store.py packages/core/tests/test_intent_store.py
git commit -m "fix(core): insert_remote counts real inserts and rejects divergent copies"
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
--head-ref origin/opencode/2026-12-11-round-022`; check `body-truth`;
update the draft PR from the plan commit.
