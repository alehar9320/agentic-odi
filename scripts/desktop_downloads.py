"""Desktop download links, generated from a committed snapshot (#1703).

The desktop assets a release actually publishes are the only desktop links the
README and the landing page may show. Hand-written badges pointed at macOS and
Windows builds that no release ever produced, so every one of them returned 404.

``website/content/desktop_downloads.json`` is the single source of truth: a
committed snapshot of one release's desktop asset filenames. This module turns
it into the README block and into the landing page's ``desktop_downloads``
context, and says out loud which platforms the release does not ship.

Run locally with::

    uv run python scripts/desktop_downloads.py --write   # refresh the README block
    uv run python scripts/desktop_downloads.py --check   # fail if it is stale

After a release, copy the new release's desktop asset filenames and version into
``website/content/desktop_downloads.json``, then run ``--write`` and ``--check``.
Because ``check_snapshot`` compares the snapshot against
``.release-please-manifest.json``, a release pull request that bumps the manifest
without updating the snapshot fails the check loudly instead of shipping dead
links. The same recipe is repeated in ``docs/installation.md``.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections.abc import Iterable
from pathlib import Path
from typing import Any
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[1]
REPO = "alehar9320/agentic-odi"
SNAPSHOT_PATH = ROOT / "website" / "content" / "desktop_downloads.json"
README_PATH = ROOT / "README.md"
MANIFEST_PATH = ROOT / ".release-please-manifest.json"
README_BEGIN = "<!-- BEGIN GENERATED: desktop-downloads -->"
README_END = "<!-- END GENERATED: desktop-downloads -->"

# Suffix -> (key, platform, label). Order here is the entry order.
_SUFFIXES: tuple[tuple[str, str, str, str], ...] = (
    (".deb", "linux-deb", "Linux", "Linux (.deb)"),
    (".appimage", "linux-appimage", "Linux", "Linux (.AppImage)"),
    (".dmg", "macos-dmg", "macOS", "macOS (.dmg)"),
    (".exe", "windows-exe", "Windows", "Windows (.exe)"),
    (".msi", "windows-msi", "Windows", "Windows (.msi)"),
)
PLATFORMS: tuple[str, ...] = ("Linux", "macOS", "Windows")
_KEY_ORDER = {key: index for index, (_, key, _, _) in enumerate(_SUFFIXES)}

# A desktop link that cannot resolve: an asset no release publishes, or a
# desktop asset reached through ``releases/latest/download/``.
_DEAD_DESKTOP_LINK_RE = re.compile(
    r"https://\S*?"
    r"(?:"
    r"(?:Living\.Studio_|Living%20Studio_)\S*?\.(?:dmg|exe|msi)"
    r"|releases/latest/download/\S*?\.(?:dmg|exe|msi|AppImage|deb)"
    r")"
)


def _desktop_suffix(name: str) -> str | None:
    """The desktop suffix of an asset name, or None for anything else."""
    lowered = name.lower()
    if lowered.endswith(".sig") or lowered.endswith(".sha256"):
        return None
    for suffix, *_ in _SUFFIXES:
        if lowered.endswith(suffix):
            return suffix
    return None


def select_desktop_downloads(version: str, asset_names: Iterable[str]) -> dict[str, Any]:
    """Pick the one download per platform the release actually published."""
    chosen: dict[str, dict[str, Any]] = {}
    for name in sorted(asset_names):
        suffix = _desktop_suffix(name)
        if suffix is None:
            continue
        _, key, platform, label = next(row for row in _SUFFIXES if row[0] == suffix)
        if key in chosen:
            continue
        # A .msi is only the Windows download when no .exe exists; resolving
        # that after the loop keeps the "first in name order" rule intact.
        if key == "windows-msi" and "windows-exe" in chosen:
            continue
        chosen[key] = {
            "key": key,
            "platform": platform,
            "asset": name,
            "url": (
                f"https://github.com/{REPO}/releases/download/"
                f"v{version}/{quote(name)}"
            ),
            "label": label,
        }
    entries = [chosen[key] for key in sorted(chosen, key=lambda k: _KEY_ORDER[k])]
    covered = {entry["platform"] for entry in entries}
    missing = [platform for platform in PLATFORMS if platform not in covered]
    return {
        "entries": entries,
        "missing_platforms": missing,
        "missing_note": _missing_note(version, missing),
    }


def _missing_note(version: str, missing: list[str]) -> str | None:
    if not missing:
        return None
    if len(missing) == len(PLATFORMS):
        return f"Desktop builds are not published for v{version} yet."
    joined = " and ".join(missing)
    return f"{joined} desktop builds are not published for v{version} yet."


def _manifest_version(root: Path = ROOT) -> str | None:
    try:
        data = json.loads((root / MANIFEST_PATH.name).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    version = data.get(".")
    return version if isinstance(version, str) else None


def _read_snapshot(root: Path) -> tuple[str, list[str]]:
    """The snapshot's version and asset names; raises ValueError when unusable."""
    path = root / SNAPSHOT_PATH.relative_to(ROOT)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError as error:
        raise ValueError(f"{path} is missing") from error
    except OSError as error:
        raise ValueError(f"{path} could not be read: {error}") from error
    except ValueError as error:
        raise ValueError(f"{path} is not valid JSON: {error}") from error
    if not isinstance(data, dict):
        raise ValueError(f"{path} must hold a JSON object")
    version = data.get("version")
    assets = data.get("assets")
    if not isinstance(version, str):
        raise ValueError(f"{path} has no string 'version'")
    if not isinstance(assets, list) or not all(isinstance(a, str) for a in assets):
        raise ValueError(f"{path} has no 'assets' list of strings")
    return version, assets


