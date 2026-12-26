"""The released version must be the version the workspace declares."""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
PYPROJECTS = (
    "pyproject.toml",
    "packages/core/pyproject.toml",
    "packages/connectors/pyproject.toml",
    "apps/cli/pyproject.toml",
    "apps/mcp-server/pyproject.toml",
    "apps/studio-api/pyproject.toml",
)

TAURI_CONF = "apps/studio/src-tauri/tauri.conf.json"
TAURI_CARGO = "apps/studio/src-tauri/Cargo.toml"
STUDIO_PACKAGE_JSON = "apps/studio/package.json"
UV_LOCK = "uv.lock"
WORKSPACE_PACKAGES = (
    "agentic-odi",
    "agentic-odi-core",
    "agentic-odi-connectors",
    "agentic-odi-cli",
    "agentic-odi-mcp-server",
    "agentic-odi-studio-api",
)

_PROJECT_SECTION = re.compile(r"^\[project\]\s*$")
_VERSION_LINE = re.compile(r'^version\s*=\s*"([^"]+)"\s*$')


def _declared_version(pyproject: Path) -> str:
    """Return the ``version`` declared in the file's ``[project]`` table.

    Parsed by hand rather than with ``tomllib`` because the test suite still
    runs on Python 3.10, where that module does not exist.
    """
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
    """Return ``key = "value"`` for ``key`` under ``[table]``.

    Hand-parsed rather than with ``tomllib`` so the suite still runs on
    Python 3.10 (the test matrix's floor), mirroring ``_declared_version``.
    """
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
    """Return the string value of ``key`` from a flat JSON object."""
    data = json.loads(json_path.read_text(encoding="utf-8"))
    try:
        return str(data[key])
    except KeyError as exc:
        raise AssertionError(f"no {key} in {json_path}") from exc


def _released_version() -> str:
    manifest = json.loads((ROOT / ".release-please-manifest.json").read_text(encoding="utf-8"))
    return manifest["."]


def test_every_pyproject_declares_the_released_version() -> None:
    released = _released_version()
    stale = {
        rel: _declared_version(ROOT / rel)
        for rel in PYPROJECTS
        if _declared_version(ROOT / rel) != released
    }

    assert stale == {}


def test_the_committed_build_info_matches_the_released_version() -> None:
    # The binary build overwrites this file from the release tag; the committed
    # default is what a source checkout reports, so it must not lag behind.
    from agentic_odi_cli import _build_info

    assert _build_info.VERSION == _released_version()


def test_tauri_and_cargo_versions_match_the_released_version() -> None:
    # The Living Studio desktop shell keeps its own version in both
    # tauri.conf.json and Cargo.toml. release-please bumps both via extra-files,
    # so they must not drift from the release version.
    released = _released_version()

    cargo_version = _toml_value(ROOT / TAURI_CARGO, "package", "version")
    tauri_version = _json_value(ROOT / TAURI_CONF, "version")

    assert cargo_version == released, (
        f"Cargo.toml package.version ({cargo_version}) != release ({released})"
    )
    assert tauri_version == released, (
        f"tauri.conf.json version ({tauri_version}) != release ({released})"
    )


def test_the_studio_package_version_matches_the_released_version() -> None:
    # npm ci and the Tauri shell both read apps/studio/package.json, and
    # release-please bumps it via extra-files, so it must not drift either.
    released = _released_version()
    package_version = _json_value(ROOT / STUDIO_PACKAGE_JSON, "version")

    assert package_version == released, (
        f"apps/studio/package.json version ({package_version}) != release ({released})"
    )


