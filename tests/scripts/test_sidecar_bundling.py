"""Pure checks for the bundled-sidecar packaging contract (#1452).

These read the checked-in files rather than building anything: a frozen
sidecar only ships when the PyInstaller specs, the Tauri resource mapping, the
launch ladder, and the release proof all agree on the same layout.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TAURI_DIR = ROOT / "apps" / "studio" / "src-tauri"
SPEC_DIR = ROOT / "packaging" / "pyinstaller"


def _spec(name: str) -> str:
    return (SPEC_DIR / name).read_text(encoding="utf-8")


def test_both_sidecar_specs_exist_and_name_their_entrypoints():
    studio = _spec("studio_api.spec")
    mcp = _spec("mcp_server.spec")

    assert 'os.path.join(_api_src, "agentic_odi_studio_api", "main.py")' in studio
    assert 'os.path.join(_mcp_src, "agentic_odi_mcp_server", "__main__.py")' in mcp
    assert 'name="agentic-odi-studio-api"' in studio
    assert 'name="agentic-odi-mcp-server"' in mcp


def test_specs_hide_the_studio_and_mcp_packages_from_analysis():
    for text, package in (
        (_spec("studio_api.spec"), "agentic_odi_studio_api"),
        (_spec("mcp_server.spec"), "agentic_odi_mcp_server"),
    ):
        assert f'"{package}"' in text
        assert '"agentic_odi_core"' in text


def test_tauri_bundle_maps_the_sidecar_resources():
    config = json.loads((TAURI_DIR / "tauri.conf.json").read_text(encoding="utf-8"))
    resources = config["bundle"]["resources"]

    assert "resources/sidecars" in resources
    assert resources["resources/sidecars"] == "sidecars"


def test_the_launch_ladder_prefers_bundled_then_repo_then_standalone():
    source = (TAURI_DIR / "src" / "lib.rs").read_text(encoding="utf-8")

    assert "fn bundled_sidecar_dir" in source
    assert "fn spawn_bundled" in source
    # The order is the contract: bundled before the repo-root fallback.
    bundled_at = source.index("bundled_sidecar_dir(app)")
    fallback_at = source.index("if !started {")
    repo_at = source.index("find_repo_root()", fallback_at)
    assert bundled_at < fallback_at < repo_at
    assert "AGENTIC_ODI_REPO_ROOT" in source
    assert "AGENTIC_ODI_DB" in source
    assert "AGENTIC_ODI_STUDIO_DB" in source


def test_build_sidecars_stages_both_binaries_under_the_target_triple():
    script = (ROOT / "scripts" / "build_sidecars.sh").read_text(encoding="utf-8")

    assert "resources/sidecars/${TARGET}" in script
    assert "agentic-odi-studio-api" in script
    assert "agentic-odi-mcp-server" in script
    assert "codesign" in script


def test_release_workflow_runs_the_bundled_sidecar_proof():
    workflow = (ROOT / ".github" / "workflows" / "tauri-release.yml").read_text(
        encoding="utf-8"
    )

    assert "scripts/verify_bundled_sidecar.sh" in workflow
    assert re.search(r"^\s+sidecar-proof:", workflow, re.MULTILINE)
    build_needs = re.search(r"needs:\s*\[([^\]]+)\]", workflow[workflow.index("  build:"):])
    assert build_needs is not None
    assert "sidecar-proof" in build_needs.group(1)
