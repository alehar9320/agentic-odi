# Round 39 (website build --out guard) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** `build_site.build()` refuses to recursively delete protected paths (repo root/ancestors, website source tree except `website/dist`, cwd, home) and refuses to clean any non-empty directory that doesn't carry the build marker; successful builds write the marker, `--check` comparisons ignore it.

**Architecture:** `_assert_safe_out_dir(out_dir) -> Path` (resolved) in `build_site.py` called on the non-check path before `rmtree`; `BUILD_MARKER = ".agentic-odi-build"` written post-build; `_tree()` excludes the root marker. `--check` untouched.

**Tech Stack:** Python 3.10+, pytest (`website/tests/test_generated.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-039-website-build-out-guard-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–38 hunks (verified: no round branch touched `website/tools/build_site.py`).
- Reuse ladder: module's own ROOT/SITE/OUT_DIR constants; `_tree()` helper. No new dependency. Provenance: n/a.
- TDD: RED test watched failing first — **only the safe tmp-dir sentinel test runs pre-fix** (a pre-fix run of repo-root/website refusal tests would actually delete the tree; those pins land with the GREEN commit and are only ever executed behind the guard).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

## Review Focus

- Non-empty unmarked tmp dir: build raises `ValueError`, sentinel intact (RED→GREEN).
- Repo root / website source / cwd / home / ancestor as `--out`: refused (post-fix pins).
- Fresh dir, empty dir, and marked rebuild (build twice + `--check` passes): unchanged (existing pins).
- Marker excluded from `_tree` so check-mode comparisons are byte-identical to today.

---

### Task 1: RED test (safe sentinel only) in `website/tests/test_generated.py`

**Files:**
- Modify: `website/tests/test_generated.py`

**Interfaces:**
- Consumes: `build_site.build`.
- Produces: failing pin for unmarked non-empty out-dir deletion.

- [ ] **Step 1: Write the failing test**

```python
def test_build_refuses_nonempty_unmarked_out_dir(tmp_path):
    out = tmp_path / "site-out"
    (out / "sub").mkdir(parents=True)
    sentinel = out / "sub" / "important.txt"
    sentinel.write_text("IMPORTANT\n", encoding="utf-8")

    with pytest.raises(ValueError, match="refusing"):
        build_site.build(out)

    assert sentinel.read_text(encoding="utf-8") == "IMPORTANT\n"
```

- [ ] **Step 2: Run test to verify it fails**

Run: `uv run pytest website/tests/test_generated.py -q -k unmarked`
Expected: FAIL — build succeeds ("Built 69 files") and sentinel is gone.

- [ ] **Step 3: Implement guard + marker (Task 2 combined commit)**

See Task 2.

### Task 2: GREEN guard, marker, and protected-path pins

**Files:**
- Modify: `website/tools/build_site.py`, `website/tests/test_generated.py`

**Interfaces:**
- Consumes: ROOT/SITE/OUT_DIR constants, `_tree`.
- Produces: `_assert_safe_out_dir`, `BUILD_MARKER` write + `_tree` exclusion, protected-path pins.

- [ ] **Step 1: Implement the guard**

`build_site.py`: add `BUILD_MARKER`; `_assert_safe_out_dir` (resolve;
refuse root/ancestors, SITE tree except OUT_DIR, cwd, home; refuse
non-empty dir without marker); call it in `build()` before `rmtree` on
the non-check path; exclude root marker in `_tree()`; write marker after
files. Add protected-path tests (ROOT, SITE, cwd via monkeypatch.chdir)
— these only ever run behind the guard.

- [ ] **Step 2: Run tests to verify they pass**

Run: `uv run pytest website/tests/test_generated.py -q`
Expected: PASS (determinism + check pins included).

- [ ] **Step 3: Commit**

```bash
git add website/tools/build_site.py website/tests/test_generated.py
git commit -m "fix(website): refuse to delete dangerous or unmarked --out directories"
```

### Task 3: Verify and PR

**Files:**
- Modify: none planned.

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`, then `--default`
(clear `.mypy_cache` first if spurious errors appear; the default tier's
website build step exercises the marker path against `_site`) and report
actual outcomes.

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main
--head-ref origin/opencode/2026-12-11-round-039`; check `body-truth`;
update the draft PR from the plan commit.
