# Round 38 (ai-merge-safe paginated files) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** `compute_ai_merge_label` flattens the workflow's nested `--paginate --slurp` files payload via `pr_labels._pages`, so size/sensitive/dependency/protected-deletion gates evaluate real entries in production shape; clean small nested payloads still earn the label.

**Architecture:** One normalization at the top of `compute_ai_merge_label`: `files = _pages(facts.get("files") or [])` (import `_pages` from `pr_labels` beside existing imports). No workflow change.

**Tech Stack:** Python 3.10+, pytest (`tests/scripts/test_pr_ai_merge.py`, `test_pr_ai_merge_workflow.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-038-ai-merge-safe-pages-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–37 hunks (verified: no round branch touched `scripts/pr_ai_merge.py`; pr-risk/`pr_labels.py` flattening is the precedent source, not a prior fix).
- Reuse ladder: `pr_labels._pages` (already imported-from); existing flat fixtures as regression base. No new dependency. Provenance: in-repo precedent.
- TDD: RED tests watched failing first (nested payload computes `ai-merge-safe`).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- Nested pages with workflow-file +9000, dependency change, and page-2 protected deletion → no label.
- Nested pages, clean and small → label still granted (no over-refusal).
- Flat fixtures unchanged (all existing gate tests green).
- Empty/missing files still fail only via size gate semantics as today (XS of nothing passes size; other gates decide) — `_pages([]) == []`.

---

### Task 1: RED tests in `test_pr_ai_merge.py`

**Files:**
- Modify: `tests/scripts/test_pr_ai_merge.py` (follow existing facts-fixture helpers)

**Interfaces:**
- Consumes: `compute_ai_merge_label`.
- Produces: failing nested-pages pins.

- [ ] **Step 1: Write the failing tests**

```python
def test_paginated_files_payload_does_not_bypass_gates():
    facts = _facts(files=[
        [{"filename": ".github/workflows/ci.yml", "status": "modified", "additions": 9000, "deletions": 0},
         {"filename": "pyproject.toml", "status": "modified", "additions": 5, "deletions": 5}],
        [{"filename": "website/tools/build_site.py", "status": "removed", "additions": 0, "deletions": 100}],
    ])
    assert compute_ai_merge_label(facts, PROTECTED) == set()

def test_paginated_clean_small_files_still_earn_the_label():
    facts = _facts(files=[[{"filename": "docs/x.md", "status": "modified", "additions": 3, "deletions": 1}]])
    assert compute_ai_merge_label(facts, PROTECTED) == {"ai-merge-safe"}
```
(adapt `_facts` to the file's existing helper/protected-text convention.)

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/scripts/test_pr_ai_merge.py -q`
Expected: FAIL — nested payload computes `{'ai-merge-safe'}`.

- [ ] **Step 3: Implement flattening**

`scripts/pr_ai_merge.py`: import `_pages` from `pr_labels`; in
`compute_ai_merge_label`, `files = _pages(facts.get("files") or [])`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/scripts/test_pr_ai_merge.py tests/scripts/test_pr_ai_merge_workflow.py tests/scripts/test_pr_ai_merge_act.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/pr_ai_merge.py tests/scripts/test_pr_ai_merge.py
git commit -m "fix(scripts): ai-merge-safe gates evaluate the paginated files payload"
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
--head-ref origin/opencode/2026-12-11-round-038`; check `body-truth`;
update the draft PR from the plan commit.
