#!/usr/bin/env bash
#
# Freeze both Python sidecars with PyInstaller so the desktop shell can ship
# them inside the app bundle. Produces one onedir tree per sidecar plus a
# manifest the release workflow and the shell can read.
#
# Environment:
#   VERSION   required, e.g. 0.1.0
#   COMMIT    optional (default: dev)
#   TARGET    optional, e.g. macos_aarch64 (default: dev)
#   OUT_DIR   optional (default: dist/sidecars)
#
# The absolute path of the manifest is printed on the last line.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

VERSION="${VERSION:?VERSION is required}"
COMMIT="${COMMIT:-dev}"
TARGET="${TARGET:-dev}"
OUT_DIR="${OUT_DIR:-dist/sidecars}"

echo "==> Syncing workspace (uv)"
uv sync --all-packages --all-extras --locked

mkdir -p "$OUT_DIR"

build_one() {
    local name="$1" spec="$2" work="$3"
    echo "==> Freezing ${name}"
    uv run pyinstaller --clean --noconfirm \
        --distpath "$OUT_DIR" --workpath "build/${work}" "$spec"
    if [[ ! -x "$OUT_DIR/${name}/${name}" ]]; then
        echo "error: ${name} bundle did not produce an executable at ${OUT_DIR}/${name}/${name}" >&2
        exit 1
    fi
}

build_one "agentic-odi-studio-api" "packaging/pyinstaller/studio_api.spec" "studio-api"
build_one "agentic-odi-mcp-server" "packaging/pyinstaller/mcp_server.spec" "mcp-server"

MANIFEST="${OUT_DIR}/sidecars.json"
echo "==> Writing ${MANIFEST}"
VERSION="$VERSION" COMMIT="$COMMIT" TARGET="$TARGET" OUT_DIR="$OUT_DIR" MANIFEST="$MANIFEST" \
    uv run python - <<'PY'
import hashlib
import json
import os
from pathlib import Path

out_dir = Path(os.environ["OUT_DIR"])
names = ("agentic-odi-studio-api", "agentic-odi-mcp-server")
sidecars = []
for name in names:
    binary = out_dir / name / name
    digest = hashlib.sha256(binary.read_bytes()).hexdigest()
    sidecars.append(
        {
            "name": name,
            "relative_path": f"{name}/{name}",
            "sha256": digest,
            "bytes": binary.stat().st_size,
        }
    )

manifest = {
    "schema_version": 1,
    "version": os.environ["VERSION"],
    "commit": os.environ["COMMIT"],
    "target": os.environ["TARGET"],
    "sidecars": sidecars,
}
Path(os.environ["MANIFEST"]).write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
PY

echo "$REPO_ROOT/$MANIFEST"
