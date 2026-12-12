# Round 65 — Agent branch forms `claude-fix-…` classify as human (triage fast-path)

## The flaw

`scripts/pr_provenance.py::classify` (line 92) detects agent branches only
when the text before the first `/` is *exactly* a known prefix:

```python
if (branch or "").split("/", 1)[0].lower() in AGENT_BRANCH_PREFIXES:
```

Agents push on the owner's account (module docstring), so branch + commit
identity are the provenance signal, and `👤 human` is the dangerous answer:
`pr_triage.triage` vets human-authored PRs immediately. Reproduced
first-hand on `origin/main`:

- `claude-fix-x` → 👤 human
- `codex_fix` → 👤 human
- `agent-work-123` → 👤 human
- `claudeFix` → 👤 human

Only slash forms (`claude/fix-x`) are caught. An agent PR on any of these
branches is labelled human and gated without the AI rules (low-risk/XL and
high-risk checks never run).

## Root cause

Branch-head comparison was exact-string membership on the pre-slash segment,
not tokenization. Agent branch naming varies by tool (`tool/…`, `tool-…`,
`tool_…`, `toolCamel…`); the first *token* is the stable signal, the exact
segment string is not.

## Decision

Tokenize the branch head (text before the first `/`) on non-alphanumeric
delimiters and camelCase boundaries; agent iff the **first** token is a
known agent prefix.

- Catches: `claude/fix`, `claude-fix`, `codex_fix`, `claudeFix`,
  `agent-work-123`, `openhands-workspace-x`.
- Preserves human pins: `agency-redesign` (first token `agency` ≠ `agent`),
  `amplifier-fix` (`amp` ≠ `amplifier`), `feat/agent-settings` (head token
  `feat`), `patch-1-…`, `fix/…`, `fix/claude-thing`.
- First-token (not any-token) rule keeps feature branches *about* agents
  human while treating tool-led branches as agent-authored — fail-safe for
  the triage gate, no substring guessing.

## Non-goals

- No change to login/commit-identity matching (`_AGENT_PATTERN` word
  boundaries stay; pinned by tests, e.g. `amp` in `example`).
- No new agent tokens/prefixes.
- No change to `classify` signature or label values.

## Reuse

- Existing `AGENT_BRANCH_PREFIXES` set, reused as the first-token allowlist.
- Existing provenance test suite extended with branch-form pins.
- Screened rounds 1–64: no round touched `pr_provenance.py` (round 62
  touched `pr_triage.py` precedence; provenance feeds it but is a distinct
  site).
