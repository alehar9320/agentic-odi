"""No two files in one directory may differ only by filename case.

Regression guard: ``StudyComparison.tsx`` beside ``studyComparison.ts`` made
``tsc`` fail with TS1261 on case-insensitive filesystems (every macOS
checkout), while Linux CI stayed green because ext4 is case-sensitive. The
macOS release build runs the same ``tsc -b`` on a case-insensitive runner,
so the collision also broke the desktop build pipeline. This scan runs on
any filesystem and fails wherever the collision is introduced.

Two hazards are guarded:

- full-name fold collisions (``Foo.py`` beside ``foo.py``) cannot even be
  checked out cleanly on a case-insensitive filesystem;
- module-stem fold collisions (``StudyComparison.tsx`` beside
  ``studyComparison.ts``) are ambiguous to extension-resolving importers.

Same-stem pairs with unrelated extensions (``favicon.ico``/``.svg``) are
neither hazard and stay allowed.
"""

from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

SKIP_DIRS = {".git", ".venv", "__pycache__", "dist", "node_modules", "target"}

MODULE_SUFFIXES = {".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"}


def case_collisions(root: Path) -> list[tuple[str, ...]]:
    """Groups of paths under ``root`` that collide on case-insensitive filesystems."""
    full_names: dict[tuple[str, str], list[str]] = {}
    module_stems: dict[tuple[str, str], list[str]] = {}
    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(root)
        if any(part in SKIP_DIRS for part in rel.parts):
            continue
        directory = str(rel.parent).lower()
        full_names.setdefault((directory, path.name.lower()), []).append(str(rel))
        if path.suffix.lower() in MODULE_SUFFIXES:
            module_stems.setdefault((directory, path.stem.lower()), []).append(str(rel))
    return [tuple(paths) for paths in full_names.values() if len(paths) > 1] + [
        tuple(paths) for paths in module_stems.values() if len(paths) > 1
    ]


def test_case_collision_detector_flags_stem_case_twins(tmp_path):
    (tmp_path / "StudyComparison.tsx").write_text("", encoding="utf-8")
    (tmp_path / "studyComparison.ts").write_text("", encoding="utf-8")
    assert case_collisions(tmp_path) == [("StudyComparison.tsx", "studyComparison.ts")]


def test_case_collision_detector_flags_full_name_case_twins(tmp_path):
    (tmp_path / "Foo.py").write_text("", encoding="utf-8")
    (tmp_path / "foo.py").write_text("", encoding="utf-8")
    # On a case-insensitive filesystem the two writes land on one file, so
    # the hazard cannot be constructed there at all; on a case-sensitive one
    # the detector must name the pair.
    if len(list(tmp_path.iterdir())) == 2:
        assert case_collisions(tmp_path) == [("Foo.py", "foo.py")]


def test_case_collision_detector_allows_same_stem_unrelated_extensions(tmp_path):
    (tmp_path / "favicon.ico").write_text("", encoding="utf-8")
    (tmp_path / "favicon.svg").write_text("", encoding="utf-8")
    assert case_collisions(tmp_path) == []


def test_repository_has_no_case_colliding_filenames():
    assert case_collisions(ROOT) == []
