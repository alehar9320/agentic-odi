"""No two tracked paths may differ only by letter case.

The macOS desktop build failed on Apple Silicon with TS1261 while Linux CI stayed
green: `studyComparison.ts` sat next to `StudyComparison.tsx`, which is legal on a
case-sensitive checkout and ambiguous on case-insensitive APFS. `tsc` sees one
module spelled two ways and refuses to compile. Both shapes are guarded here —
whole paths that fold together, and sibling source modules whose stems fold
together under different extensions.
"""

from __future__ import annotations

import posixpath
import subprocess
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SOURCE_SUFFIXES = frozenset({".ts", ".tsx", ".js", ".jsx", ".mjs", ".css"})


def _tracked_paths() -> list[str]:
    output = subprocess.check_output(["git", "ls-files", "-z"], text=True, cwd=ROOT)
    return [path for path in output.split("\0") if path]


def _collisions(groups: dict[tuple[str, ...], list[str]]) -> dict[tuple[str, ...], list[str]]:
    return {key: paths for key, paths in groups.items() if len(paths) > 1}


def _full_path_collisions(paths: list[str]) -> dict[tuple[str, ...], list[str]]:
    groups: dict[tuple[str, ...], list[str]] = defaultdict(list)
    for path in paths:
        groups[(path.casefold(),)].append(path)
    return _collisions(groups)


def _stem_collisions(paths: list[str]) -> dict[tuple[str, ...], list[str]]:
    groups: dict[tuple[str, ...], list[tuple[str, str]]] = defaultdict(list)
    for path in paths:
        name = posixpath.basename(path)
        stem, suffix = posixpath.splitext(name)
        if name.count(".") != 1 or suffix not in SOURCE_SUFFIXES:
            continue
        groups[(posixpath.dirname(path).casefold(), stem.casefold())].append((stem, path))
    return {
        key: [path for _, path in members]
        for key, members in groups.items()
        if len({stem for stem, _ in members}) > 1
    }


def test_no_two_tracked_paths_differ_only_by_casing() -> None:
    collisions = _full_path_collisions(_tracked_paths())
    assert not collisions, (
        "These tracked paths differ only by letter case, so a case-insensitive "
        f"checkout cannot hold both: {sorted(collisions.values())}. Rename one."
    )


def test_no_sibling_source_modules_share_a_case_folded_stem() -> None:
    """`foo.ts` next to `Foo.tsx` is the shape that broke the macOS build."""
    collisions = _stem_collisions(_tracked_paths())
    assert not collisions, (
        "These sibling modules resolve to one name on a case-insensitive "
        f"filesystem (TS1261 on macOS): {sorted(collisions.values())}. Rename one."
    )


def test_identical_stem_spellings_across_extensions_are_not_collisions() -> None:
    assert _stem_collisions(["src/Button.tsx", "src/Button.css"]) == {}


def test_different_stem_casings_across_extensions_are_flagged() -> None:
    collisions = _stem_collisions(["src/button.ts", "src/Button.tsx"])
    assert list(collisions.values()) == [["src/button.ts", "src/Button.tsx"]]
