"""Contract tests for the synchronous land-pr-queue Antigravity skill."""

from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SKILL = ROOT / ".agents" / "skills" / "land-pr-queue" / "SKILL.md"


def test_land_pr_queue_skill_contract() -> None:
    assert SKILL.is_file()
    text = SKILL.read_text(encoding="utf-8")
    lower = text.lower()

    assert "name: land-pr-queue" in text
    assert "description: use when" in lower

    # Governance & authorization
    assert "explicit" in lower and "authorization" in lower
    assert "danger zone" in lower
    assert "constitution.md" in lower

    # Synchronous durability & non-dot worktree invariant
    assert ".superpowers/pr-queue/" in text
    assert ".worktrees/" in text  # explicitly forbidden in favor of non-dot paths
    assert "pr-worktrees/pr-" in text
    assert "--force-with-lease=refs/heads/" in text
    assert "gh run watch" in text

    # Subagent delegation, circuit breaker, fallback, and no-cheat rules
    assert "flash" in text
    assert "circuit breaker" in lower
    assert "no-orchestrator fallback" in lower
    assert "jules" not in lower
