"""The sidecar freeze step (#1452).

Two things are tested as they are shipped, not as they are described: the
PyInstaller specs name the real entry script of each sidecar, and
``scripts/verify_bundled_sidecar.sh`` fails a bundle that cannot start and
passes one that answers ``/health`` and whose manifest hashes match. The bundle in the passing test is a stub
HTTP server, so the check runs without a PyInstaller build.
"""

from __future__ import annotations

import hashlib
import json
import socket
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
PACKAGING = ROOT / "packaging" / "pyinstaller"
BUILD_SCRIPT = ROOT / "scripts" / "build_sidecars.sh"
VERIFY_SCRIPT = ROOT / "scripts" / "verify_bundled_sidecar.sh"

SIDECARS = {
    "studio_api.spec": (
        "apps/studio-api/src/agentic_odi_studio_api/main.py",
        "agentic-odi-studio-api",
    ),
    "mcp_server.spec": (
        "apps/mcp-server/src/agentic_odi_mcp_server/__main__.py",
        "agentic-odi-mcp-server",
    ),
}


@pytest.mark.parametrize(("spec_name", "expected"), sorted(SIDECARS.items()))
def test_spec_freezes_the_real_entry_script(spec_name: str, expected: tuple[str, str]) -> None:
    entry, name = expected
    text = (PACKAGING / spec_name).read_text(encoding="utf-8")

    assert '"main.py"' in text or '"__main__.py"' in text
    assert entry.split("/")[-1] in text
    assert entry.split("/src/")[0].split("/")[-1] in text
    assert f'name="{name}"' in text
    assert "agentic_odi_core" in text
    # A desktop download cannot carry the scientific stack.
    for heavy in ("numpy", "pandas", "openai"):
        assert heavy in text, f"{spec_name} must exclude {heavy}"


@pytest.mark.parametrize(("spec_name", "expected"), sorted(SIDECARS.items()))
def test_every_spec_target_exists(spec_name: str, expected: tuple[str, str]) -> None:
    entry, _name = expected
    assert (ROOT / entry).is_file(), f"{spec_name} points at a missing entry script"


def test_build_script_freezes_both_sidecars_and_writes_a_manifest() -> None:
    text = BUILD_SCRIPT.read_text(encoding="utf-8")

    assert "studio_api.spec" in text
    assert "mcp_server.spec" in text
    assert "sidecars.json" in text
    assert "sha256" in text
    assert BUILD_SCRIPT.stat().st_mode & 0o111


def test_verify_script_is_executable_and_parses() -> None:
    assert VERIFY_SCRIPT.stat().st_mode & 0o111
    for script in (BUILD_SCRIPT, VERIFY_SCRIPT):
        subprocess.run(["bash", "-n", str(script)], check=True)


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def _stub_bundle(tmp_path: Path, port: int, *, healthy: bool) -> Path:
    bundle = tmp_path / "sidecars"
    entries = []
    for name in ("agentic-odi-studio-api", "agentic-odi-mcp-server"):
        binary_dir = bundle / name
        binary_dir.mkdir(parents=True)
        binary = binary_dir / name
        if healthy and name == "agentic-odi-studio-api":
            binary.write_text(
                f"""#!{sys.executable}
from http.server import BaseHTTPRequestHandler, HTTPServer


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        body = b'{{"status": "ok"}}'
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


HTTPServer(("127.0.0.1", {port}), Handler).serve_forever()
""",
                encoding="utf-8",
            )
        else:
            binary.write_text("#!/usr/bin/env bash\nexit 1\n", encoding="utf-8")
        binary.chmod(0o755)
        entries.append(
            {
                "name": name,
                "relative_path": f"{name}/{name}",
                "sha256": hashlib.sha256(binary.read_bytes()).hexdigest(),
                "bytes": binary.stat().st_size,
            }
        )
    (bundle / "sidecars.json").write_text(
        json.dumps(
            {
                "schema_version": 1,
                "version": "0.0.0-test",
                "commit": "test",
                "target": "test",
                "sidecars": entries,
            },
            indent=2,
        ),
        encoding="utf-8",
    )
    return bundle


def test_verify_reports_a_missing_bundle(tmp_path: Path) -> None:
    result = subprocess.run(
        ["bash", str(VERIFY_SCRIPT), "--bundle-dir", str(tmp_path / "absent")],
        capture_output=True,
        text=True,
        timeout=60,
    )

    assert result.returncode == 1
    assert "missing sidecar manifest" in result.stderr


def test_verify_reports_a_missing_manifest(tmp_path: Path) -> None:
    bundle = _stub_bundle(tmp_path, _free_port(), healthy=True)
    (bundle / "sidecars.json").unlink()

    result = subprocess.run(
        ["bash", str(VERIFY_SCRIPT), "--bundle-dir", str(bundle)],
        capture_output=True,
        text=True,
        timeout=60,
    )

    assert result.returncode == 1
    assert "missing sidecar manifest" in result.stderr


def test_verify_reports_a_hash_mismatch(tmp_path: Path) -> None:
    port = _free_port()
    bundle = _stub_bundle(tmp_path, port, healthy=True)
    manifest = json.loads((bundle / "sidecars.json").read_text(encoding="utf-8"))
    manifest["sidecars"][0]["sha256"] = "0" * 64
    (bundle / "sidecars.json").write_text(json.dumps(manifest), encoding="utf-8")

    result = subprocess.run(
        ["bash", str(VERIFY_SCRIPT), "--bundle-dir", str(bundle), "--port", str(port)],
        capture_output=True,
        text=True,
        timeout=60,
    )

    assert result.returncode == 1
    assert "sha256 mismatch" in result.stderr


def test_verify_passes_when_the_sidecar_answers_health(tmp_path: Path) -> None:
    port = _free_port()
    bundle = _stub_bundle(tmp_path, port, healthy=True)

    result = subprocess.run(
        [
            "bash",
            str(VERIFY_SCRIPT),
            "--bundle-dir",
            str(bundle),
            "--port",
            str(port),
            "--timeout",
            "20",
        ],
        capture_output=True,
        text=True,
        timeout=120,
    )

    assert result.returncode == 0, result.stderr
    assert "answered /health" in result.stdout


def test_verify_fails_when_the_sidecar_exits(tmp_path: Path) -> None:
    port = _free_port()
    bundle = _stub_bundle(tmp_path, port, healthy=False)

    result = subprocess.run(
        [
            "bash",
            str(VERIFY_SCRIPT),
            "--bundle-dir",
            str(bundle),
            "--port",
            str(port),
            "--timeout",
            "20",
        ],
        capture_output=True,
        text=True,
        timeout=120,
    )

    assert result.returncode == 1
    assert "exited before answering /health" in result.stderr
