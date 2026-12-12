# Round 65 (provenance branch head) Implementation Plan

**Goal:** `classify` recognises agent-led branch forms (`tool-…`, `tool_…`, `toolCamel…`) as 🤖 agent.

**Spec:** `docs/superpowers/specs/2026-12-11-round-065-provenance-branch-head-design.md`

## Global Constraints
- Screened rounds 1–64 (pr_provenance untouched; distinct from round-62 pr_triage site).
- TDD: RED pins first (claude-fix-x/codex_fix/claudeFix/agent-work-123 → human today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `tests/scripts/test_pr_provenance.py`: agent branch forms → AGENT; preserved-human forms (agency-redesign, amplifier-fix, feat/agent-settings, fix/claude-thing) → HUMAN.
- [ ] Run RED: `uv run pytest tests/scripts/test_pr_provenance.py tests/scripts/test_pr_labels.py -q`.
- [ ] GREEN in `scripts/pr_provenance.py`: `_branch_head_tokens()` (split head on non-alphanumerics + camelCase boundaries); first token ∈ `AGENT_BRANCH_PREFIXES` → AGENT; update classify branch check + comment.
- [ ] Run GREEN (provenance + labels suites); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