def load_snapshot(root: Path = ROOT) -> dict[str, Any]:
    """The snapshot turned into downloads; exits with a clear message if invalid."""
    try:
        version, assets = _read_snapshot(root)
    except ValueError as error:
        raise SystemExit(str(error)) from error
    return select_desktop_downloads(version, assets)


def check_snapshot(root: Path = ROOT) -> list[str]:
    """Problems with the snapshot, as messages rather than exceptions.

    A release that ships only some platforms is not a problem: that is the
    state the missing-platform note exists to describe.
    """
    try:
        version, assets = _read_snapshot(root)
    except ValueError as error:
        return [str(error)]
    problems: list[str] = []
    manifest = _manifest_version(root)
    if manifest is not None and manifest != version:
        problems.append(
            f"{SNAPSHOT_PATH.name} says version {version}, but "
            f".release-please-manifest.json says {manifest}; update the snapshot"
        )
    for name in assets:
        if f"_{version}_" not in name:
            problems.append(
                f"{SNAPSHOT_PATH.name} lists {name}, which is not a {version} asset"
            )
        elif _desktop_suffix(name) is None:
            problems.append(
                f"{SNAPSHOT_PATH.name} lists {name}, which is not a desktop asset"
            )
    return problems


def render_readme_block(result: dict[str, Any], version: str) -> str:
    """The text between the README markers."""
    if result["entries"]:
        links = " · ".join(
            f"[{entry['label']}]({entry['url']})" for entry in result["entries"]
        )
        lines = [f"Desktop builds for v{version}: {links}"]
    else:
        lines = [f"No desktop builds are published for v{version} yet."]
    if result["missing_note"] is not None:
        lines.append(f"{result['missing_note']} See #89 and #573.")
    return "\n".join(lines)


def _marker_bounds(text: str) -> tuple[int, int] | None:
    start = text.find(README_BEGIN)
    if start < 0:
        return None
    end = text.find(README_END, start)
    if end < 0:
        return None
    return start, end


def check_readme(root: Path = ROOT) -> list[str]:
    """Problems with the README's generated desktop block."""
    path = root / README_PATH.relative_to(ROOT)
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as error:
        return [f"{path} could not be read: {error}"]
    problems: list[str] = []
    if text.count(README_BEGIN) != 1 or text.count(README_END) != 1:
        return [
            f"{path.name} must hold {README_BEGIN} and {README_END} exactly once; "
            "add the markers by hand"
        ]
    bounds = _marker_bounds(text)
    if bounds is None or bounds[1] < bounds[0]:
        return [f"{path.name} has the desktop download markers out of order"]
    start, end = bounds
    inner = text[start + len(README_BEGIN) : end].strip()
    try:
        version, assets = _read_snapshot(root)
    except ValueError as error:
        return [str(error)]
    expected = render_readme_block(
        select_desktop_downloads(version, assets), version
    ).strip()
    if inner != expected:
        problems.append(
            f"{path.name}'s desktop block is stale; run "
            "`python3 scripts/desktop_downloads.py --write`"
        )
    for match in _DEAD_DESKTOP_LINK_RE.findall(text):
        problems.append(
            f"{path.name} links {match}, which no release publishes; remove it"
        )
    return problems


def write_readme(root: Path = ROOT) -> None:
    """Replace the README block's text with the rendered block."""
    path = root / README_PATH.relative_to(ROOT)
    text = path.read_text(encoding="utf-8")
    bounds = _marker_bounds(text)
    if bounds is None:
        raise SystemExit(
            f"{path.name} has no {README_BEGIN} / {README_END} markers; "
            "add them by hand first"
        )
    start, end = bounds
    version, assets = _read_snapshot(root)
    block = render_readme_block(select_desktop_downloads(version, assets), version)
    updated = text[: start + len(README_BEGIN)] + f"\n{block}\n" + text[end:]
    path.write_text(updated, encoding="utf-8")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--check", action="store_true", help="fail if the block is stale")
    group.add_argument("--write", action="store_true", help="rewrite the README block")
    args = parser.parse_args(argv)

    if args.write:
        write_readme()
        return 0

    problems = check_snapshot() + check_readme()
    for problem in problems:
        print(problem, file=sys.stderr)
    if problems:
        return 1
    print("desktop downloads up to date")
    return 0


if __name__ == "__main__":
    sys.exit(main())
