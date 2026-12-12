# Round 52 (read_cli blindness) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** `extract.read_cli` returns the real command tree (all top-level commands incl. Typer groups, with their subcommands) by introspecting the live Typer app, pinned by an equality test against the live tree.

**Architecture:** Rewrite `read_cli` in `website/tools/extract.py` around `typer.main.get_command(app)`: sorted top-level entries `{name, help, subcommands:[{name, help}]}` from each command's `commands` mapping. `cli_py` parameter retained for compatibility. No other extract functions touched.

**Tech Stack:** Python 3.10+, Typer/click (existing deps), pytest (`website/tests/test_generated.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-052-read-cli-blindness-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–51 hunks (verified: no round branch touched `website/tools/extract.py`).
- Reuse ladder: `doc_check.cli_command_tree` introspection pattern; existing output shape. No new dependency. Provenance: in-repo precedent.
- TDD: RED test watched failing first (25 missing commands, phantom `tools`, empty subcommands).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- `read_cli` top-level names == live tree's 42 names (no phantom `tools`).
- Every live group's subcommand names == extractor's subcommands for that group.
- Existing consumer tests (`test_generated` cli-reference, `test_content_sync`) pass against the truthful tree (docs/cli.md already covers all commands via its own guard).
- Help strings come from live command objects (non-empty where defined).

---

### Task 1: RED test in `test_generated.py`

**Files:**
- Modify: `website/tests/test_generated.py` (near the CLI-reference test at ~line 107)

**Interfaces:**
- Consumes: `extract.read_cli`, live Typer tree via `typer.main.get_command`.
- Produces: failing extractor↔live-tree equality pin.

- [ ] **Step 1: Write the failing test**

```python
def test_read_cli_matches_the_live_typer_tree():
    from typer.main import get_command
    from agentic_odi_cli.cli import app

    live = get_command(app)
    extracted = extract.read_cli(ROOT / "apps" / "cli" / "src" / "agentic_odi_cli" / "cli.py")

    assert [c["name"] for c in extracted] == sorted(live.commands)
    by_name = {c["name"]: c for c in extracted}
    for name, command in live.commands.items():
        live_subs = sorted(getattr(command, "commands", {}) or {})
        assert [s["name"] for s in by_name[name]["subcommands"]] == live_subs
```

- [ ] **Step 2: Run test to verify it fails**

Run: `uv run pytest website/tests/test_generated.py -q -k read_cli`
Expected: FAIL — 25 live names missing, phantom `tools`, subcommands empty.

- [ ] **Step 3: Implement live-tree introspection**

`extract.py` `read_cli`: build from `get_command(app)` (lazy import inside
function, doc_check pattern); sorted names; help via `getattr(cmd, "help",
None) or ""`; one-level subcommands from each child's `commands` mapping;
keep signature/output shape. Remove now-unused AST command-walk code
(keep `_kwarg` if other functions use it — check).

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest website/tests/test_generated.py website/tests/test_content_sync.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add website/tools/extract.py website/tests/test_generated.py
git commit -m "fix(website): read_cli mirrors the live Typer tree instead of an AST guess"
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
--head-ref origin/opencode/2026-12-11-round-052`; check `body-truth`;
update the draft PR from the plan commit.
