"""Contract tests for the quota-aware factory-pipeline Antigravity skill."""

from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SKILL = ROOT / ".agents" / "skills" / "factory-pipeline" / "SKILL.md"


def test_factory_pipeline_skill_contract() -> None:
    assert SKILL.is_file()
    text = SKILL.read_text(encoding="utf-8")
    assert "name: factory-pipeline" in text
    for gear in ("high", "balanced", "frugal"):
        assert gear in text
    assert "Circuit Breaker" in text
    assert "No-Orchestrator Fallback" in text
    assert "never merge" in text.lower()
    assert "jules" not in text.lower()
