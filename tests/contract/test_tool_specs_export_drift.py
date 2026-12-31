"""The browser's copy of the tool contract must match the Python contract.

``apps/studio/src/bff/chat/toolSpecs.generated.json`` is what the browser
assistant reads to decide whether a tool needs consent. A stale copy would let
the browser run an acting tool without asking, or ask when the contract says the
tool only reads. The file is generated; this test fails when it drifts.
"""

from __future__ import annotations

from scripts.export_tool_specs import OUTPUT_PATH, render


def test_generated_tool_specs_match_the_contract() -> None:
    assert OUTPUT_PATH.exists(), (
        "apps/studio/src/bff/chat/toolSpecs.generated.json is missing; "
        "run `uv run python scripts/export_tool_specs.py`"
    )
    committed = OUTPUT_PATH.read_text(encoding="utf-8")
    assert committed == render(), (
        "apps/studio/src/bff/chat/toolSpecs.generated.json is stale; "
        "run `uv run python scripts/export_tool_specs.py`"
    )
