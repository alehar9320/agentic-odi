# Round 35 (verify.py fail-loud) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** `verify.py --changed/--default` fail loud (exit 1, naming the ref) when base/head don't resolve instead of silently verifying unstaged working-tree files; `run_cmd` enforces the printed 300s per-command ceiling (124 on timeout).

**Architecture:** `get_changed_files` resolves refs via `git rev-parse --verify {ref}^{commit}` and raises `ValueError` naming the ref; single three-dot diff, non-zero exit also raises with stderr. Tier entry points catch `ValueError` → ERROR + remedy + return 1. `run_cmd` passes `timeout=BUDGET_CEILING_SECONDS` and maps `TimeoutExpired` → 124.

**Tech Stack:** Python 3.10+, git CLI, pytest (`tests/scripts/test_verify.py`, `test_verify_ci_parity.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-035-verify-fail-loud-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–34 hunks (verified: no round branch touched `scripts/verify.py`; rounds *used* the gate but did not modify it).
- Reuse ladder: `git rev-parse --verify`, existing ERROR+return-1 tier pattern, subprocess timeout. No new dependency. Provenance: n/a.
- TDD: RED tests watched failing first (wrong-set return; unenforced ceiling).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- Unresolvable `--base`: `get_changed_files` raises `ValueError` naming the ref; `verify_changed` returns 1 with remedy text; never returns the unstaged set.
- Resolvable refs: committed-diff file set identical to today (three-dot semantics preserved).
- `run_cmd` with a tiny monkeypatched ceiling: sleeping command returns 124 in ~ceiling seconds, not 0 after full sleep.
- CI-parity contract test untouched and green.

---

### Task 1: RED tests in `tests/scripts/test_verify.py`

**Files:**
- Modify: `tests/scripts/test_verify.py` (temp-repo helpers via `tmp_path` + `monkeypatch.chdir`)

**Interfaces:**
- Consumes: `verify.get_changed_files`, `verify.run_cmd`, `verify.BUDGET_CEILING_SECONDS`.
- Produces: failing pins for silent fallback and unenforced ceiling.

- [ ] **Step 1: Write the failing tests**

```python
def _git_repo(tmp_path) -> Path:
    repo = tmp_path / "repo"; repo.mkdir()
    for args in (["init","-q"],["config","user.email","t@t"],["config","user.name","t"]):
        subprocess.run(["git",*args],cwd=repo,check=True,capture_output=True)
    (repo/"f.py").write_text("x=1\n")
    subprocess.run(["git","add","."],cwd=repo,check=True)
    subprocess.run(["git","commit","-qm","init"],cwd=repo,check=True,capture_output=True)
    return repo

def test_get_changed_files_rejects_unresolvable_base(tmp_path, monkeypatch):
    repo = _git_repo(tmp_path); monkeypatch.chdir(repo)
    (repo/"f.py").write_text("x=2\n")  # unstaged only — must NOT be selected
    with pytest.raises(ValueError, match="no-such-ref-xyz"):
        verify.get_changed_files("no-such-ref-xyz", "HEAD")

def test_get_changed_files_returns_the_committed_diff(tmp_path, monkeypatch):
    repo = _git_repo(tmp_path); monkeypatch.chdir(repo)
    (repo/"f.py").write_text("x=2\n")
    subprocess.run(["git","commit","-qam","change"],cwd=repo,check=True,capture_output=True)
    assert verify.get_changed_files("HEAD~1", "HEAD") == ["f.py"]

def test_run_cmd_enforces_the_budget_ceiling(monkeypatch):
    monkeypatch.setattr(verify, "BUDGET_CEILING_SECONDS", 1)
    code, elapsed = verify.run_cmd([sys.executable, "-c", "import time; time.sleep(5)"])
    assert code == 124 and elapsed < 5
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/scripts/test_verify.py -q`
Expected: FAIL — bad ref silently returns unstaged set (or []); sleeping command returns 0 after ~5s.

- [ ] **Step 3: Implement fail-loud resolution + timeout**

`scripts/verify.py`: resolve refs in `get_changed_files` (raise `ValueError`
naming ref), single three-dot diff (raise with stderr on failure); catch in
both tier entry points (ERROR + remedy + return 1); `run_cmd` gains
`timeout=BUDGET_CEILING_SECONDS` with `TimeoutExpired` → 124.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/scripts/test_verify.py tests/scripts/test_verify_ci_parity.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/verify.py tests/scripts/test_verify.py
git commit -m "fix(scripts): verify gate fails loud on unresolvable refs and enforces its timeout"
```

### Task 2: Verify and PR

**Files:**
- Modify: none planned. Note: `verify.py` is itself a mapped path — `--changed` on this branch must stay green end-to-end (it exercises the new resolution path against `origin/main`).

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`, then `--default`
(clear `.mypy_cache` first if spurious errors appear) and report actual
outcomes.

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main
--head-ref origin/opencode/2026-12-11-round-035`; check `body-truth`;
update the draft PR from the plan commit.
