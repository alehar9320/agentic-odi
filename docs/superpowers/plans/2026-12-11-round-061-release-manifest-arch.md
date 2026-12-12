# Round 61 (release manifest arch) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:running-strong (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** `select_artifact` returns `None` (never another arch's bundle) when a key defines arch tokens but no candidate matches them, trying later suffixes first; `_entries_from_discovery` removes each chosen bundle from the candidate pool so one artifact cannot back two platform entries.

**Architecture:** In `select_artifact`'s suffix loop: arch-filter hits, return first arch hit, else `continue` to next suffix, else fall through to `None` (legacy keys keep `hits[0]`). In `_entries_from_discovery`: maintain mutable `names` pool, `names.remove(name)` after each selection.

**Tech Stack:** Python 3.10+, pytest (`tests/scripts/test_release_manifest.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-061-release-manifest-arch-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–60 hunks (verified: no round branch touched `release_manifest.py`).
- Reuse ladder: `PLATFORM_ARCH_TOKENS` tables; existing suffix loop. No new dependency. Provenance: n/a.
- TDD: RED tests watched failing first (wrong-arch bundle returned; one bundle double-assigned).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- Intel key with only an aarch64 bundle → `None`; ARM key with only x86_64 → `None`; archless bundle → `None` for arch-token keys.
- Arch match on a later suffix (`.dmg`) still found when `.app.tar.gz` hits are wrong-arch.
- Discovery with one archless mac bundle aborts naming the platform instead of double-assigning; correctly named per-arch bundles still discover all platforms.
- Legacy (non-mac) keys unchanged: first suffix match wins.

---

### Task 1: RED tests in `test_release_manifest.py`

**Files:**
- Modify: `tests/scripts/test_release_manifest.py` (follow existing `select_artifact`/discovery fixtures; update darwin fixture names only in the GREEN commit if they encoded the fallback)

**Interfaces:**
- Consumes: `release_manifest.select_artifact`, `_entries_from_discovery`.
- Produces: failing pins for wrong-arch selection and bundle reuse.

- [ ] **Step 1: Write the failing tests**

```python
def test_select_artifact_never_returns_another_archs_bundle():
    assert release_manifest.select_artifact("darwin-x86_64", ["s_aarch64.app.tar.gz"], (".app.tar.gz", ".dmg")) is None
    assert release_manifest.select_artifact("darwin-aarch64", ["s_x86_64.app.tar.gz"], (".app.tar.gz", ".dmg")) is None
    assert release_manifest.select_artifact("darwin-x86_64", ["Studio.app.tar.gz"], (".app.tar.gz", ".dmg")) is None

def test_discovery_does_not_reuse_one_bundle_for_both_mac_arches(tmp_path):
    for name in ["Studio.app.tar.gz", "app.AppImage", "app.exe"]:
        (tmp_path / name).write_text("x"); (tmp_path / f"{name}.sig").write_text("sig")
    with pytest.raises(SystemExit, match="darwin"):
        release_manifest._entries_from_discovery(tmp_path, "o/r", "v1.0.0")
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/scripts/test_release_manifest.py -q`
Expected: FAIL — wrong-arch bundle returned; archless bundle assigned to both mac keys.

- [ ] **Step 3: Implement strict arch selection + pool exclusion**

`release_manifest.py`: suffix loop continues past non-matching arch
hits (return `None` after loop for arch-token keys instead of
`hits[0]`); discovery removes chosen names from the candidate pool.
Update any existing darwin fixtures that relied on archless fallback
to arch-accurate bundle names.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/scripts/test_release_manifest.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/release_manifest.py tests/scripts/test_release_manifest.py
git commit -m "fix(scripts): release manifest never hands a platform another arch's bundle"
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
--head-ref origin/opencode/2026-12-11-round-061`; check `body-truth`;
update the draft PR from the plan commit.