def _clean_workspace(
    tmp_path: Path, released: str, wrangler: str | None = None, readme: str | None = None
) -> Path:
    """Write a workspace whose every declared version equals ``released``.

    The parity script reads each file by hand, so the fixture is real files
    rather than a mock. ``wrangler`` and ``readme`` default to text that agrees.
    """
    import check_version_parity

    files = {
        ".release-please-manifest.json": json.dumps({".": released}),
        "pyproject.toml": (
            f'[project]\nversion = "{released}"\n\n[tool.uv.workspace]\n'
            "members = [\n"
            '    "apps/cli",\n    "apps/mcp-server",\n    "apps/studio-api",\n'
            '    "packages/connectors",\n    "packages/core",\n]\n'
        ),
        "packages/core/pyproject.toml": f'[project]\nversion = "{released}"\n',
        "packages/connectors/pyproject.toml": f'[project]\nversion = "{released}"\n',
        "apps/cli/pyproject.toml": f'[project]\nversion = "{released}"\n',
        "apps/mcp-server/pyproject.toml": f'[project]\nversion = "{released}"\n',
        "apps/studio-api/pyproject.toml": f'[project]\nversion = "{released}"\n',
        check_version_parity.BUILD_INFO: f'VERSION = "{released}"\n',
        check_version_parity.STUDIO_PACKAGE_JSON: json.dumps({"version": released}),
        check_version_parity.TAURI_CONF: json.dumps({"version": released}),
        check_version_parity.TAURI_CARGO: f'[package]\nversion = "{released}"\n',
        check_version_parity.WRANGLER_CONF: wrangler
        if wrangler is not None
        else _wrangler_with(released),
        check_version_parity.README_CONF: readme if readme is not None else _readme_with(released),
    }
    for rel, text in files.items():
        target = tmp_path / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")
    return tmp_path


def _wrangler_with(version: str) -> str:
    return '{\n  "name": "agentic-odi",\n  "vars": { "RELEASE_VERSION": "' + version + '" }\n}\n'


def _readme_with(version: str) -> str:
    return f"odi_{version}_linux_x86_64.tar.gz\nodi_{version}_macos_arm64.tar.gz\n"


def test_the_readme_download_links_declare_the_released_version() -> None:
    # The README's per-platform archive links name the release in the file name;
    # nothing bumped them when the version moved, so the parity script reads
    # them like every other declaration. Asserted against the real tree by
    # name, because `check_parity(ROOT) == []` would also pass on a workspace
    # that stopped reading this file at all.
    import check_version_parity

    declared = dict(check_version_parity.declared_versions(ROOT))

    assert declared[check_version_parity.README_CONF] == _released_version()


def test_a_drifted_readme_link_is_the_only_drift_the_script_reports(tmp_path: Path) -> None:
    import check_version_parity

    _clean_workspace(tmp_path, "9.9.9", readme=_readme_with("0.0.1"))

    assert check_version_parity.check_parity(tmp_path) == [("README.md", "0.0.1", "9.9.9")]


