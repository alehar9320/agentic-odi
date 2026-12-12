# Round 55 (gen_corpus --out guard) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** `gen_corpus.py` refuses to write into an existing non-empty store unless `--force` is passed; fresh/missing/zero-byte targets and `--force` regeneration behave as today.

**Architecture:** `parse_args` gains `--force`; `main()` checks freshness before writing (exists + size>0 → open probe repo, `store.get_stream()` non-empty → `SystemExit` refusal naming path/remedy unless `--force`); probe repo closed before the write open.

**Tech Stack:** Python 3.10+, pytest (new/extended gen-corpus test module — locate existing coverage first; create `tests/scripts/test_gen_corpus.py` if none).

**Spec:** `docs/superpowers/specs/2026-12-11-round-055-gen-corpus-out-guard-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–54 hunks (verified: no round branch touched `scripts/gen_corpus.py`; round 39's website `--out` guard is the precedent, a different script).
- Reuse ladder: refusal-before-touch pattern from round 39; `IntentStore.get_stream()` existence check. No new dependency. Provenance: n/a.
- TDD: RED tests watched failing first (real job's store gains corpus jobs, exit 0).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs. Repros in temp dirs only.

## Review Focus

- Existing store with a real job: `main(["--out", db])` exits refusing, job list unchanged; with `--force` it writes as today.
- Fresh path and zero-byte placeholder: write succeeds without `--force`.
- Second run into own output without `--force`: refused (non-empty events).
- Counts/digest output unchanged on success.

---

### Task 1: RED tests (gen-corpus suite)

**Files:**
- Create-or-modify: `tests/scripts/test_gen_corpus.py` (check for existing coverage first; follow its import pattern for `gen_corpus`)

**Interfaces:**
- Consumes: `gen_corpus.main`, `SQLiteRepository` seeding.
- Produces: failing pins for non-fresh refusal and `--force` override.

- [ ] **Step 1: Write the failing tests**

```python
def test_gen_corpus_refuses_to_write_into_an_existing_store(tmp_path):
    db = tmp_path / "store.db"
    repo = SQLiteRepository(str(db)); repo.add_job(Job(id="real-job", name="My real job")); repo.close()
    with pytest.raises(SystemExit):
        gen_corpus.main(["--out", str(db), "--jobs", "2", "--outcomes", "4"])
    assert [j.id for j in SQLiteRepository(str(db)).list_jobs()] == ["real-job"]

def test_gen_corpus_force_writes_into_an_existing_store(tmp_path):
    db = tmp_path / "store.db"
    ... seed real job ...
    assert gen_corpus.main(["--out", str(db), "--jobs", "1", "--outcomes", "1", "--force"]) == 0
    assert "JOB-0000" in [j.id for j in SQLiteRepository(str(db)).list_jobs()]
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/scripts/test_gen_corpus.py -q`
Expected: FAIL — refusal test instead injects corpus jobs (exit 0, jobs grow).

- [ ] **Step 3: Implement freshness guard + `--force`**

`gen_corpus.py`: `--force` flag; pre-write freshness check (exists +
size>0 → probe-open `get_stream()` non-empty → refuse via SystemExit
naming path/remedy, probe closed first). Success path unchanged.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/scripts/test_gen_corpus.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/gen_corpus.py tests/scripts/test_gen_corpus.py
git commit -m "fix(scripts): gen_corpus refuses to write into an existing store without --force"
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
--head-ref origin/opencode/2026-12-11-round-055`; check `body-truth`;
update the draft PR from the plan commit.
