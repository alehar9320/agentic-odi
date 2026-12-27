"""The bundled-sidecar contract (#1452).

Installed desktop builds only serve live data if both Python sidecars ship
inside the app and the shell prefers them. This test is pure: it parses the
files the release build consumes, so a rename or a dropped resource mapping
fails here instead of only in a signed macOS build.
"""

from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TAURI_DIR = ROOT / "apps" / "studio" / "src-tauri"
LIB_RS = TAURI_DIR / "src" / "lib.rs"
BUILD_RS = TAURI_DIR / "build.rs"
TAURI_CONF = TAURI_DIR / "tauri.conf.json"
SPEC_DIR = ROOT / "packaging" / "pyinstaller"
RELEASE_WORKFLOW = ROOT / ".github" / "workflows" / "tauri-release.yml"


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def test_tauri_bundles_the_sidecar_resources() -> None:
    config = json.loads(_read(TAURI_CONF))
    resources = config["bundle"]["resources"]

    # Directory mapping preserves the <triple>/<sidecar>/_internal tree; a
    # wildcard glob in Tauri v2 flattens files and fails when empty.
    assert resources.get("resources/sidecars") == "sidecars", resources
    assert (TAURI_DIR / "resources" / "sidecars" / ".gitkeep").is_file()
    # The updater contract must not change while adding resources.
    assert config["bundle"]["createUpdaterArtifacts"] is True


def test_both_sidecar_specs_target_the_real_entrypoints() -> None:
    studio = _read(SPEC_DIR / "studio_api.spec")
    mcp = _read(SPEC_DIR / "mcp_server.spec")

    assert (ROOT / "apps" / "studio-api" / "src" / "agentic_odi_studio_api" / "main.py").is_file()
    assert (
        ROOT / "apps" / "mcp-server" / "src" / "agentic_odi_mcp_server" / "__main__.py"
    ).is_file()

    assert "agentic_odi_studio_api" in studio
    assert '"main.py"' in studio
    assert 'name="agentic-odi-studio-api"' in studio
    assert '"fastapi"' in studio
    # studio_api imports openai at startup; excluding it breaks the frozen binary.
    excludes_section = studio.split("_excludes = [", 1)[1].split("]", 1)[0]
    assert '"openai"' not in excludes_section

    assert "agentic_odi_mcp_server" in mcp
    assert '"__main__.py"' in mcp
    assert 'name="agentic-odi-mcp-server"' in mcp

    for spec in (studio, mcp):
        assert "agentic_odi_core" in spec
        assert "agentic_odi_connectors" in spec
        assert "COLLECT(" in spec


def test_build_script_accepts_a_target_and_stages_both_sidecars() -> None:
    path = ROOT / "scripts" / "build_sidecars.sh"
    script = _read(path)

    assert path.stat().st_mode & 0o111
    subprocess.run(["bash", "-n", str(path)], check=True)
    assert "TARGET=" in script
    assert "packaging/pyinstaller/studio_api.spec" in script
    assert "packaging/pyinstaller/mcp_server.spec" in script
    assert "apps/studio/src-tauri/resources/sidecars/" in script
    assert "codesign" in script


def test_launch_ladder_prefers_bundled_then_env_then_repo() -> None:
    lib = _read(LIB_RS)

    bundled = lib.index("bundled_sidecar_dir(app)")
    repo = lib.index("match find_repo_root()")
    assert bundled < repo, "the shell must try the bundled sidecars before the repo walk"

    # Onedir bundles place the binary at <dir>/<name>/<name>[.exe].
    assert "dir.join(name).join(exe)" in lib

    # Bundled mode pins the stores to app data, never the working directory.
    assert 'env("AGENTIC_ODI_DB"' in lib
    assert 'env("AGENTIC_ODI_STUDIO_DB"' in lib
    assert "app_data_dir()" in lib

    # A half-bundled set logs and falls through instead of faking health.
    assert "bundled sidecars incomplete" in lib
    assert "standalone" in lib


def test_build_rs_exposes_the_target_triple() -> None:
    build = _read(BUILD_RS)
    assert "AGENTIC_ODI_TARGET_TRIPLE" in build
    assert 'std::env::var("TARGET")' in build


def test_verification_script_proves_health_and_shutdown() -> None:
    path = ROOT / "scripts" / "verify_bundled_sidecar.sh"
    script = _read(path)

    assert path.stat().st_mode & 0o111
    subprocess.run(["bash", "-n", str(path)], check=True)
    assert 'PORT="${PORT:-8100}"' in script
    assert "http://127.0.0.1:${PORT}/health" in script
    assert "Darwin" in script  # skips cleanly off macOS
    assert "pgrep" in script


def test_release_workflow_runs_the_bundled_sidecar_proof() -> None:
    workflow = _read(RELEASE_WORKFLOW)

    assert "scripts/verify_bundled_sidecar.sh" in workflow
    assert "scripts/build_sidecars.sh" in workflow
    assert re.search(r"^\s+sidecar-proof:", workflow, re.MULTILINE)
    assert ".dmg" in workflow
    build_needs = re.search(r"needs:\s*\[([^\]]+)\]", workflow[workflow.index("  build:") :])
    assert build_needs is not None
    assert "sidecar-proof" in build_needs.group(1)