def test_the_precommit_ruff_matches_the_pinned_ruff() -> None:
    # The pre-commit hook runs its own ruff; if its rev lags the uv pin, local
    # lint/format disagrees with CI and the disagreement surfaces as a red
    # build rather than at commit time.
    pin = re.search(r'"ruff==([^"]+)"', (ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    rev = re.search(
        r"ruff-pre-commit.*?rev:\s*v([0-9.]+)",
        (ROOT / ".pre-commit-config.yaml").read_text(encoding="utf-8"),
        re.DOTALL,
    )
    assert pin is not None and rev is not None
    assert rev.group(1) == pin.group(1)


def test_the_parity_script_sees_no_drift() -> None:
    import check_version_parity

    assert check_version_parity.check_parity(ROOT) == []


def test_the_worker_declares_the_released_version() -> None:
    # The hosted Studio answers /api/build from this var, so a Worker deployed
    # from a tag reports that tag. release-please bumps it through the generic
    # extra-file below; the parity check is the second net, and it is what
    # catches a hand-edited var that no release has ever produced. Asserted
    # against the real tree by name, because `check_parity(ROOT) == []` would
    # also pass on a workspace that stopped reading this file at all.
    import check_version_parity

    declared = dict(check_version_parity.declared_versions(ROOT))

    assert declared[check_version_parity.WRANGLER_CONF] == _released_version()


def test_wrangler_is_a_release_please_extra_file() -> None:
    # Without this entry release-please never touches wrangler.jsonc, so every
    # release PR leaves the Worker behind and the `lint` job's parity check
    # fails — the deadlock that stalled releases.
    config = json.loads((ROOT / "release-please-config.json").read_text(encoding="utf-8"))

    extra_files = config["packages"]["."]["extra-files"]

    assert {"type": "generic", "path": "wrangler.jsonc"} in extra_files


def test_the_wrangler_version_line_carries_the_release_please_marker() -> None:
    # The generic updater only rewrites a version on a line annotated with this
    # marker; the entry alone would bump nothing.
    version_line = next(
        line
        for line in (ROOT / "wrangler.jsonc").read_text(encoding="utf-8").splitlines()
        if '"RELEASE_VERSION"' in line
    )

    assert "x-release-please-version" in version_line


def _parse_uv_lock(lock_path: Path) -> tuple[list[str], dict[str, str]]:
    """Return ``([manifest].members, {package_name: version})`` from ``uv.lock``."""
    members: list[str] = []
    versions: dict[str, str] = {}
    in_manifest_members = False
    in_package = False
    current_name: str | None = None
    for raw in lock_path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if line == "[manifest]":
            in_package = False
            continue
        if line == "members = [":
            in_manifest_members = True
            continue
        if in_manifest_members:
            if line == "]":
                in_manifest_members = False
                continue
            match = re.match(r'^"([^"]+)",?$', line)
            if match:
                members.append(match.group(1))
            continue
        if line == "[[package]]":
            in_package = True
            current_name = None
            continue
        if line.startswith("["):
            in_package = False
            current_name = None
            continue
        if in_package:
            name_match = re.match(r'^name\s*=\s*"([^"]+)"$', line)
            if name_match:
                current_name = name_match.group(1)
                continue
            ver_match = re.match(r'^version\s*=\s*"([^"]+)"$', line)
            if ver_match and current_name is not None and current_name not in versions:
                versions[current_name] = ver_match.group(1)
    return members, versions


def test_uv_lock_workspace_packages_are_release_please_extra_files() -> None:
    members, _versions = _parse_uv_lock(ROOT / UV_LOCK)
    assert set(members) == set(WORKSPACE_PACKAGES)

    config = json.loads((ROOT / "release-please-config.json").read_text(encoding="utf-8"))
    extra_files = config["packages"]["."]["extra-files"]
    for pkg in WORKSPACE_PACKAGES:
        expected = {
            "type": "toml",
            "path": UV_LOCK,
            "jsonpath": f"$.package[?(@.name.value=='{pkg}')].version",
        }
        assert expected in extra_files, f"{pkg} missing from release-please extra-files for uv.lock"


def test_uv_lock_workspace_versions_match_the_released_version() -> None:
    released = _released_version()
    _members, versions = _parse_uv_lock(ROOT / UV_LOCK)
    stale = {pkg: versions.get(pkg) for pkg in WORKSPACE_PACKAGES if versions.get(pkg) != released}
    assert stale == {}


def test_a_drifted_worker_var_is_the_only_drift_the_script_reports(tmp_path: Path) -> None:
    import check_version_parity

    _clean_workspace(tmp_path, "9.9.9", wrangler=_wrangler_with("0.0.1"))

    assert check_version_parity.check_parity(tmp_path) == [("wrangler.jsonc", "0.0.1", "9.9.9")]


def test_a_workspace_without_the_worker_var_is_reported_as_wrangler_drift(
    tmp_path: Path,
) -> None:
    import check_version_parity

    _clean_workspace(tmp_path, "9.9.9", wrangler='{\n  "name": "agentic-odi"\n}\n')

    with pytest.raises(AssertionError, match="wrangler.jsonc"):
        check_version_parity.check_parity(tmp_path)


def test_the_parity_script_fails_on_a_drifted_workspace(tmp_path: Path) -> None:
    import check_version_parity

    _clean_workspace(tmp_path, "9.9.9")
    (tmp_path / "pyproject.toml").write_text(
        '[project]\nversion = "0.1.0"\n\n[tool.uv.workspace]\n'
        "members = [\n"
        '    "apps/cli",\n    "apps/mcp-server",\n    "apps/studio-api",\n'
        '    "packages/connectors",\n    "packages/core",\n]\n',
        encoding="utf-8",
    )

    assert check_version_parity.check_parity(tmp_path) == [("pyproject.toml", "0.1.0", "9.9.9")]


def test_a_new_workspace_member_is_checked_against_the_release(tmp_path: Path) -> None:
    import check_version_parity

    _clean_workspace(tmp_path, "9.9.9")
    (tmp_path / "pyproject.toml").write_text(
        '[project]\nversion = "9.9.9"\n\n[tool.uv.workspace]\nmembers = [\n'
        '    "apps/cli",\n    "apps/mcp-server",\n    "apps/studio-api",\n'
        '    "packages/connectors",\n    "packages/core",\n    "packages/newpkg",\n]\n',
        encoding="utf-8",
    )
    newpkg = tmp_path / "packages" / "newpkg"
    newpkg.mkdir(parents=True)
    (newpkg / "pyproject.toml").write_text('[project]\nversion = "0.0.1"\n', encoding="utf-8")

    assert check_version_parity.check_parity(tmp_path) == [
        ("packages/newpkg/pyproject.toml", "0.0.1", "9.9.9")
    ]


def test_a_comment_holding_a_quoted_path_is_not_a_member(tmp_path: Path) -> None:
    import check_version_parity

    (tmp_path / "pyproject.toml").write_text(
        '[project]\nversion = "9.9.9"\n\n[tool.uv.workspace]\nmembers = [\n'
        '    # was "packages/oldpkg"\n'
        '    "packages/core",\n]\n',
        encoding="utf-8",
    )

    assert check_version_parity._workspace_pyprojects(tmp_path) == (
        "pyproject.toml",
        "packages/core/pyproject.toml",
    )


def test_a_trailing_comment_after_a_member_is_ignored(tmp_path: Path) -> None:
    import check_version_parity

    (tmp_path / "pyproject.toml").write_text(
        '[project]\nversion = "9.9.9"\n\n[tool.uv.workspace]\nmembers = [\n'
        '    "packages/core",  # was "packages/oldpkg"\n'
        '    "apps/cli",\n]\n',
        encoding="utf-8",
    )

    assert check_version_parity._workspace_pyprojects(tmp_path) == (
        "pyproject.toml",
        "packages/core/pyproject.toml",
        "apps/cli/pyproject.toml",
    )


def test_a_glob_member_is_refused_by_name(tmp_path: Path) -> None:
    import check_version_parity

    (tmp_path / "pyproject.toml").write_text(
        '[project]\nversion = "9.9.9"\n\n[tool.uv.workspace]\nmembers = ["packages/*"]\n',
        encoding="utf-8",
    )

    with pytest.raises(AssertionError, match=r"glob workspace member 'packages/\*'"):
        check_version_parity._workspace_pyprojects(tmp_path)


def test_no_cli_source_line_hardcodes_a_user_agent_version() -> None:
    # `onboard.UA` is built from `version.__version__`; a literal here would let
    # outbound requests name a build that never made the call.
    import check_version_parity

    assert check_version_parity.hardcoded_user_agents(ROOT) == []


def test_a_hardcoded_user_agent_literal_is_reported(tmp_path: Path) -> None:
    import check_version_parity

    source = tmp_path / check_version_parity.CLI_SOURCE / "agentic_odi_cli"
    source.mkdir(parents=True, exist_ok=True)
    (source / "onboard.py").write_text('UA = "agentic-odi/0.1.0"\n', encoding="utf-8")

    found = check_version_parity.hardcoded_user_agents(tmp_path)

    assert found == [("apps/cli/src/agentic_odi_cli/onboard.py", 'UA = "agentic-odi/0.1.0"')]


def test_the_parity_script_fails_on_a_hardcoded_user_agent(tmp_path: Path) -> None:
    import check_version_parity

    _clean_workspace(tmp_path, "9.9.9")
    source = tmp_path / check_version_parity.CLI_SOURCE / "agentic_odi_cli"
    source.mkdir(parents=True, exist_ok=True)
    (source / "onboard.py").write_text('UA = "agentic-odi/0.1.0"\n', encoding="utf-8")

    assert check_version_parity.main(["check_version_parity.py", str(tmp_path)]) == 1
