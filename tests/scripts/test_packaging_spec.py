"""The PyInstaller spec must never exclude a module bundled code imports.

Round 46: ``odi.spec`` excluded ``openai`` while hidden-importing
``agentic_odi_cli.chat``, which imports ``openai`` at module load - so the
bundled binary crashed on its primary `chat` entry point. This invariant
pins the general shape: no ``_excludes`` entry may be a top-level import
of any bundled source tree.
"""

from __future__ import annotations

import ast
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SPEC = ROOT / "packaging" / "pyinstaller" / "odi.spec"
BUNDLED_ROOTS = (
    ROOT / "apps" / "cli" / "src",
    ROOT / "packages" / "core" / "src",
    ROOT / "packages" / "connectors" / "src",
)


def _spec_excludes() -> set[str]:
    tree = ast.parse(SPEC.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and any(
            isinstance(target, ast.Name) and target.id == "_excludes" for target in node.targets
        ):
            assert isinstance(node.value, ast.List)
            return {
                str(element.value)
                for element in node.value.elts
                if isinstance(element, ast.Constant)
            }
    raise AssertionError("_excludes not found in odi.spec")


def _top_level_imports(root: Path) -> set[str]:
    names: set[str] = set()
    for path in root.rglob("*.py"):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in tree.body:
            if isinstance(node, ast.Import):
                names.update(alias.name.split(".")[0] for alias in node.names)
            elif isinstance(node, ast.ImportFrom) and node.module:
                names.add(node.module.split(".")[0])
    return names


def test_spec_excludes_no_top_level_import_of_bundled_modules() -> None:
    excluded = _spec_excludes()
    imported: set[str] = set()
    for root in BUNDLED_ROOTS:
        imported |= _top_level_imports(root)

    assert excluded.isdisjoint(imported), (
        f"odi.spec excludes modules that bundled code imports at module load: "
        f"{sorted(excluded & imported)}"
    )
