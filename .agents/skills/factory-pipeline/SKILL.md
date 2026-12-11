---
name: factory-pipeline
description: Use when executing a feature, bugfix, or GitHub issue end-to-end with quota-aware model routing instead of manually switching models.
---

# Factory Pipeline (Quota-Aware Execution)

Automates the `Intent -> Spec -> Verify Spec -> Atomic Implement -> QA` workflow in one Antigravity session, routing work across model tiers based on the active **Quota Gear** (`high`, `balanced`, or `frugal`, default `balanced`).

## Quota Gear Routing

Pass `gear: high | balanced | frugal` when invoking this skill (defaults to `balanced`):

| Stage | Output / Gate | `high` (>60% quota) | `balanced` (25–60%) | `frugal` (<25%) |
|---|---|---|---|---|
| 1. Intent -> Enhanced Prompt | 5-line problem + acceptance criteria | `pro` (inline) | `pro` (inline) | `flash` (inline) |
| 2. Atomic Plan | Exact file paths, diffs, test commands | `pro` (`subagent`) | `pro` (`subagent`) | `flash` (`subagent`) |
| 3. Spec Quality Gate | Pass/fail check vs `CONSTITUTION.md` & `reuse.md` | `pro` (`subagent`) | `flash` (`subagent`) | `flash_lite` checklist |
| 4. Atomic Implementation | Apply edits + run focused pytest | `flash` (`subagent`) | `flash_lite` (`subagent`) | `flash_lite` (`subagent`) |
| 5. QA vs. Spec & Intent | Review `git diff` + `verify.py --changed` | `pro` (`subagent`) | `flash` (`subagent`) | `flash` (diff-only) |
| **Max Parallel Builders** | — | `3` | `2` | `1` |
| **Circuit Breaker (Max Retries)** | Escalate to human or bump 1 tier | `2` | `1` | `1` |

## Execution Rules

1. **Circuit Breaker:** If an atomic `flash_lite` builder fails the same step more than the gear's max retries, stop immediately and either bump that single step to `flash` or escalate to the human maintainer. Never burn loops.
2. **No-Orchestrator Fallback:** If `invoke_subagent` is unavailable in the current harness (e.g., cloud agents or single-session CLIs), execute Stages 1–5 sequentially in the current session using the same stage gates and circuit breakers — never invent subagent tool calls.
3. **PR Handoff Contract:**
   - Open a pull request (never push to `main`, never merge — human-only merge approval is enforced).
   - Include `Closes #<issue>`, a `Reuses:` block, `uv run python scripts/verify.py --changed` output, and:
     `<!-- AGENT_METADATA {"has_breaking_changes": false, "agent_confidence": "high", "vendor": "antigravity", "quota_gear": "<gear>", "cost_usd": null} -->`
