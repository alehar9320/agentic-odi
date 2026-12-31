#!/usr/bin/env python3
"""Print the one version the workspace declares, or list every drift.

release-please bumps the root pyproject and every ``extra-files`` entry in
``release-please-config.json`` from the same tag, so all declared versions
must agree with ``.release-please-manifest.json``. A drift here is the bug
that shipped a desktop app reporting ``0.1.0`` at release ``0.12.0``.

``wrangler.jsonc`` carries the ``x-release-please-version`` marker on its
``vars.RELEASE_VERSION`` line, so release-please bumps the Worker's release
identity with the same tag; its value is still checked here, because the
generic updater only rewrites the line it is told about.

Parsed by hand rather than with ``tomllib`` because this must run on the
test matrix's Python 3.10 floor, where that module does not exist.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

BUILD_INFO = "apps/cli/src/agentic_odi_cli/_build_info.py"
STUDIO_PACKAGE_JSON = "apps/studio/package.json"
TAURI_CONF = "apps/studio/src-tauri/tauri.conf.json"
TAURI_CARGO = "apps/studio/src-tauri/Cargo.toml"
WRANGLER_CONF = "wrangler.jsonc"
README_CONF = "README.md"

_PROJECT_SECTION = re.compile(r"^\[project\]\s*$")
_WORKSPACE_SECTION = re.compile(r"^\[tool\.uv\.workspace\]\s*$")
_VERSION_LINE = re.compile(r'^version\s*=\s*"([^"]+)"\s*$')
_BUILD_INFO_VERSION = re.compile(r'^VERSION\s*=\s*"([^"]+)"')
# Unanchored, because the key sits inside `"vars": { ... }`, which may be
# written on one line or spread over several.
_WRANGLER_VERSION = re.compile(r'"RELEASE_VERSION"\s*:\s*"([^"]+)"')
# The README's per-platform archive links name the release in the file name
# (``odi_<version>_<os>_<arch>.tar.gz``); release-please does not bump them.
_README_LINK_VERSION = re.compile(r"odi_(\d+\.\d+\.\d+)_(?:linux|macos|windows)")
# The onboarding User-Agent must name the running build, so a literal version
# here is a claim the release cannot keep true.
CLI_SOURCE = "apps/cli/src"
_HARDCODED_USER_AGENT = re.compile(r"agentic-odi/\d")


def _declared_version(pyproject: Path) -> str:
    in_project = False
    for line in pyproject.read_text(encoding="utf-8").splitlines():
        if line.startswith("["):
            in_project = bool(_PROJECT_SECTION.match(line))
            continue
        if in_project:
            match = _VERSION_LINE.match(line)
            if match:
                return match.group(1)
    raise AssertionError(f"no [project] version in {pyproject}")


def _toml_value(toml_path: Path, table: str, key: str) -> str:
    section = re.compile(r"^\[" + re.escape(table) + r"\]\s*$")
    line_re = re.compile(rf'^{re.escape(key)}\s*=\s*"([^"]+)"\s*$')
    in_section = False
    for line in toml_path.read_text(encoding="utf-8").splitlines():
        if line.startswith("["):
            in_section = bool(section.match(line))
            continue
        if in_section:
            match = line_re.match(line)
            if match:
                return match.group(1)
    raise AssertionError(f"no {key} in [{table}] in {toml_path}")


def _json_value(json_path: Path, key: str) -> str:
    data = json.loads(json_path.read_text(encoding="utf-8"))
    try:
        return str(data[key])
    except KeyError as exc:
        raise AssertionError(f"no {key} in {json_path}") from exc


def _version_on_a_line(path: Path, pattern: re.Pattern[str], what: str) -> str:
    """Return the version ``pattern`` captures from the first line it matches.

    Uses ``search`` so a pattern anchors only where it says ``^``, which lets
    one key inside a nested object sit on the same line as its opening brace.
    """
    for line in path.read_text(encoding="utf-8").splitlines():
        match = pattern.search(line)
        if match:
            return match.group(1)
    raise AssertionError(f"no {what} in {path}")


def _readme_version(path: Path) -> str:
    """The one version every README download link names.

    The links are badge URLs, so the version is read out of the file names
    rather than out of a structured field. Links that disagree with each
    other are drift no single declared value can represent, so they fail
    here, by name.
    """
    versions = _README_LINK_VERSION.findall(path.read_text(encoding="utf-8"))
    if not versions:
        raise AssertionError(f"no download-link version in {path}")
    if len(set(versions)) != 1:
        raise AssertionError(
            f"inconsistent download-link versions in {path}: {sorted(set(versions))}"
        )
    return versions[0]


def _strip_toml_comment(line: str) -> str:
    """Drop a trailing ``#`` comment, keeping a ``#`` inside a quoted string.

    A comment may quote a path that is no longer a member ("was
    ``packages/oldpkg``"), and reading that quote as a member would fail the
    check on nothing worse than a comment.
    """
    quote = ""
    for index, char in enumerate(line):
        if quote:
            if char == quote:
                quote = ""
        elif char in "\"'":
            quote = char
        elif char == "#":
            return line[:index]
    return line


def _workspace_pyprojects(root: Path) -> tuple[str, ...]:
    """Root pyproject plus each declared workspace member's pyproject.

    Derived from ``[tool.uv.workspace] members`` in the root pyproject —
    the same declaration uv consumes — so a new member is parity-checked
    from day one instead of escaping via a stale hardcoded list. A
    missing section or members list fails loud rather than silently
    narrowing the checked set. Comments are ignored, and a glob member is
    refused: expanding one here would check nothing when the paths move.
    """
    root_pyproject = root / "pyproject.toml"
    in_workspace = False
    section_lines: list[str] = []
    found_section = False
    for line in root_pyproject.read_text(encoding="utf-8").splitlines():
        if line.startswith("["):
            if in_workspace:
                break
            in_workspace = bool(_WORKSPACE_SECTION.match(line))
            found_section = found_section or in_workspace
            continue
        if in_workspace:
            section_lines.append(line)
    if not found_section:
        raise AssertionError(f"no [tool.uv.workspace] section in {root_pyproject}")
    body = "\n".join(_strip_toml_comment(line) for line in section_lines)
    match = re.search(r"members\s*=\s*\[(.*?)\]", body, re.DOTALL)
    if not match:
        raise AssertionError(f"no [tool.uv.workspace] members in {root_pyproject}")
    members = re.findall(r"[\"']([^\"']+)[\"']", match.group(1))
    if not members:
        raise AssertionError(f"no [tool.uv.workspace] members in {root_pyproject}")
    for member in members:
        if any(char in member for char in "*?["):
            raise AssertionError(
                f"glob workspace member {member!r} in {root_pyproject}: glob members are not "
                "supported here, list each member path exactly as uv expands it"
            )
    return ("pyproject.toml", *(f"{member}/pyproject.toml" for member in members))


def released_version(root: Path) -> str:
    manifest = json.loads((root / ".release-please-manifest.json").read_text(encoding="utf-8"))
    return manifest["."]


def declared_versions(root: Path) -> list[tuple[str, str]]:
    """Every version the workspace declares, as ``(relative_path, version)``."""
    declared = [(rel, _declared_version(root / rel)) for rel in _workspace_pyprojects(root)]
    declared.append(
        (BUILD_INFO, _version_on_a_line(root / BUILD_INFO, _BUILD_INFO_VERSION, "VERSION"))
    )
    declared.append((STUDIO_PACKAGE_JSON, _json_value(root / STUDIO_PACKAGE_JSON, "version")))
    declared.append((TAURI_CONF, _json_value(root / TAURI_CONF, "version")))
    declared.append((TAURI_CARGO, _toml_value(root / TAURI_CARGO, "package", "version")))
    # Scanned line by line rather than with `_json_value`: wrangler.jsonc is
    # JSONC, and `json.loads` rejects the comments that explain the config.
    declared.append(
        (
            WRANGLER_CONF,
            _version_on_a_line(root / WRANGLER_CONF, _WRANGLER_VERSION, "vars.RELEASE_VERSION"),
        )
    )
    declared.append((README_CONF, _readme_version(root / README_CONF)))
    return declared


def check_parity(root: Path) -> list[tuple[str, str, str]]:
    """Return ``(path, declared, released)`` for every file out of step."""
    released = released_version(root)
    return [
        (rel, declared, released)
        for rel, declared in declared_versions(root)
        if declared != released
    ]


def hardcoded_user_agents(root: Path) -> list[tuple[str, str]]:
    """``(relative_path, line)`` for every literal ``agentic-odi/<digit>`` under the CLI."""
    base = root / CLI_SOURCE
    if not base.is_dir():
        return []
    return [
        (path.relative_to(root).as_posix(), line.strip())
        for path in sorted(base.rglob("*.py"))
        for line in path.read_text(encoding="utf-8").splitlines()
        if _HARDCODED_USER_AGENT.search(line)
    ]


def main(argv: list[str]) -> int:
    root = Path(argv[1]) if len(argv) > 1 else ROOT
    drifts = check_parity(root)
    if drifts:
        for rel, declared, released in drifts:
            print(f"{rel}: {declared} != released {released}", file=sys.stderr)
        return 1
    literals = hardcoded_user_agents(root)
    if literals:
        for rel, line in literals:
            print(f"{rel}: hardcoded user-agent {line!r}", file=sys.stderr)
        return 1
    print(released_version(root))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
