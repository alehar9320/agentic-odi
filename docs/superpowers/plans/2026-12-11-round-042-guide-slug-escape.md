# Round 42 (guide slug escape) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** Crafted guide slugs (`../../../pwned`, absolute, malformed, duplicate) are refused at `collect_guides` time, and `build_site.build()` refuses any rendered name resolving outside the output directory before deleting/writing anything.

**Architecture:** Slug regex `^[a-z0-9]+(?:-[a-z0-9]+)*$` + uniqueness check in `docs_index.collect_guides` (ValueError naming source); containment pre-pass in `build_site.build()` resolving each `safe_out / name` with `is_relative_to(safe_out)` before rmtree/write.

**Tech Stack:** Python 3.10+, pytest (`website/tests/test_generated.py`, docs-index script tests).

**Spec:** `docs/superpowers/specs/2026-12-11-round-042-guide-slug-escape-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–41 hunks (round 39 guarded the out *directory*; this round guards per-file *names* and slug shape — distinct sites).
- Reuse ladder: collect_guides' existing ValueError pattern; `is_relative_to` containment idiom from studio-api SPA fallback. No new dependency. Provenance: n/a.
- TDD: RED tests watched failing first (stubbed render writes outside `--out`; crafted slug collects cleanly).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs. Never run the escape repro against real paths — tmp sandboxes only.

## Review Focus

- Escaping rendered name (`docs/../../../pwned/index.html`): `build()` raises `ValueError` before any deletion/write; outside file never created; previous output intact.
- Absolute rendered name: refused the same way.
- `collect_guides` with crafted/duplicate slug front matter: `ValueError` naming the source (unit-level via monkeypatched DOCS_DIR or direct helper if factored).
- All 24 current guides still collect; normal builds + `--check` unchanged (existing pins green).

---

### Task 1: RED tests (build containment + slug validation)

**Files:**
- Modify: `website/tests/test_generated.py`; docs-index test module (locate via `collect_guides` references in `tests/`)

**Interfaces:**
- Consumes: `build_site.build` with monkeypatched `_render_site`; `docs_index.collect_guides`.
- Produces: failing pins for escape refusal and slug validation.

- [ ] **Step 1: Write the failing tests**

```python
def test_build_refuses_rendered_name_escaping_out_dir(tmp_path, monkeypatch):
    out = tmp_path / "out"
    monkeypatch.setattr(build_site, "_render_site", lambda: {"docs/../../../pwned/index.html": b"PWNED"})
    with pytest.raises(ValueError, match="escapes|outside"):
        build_site.build(out)
    assert not (tmp_path / "pwned" / "index.html").exists()
```
Slug validation: point `collect_guides` at a temp docs dir (monkeypatch
`DOCS_DIR`) containing one guide with `slug: "../../../pwned"` front
matter → `ValueError`; duplicate-slug pair → `ValueError`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest website/tests/test_generated.py -q -k "escap or slug"` (+ docs-index test module)
Expected: FAIL — build writes outside the out dir; crafted slug collects cleanly.

- [ ] **Step 3: Implement validation + containment**

`docs_index.py`: slug regex + uniqueness in `collect_guides` (after
virtual pages are added, check the full list; error names source).
`build_site.py`: containment pre-pass in `build()` before `rmtree`,
refusing names whose resolved target is not `is_relative_to(safe_out)`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest website/tests/test_generated.py -q` + docs-index suites.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/docs_index.py website/tools/build_site.py website/tests/test_generated.py tests/scripts/test_docs_index.py
git commit -m "fix(website): guide slugs cannot escape the build output directory"
```

### Task 2: Verify and PR

**Files:**
- Modify: none planned. Note: `docs_index --check` runs in both verify tiers — the stricter collection must keep all 24 current guides green.

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`, then `--default`
(clear `.mypy_cache` first if spurious errors appear) and report actual
outcomes.

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main
--head-ref origin/opencode/2026-12-11-round-042`; check `body-truth`;
update the draft PR from the plan commit.
