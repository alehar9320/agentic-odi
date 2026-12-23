"""Write the browser assistant's copy of the tool contract.

``apps/studio/src/bff/chat/orchestrator.ts`` runs tools in the browser, where no
sidecar enforces the consent gate. It must pause on exactly the tools the
contract calls acting — no more, no fewer — so the effect map is generated from
``agentic_odi_core.contract.TOOL_SPECS`` and ``agentic_odi_core.consent``
instead of being hand-maintained on the TypeScript side.

Run after any change to a tool's effect:

    uv run python scripts/export_tool_specs.py

``tests/contract/test_tool_specs_export_drift.py`` fails when the committed
file disagrees with the contract.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

from agentic_odi_core.consent import ACTING_TOOLS
from agentic_odi_core.contract import TOOL_SPECS

REPO_ROOT = Path(__file__).resolve().parent.parent
OUTPUT_PATH = REPO_ROOT / "apps/studio/src/bff/chat/toolSpecs.generated.json"


def build_specs() -> list[dict[str, Any]]:
    """The declared surface, sorted by name so a diff means a real change."""
    return [
        {
            "name": name,
            "effect": TOOL_SPECS[name].effect.value,
            "needs_consent": name in ACTING_TOOLS,
        }
        for name in sorted(TOOL_SPECS)
    ]


def render() -> str:
    return json.dumps(build_specs(), indent=2) + "\n"


def main() -> int:
    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT_PATH.write_text(render(), encoding="utf-8")
    print(f"wrote {OUTPUT_PATH.relative_to(REPO_ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
