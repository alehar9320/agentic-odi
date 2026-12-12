# Round 33 (demo load overwrite) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** `load_demo` inserts each fixture row only if its deterministic id is absent — reloads never reset edited demo rows, never overwrite/relabel user rows at demo ids, and `DemoLoadResult` counts rows actually inserted by that call.

**Architecture:** In `load_demo`, guard each `add_*` with the protocol getter for that id (`get_job`/`get_step`/`get_outcome`/`get_evidence`); tally inserted counts into `DemoLoadResult`. No repository or CLI changes.

**Tech Stack:** Python 3.10+, pytest (`packages/core/tests/test_demo.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-033-demo-load-overwrite-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–32 hunks (verified: no round branch touched `demo.py`; demo fixture contents are out of scope).
- Reuse ladder: existing Repository getters for insert-if-absent; `DemoLoadResult` as counts channel. No new dependency. Provenance: n/a.
- TDD: RED tests watched failing first (edited statement reset; user job overwritten/relabelled).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- Reload after editing `demo-outcome-1`: edited statement survives; counts unchanged.
- User job planted at `demo-job-1` (origin="user"): name and origin unchanged after load (demo-clear safety preserved).
- First load into empty store: result counts (1, 8, 40, 12) and repo counts unchanged (existing pins).
- Second load result counts are (0, 0, 0, 0).

---

### Task 1: RED tests in `test_demo.py`

**Files:**
- Modify: `packages/core/tests/test_demo.py`

**Interfaces:**
- Consumes: `load_demo`, repository getters/`update_outcome`.
- Produces: failing pins for edit preservation, user-row protection, honest counts.

- [ ] **Step 1: Write the failing tests**

```python
def test_second_load_preserves_edits_to_demo_rows(tmp_path):
    repo = build_repository(str(tmp_path / "demo.db"))
    load_demo(repo)
    repo.update_outcome("demo-outcome-1", {"statement": "Minimize the time it takes to my edited thing when x happens."})
    load_demo(repo)
    assert repo.get_outcome("demo-outcome-1").statement.startswith("Minimize the time it takes to my edited")
    repo.close()

def test_load_never_overwrites_a_user_row_at_a_demo_id(tmp_path):
    repo = build_repository(str(tmp_path / "demo.db"))
    repo.add_job(Job(id="demo-job-1", name="My real job", origin="user"))
    load_demo(repo)
    job = repo.get_job("demo-job-1")
    assert job.name == "My real job" and job.origin == "user"
    repo.close()
```
Plus a second-load result-counts pin `(0, 0, 0, 0)`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest packages/core/tests/test_demo.py -q`
Expected: FAIL — edited statement reset to fixture; planted user job overwritten/relabelled `origin="demo"`.

- [ ] **Step 3: Implement insert-if-absent**

`demo.py` `load_demo`: guard each add with its getter; count only inserted
rows into `DemoLoadResult`; adjust docstrings to state insert-only loads.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest packages/core/tests/test_demo.py -q`
Expected: PASS (including first-load exact-counts pin).

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/agentic_odi_core/demo.py packages/core/tests/test_demo.py
git commit -m "fix(core): demo loads insert only missing rows, never overwrite"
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
--head-ref origin/opencode/2026-12-11-round-033`; check `body-truth`;
update the draft PR from the plan commit.
