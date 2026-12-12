# Round 50 (version parity workspace members) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** `check_version_parity.declared_versions` derives checked pyprojects from the root `[tool.uv.workspace] members` declaration (root + each member), failing loud if the section/members are absent — new workspace members can no longer silently escape parity.

**Architecture:** `_workspace_pyprojects(root)` hand-parses the members array (single/multi-line, single/double quotes) in `scripts/check_version_parity.py`; `declared_versions` uses it instead of the hardcoded `PYPROJECTS` tuple (constant removed). Test fixtures gain the workspace section.

**Tech Stack:** Python 3.10+ (no tomllib, per module docstring), pytest (`tests/scripts/test_version_sync.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-050-version-parity-members-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–49 hunks (verified: no round branch touched `check_version_parity.py`).
- Reuse ladder: module's hand-parse section-tracking idiom; root pyproject as single source of truth. No new dependency. Provenance: n/a.
- TDD: RED test watched failing first (new member drift invisible).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- Synthetic workspace + new member `packages/newpkg` (declared in members, drifted version) → `check_parity` reports exactly that drift.
- Real tree: `declared_versions(ROOT)` still yields root + 5 members (order now follows workspace declaration); existing parity pins green.
- Missing `[tool.uv.workspace]`/members → `AssertionError` naming the root pyproject (no silent subset).
- `_clean_workspace` fixture root pyproject carries the workspace section; drifted-root rewrite in existing test likewise.

---

### Task 1: RED test in `test_version_sync.py`

**Files:**
- Modify: `tests/scripts/test_version_sync.py`

**Interfaces:**
- Consumes: `check_version_parity.check_parity`, `_clean_workspace` fixture.
- Produces: failing pin for newly-declared member drift.

- [ ] **Step 1: Write the failing test**

```python
def test_a_new_workspace_member_is_checked_against_the_release(tmp_path):
    import check_version_parity
    _clean_workspace(tmp_path, "9.9.9")
    root_pyproject = tmp_path / "pyproject.toml"
    root_pyproject.write_text(
        '[project]\nversion = "9.9.9"\n\n[tool.uv.workspace]\nmembers = [\n'
        '    "apps/cli",\n    "apps/mcp-server",\n    "apps/studio-api",\n'
        '    "packages/connectors",\n    "packages/core",\n    "packages/newpkg",\n]\n',
        encoding="utf-8",
    )
    newpkg = tmp_path / "packages" / "newpkg"
    newpkg.mkdir(parents=True)
    (newpkg / "pyproject.toml").write_text('[project]\nversion = "0.0.1"\n', encoding="utf-8")

    assert check_version_parity.check_parity(tmp_path) == [
        ("packages/newpkg/pyproject.toml", "0.0.1", "9.9.9")
    ]
```

- [ ] **Step 2: Run test to verify it fails**

Run: `uv run pytest tests/scripts/test_version_sync.py -q`
Expected: FAIL — new member invisible to hardcoded list; no drift reported.

- [ ] **Step 3: Implement derivation + fixture workspace sections**

`check_version_parity.py`: `_workspace_pyprojects(root)` hand-parse;
`declared_versions` uses it; remove `PYPROJECTS`.
`test_version_sync.py`: `_clean_workspace` root pyproject gains
`[tool.uv.workspace]` members listing the five fixture members; the
drifted-root rewrite in `test_the_parity_script_fails_on_a_drifted_workspace`
likewise (or it will trip the missing-section refusal).

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/scripts/test_version_sync.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/check_version_parity.py tests/scripts/test_version_sync.py
git commit -m "fix(scripts): version parity derives checked pyprojects from the workspace"
```

### Task 2: Verify and PR

**Files:**
- Modify: none planned. Note: `check_version_parity.py` runs in both verify tiers — `--changed` on this branch exercises derivation against the real root pyproject end-to-end.

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`, then `--default`
(clear `.mypy_cache` first if spurious errors appear) and report actual
outcomes.

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main
--head-ref origin/opencode/2026-12-11-round-050`; check `body-truth`;
update the draft PR from the plan commit.
