#!/usr/bin/env bash
#
# Prove that a frozen sidecar bundle is real: both executables are present and
# the Studio API binary answers its own /health probe. The release workflow runs
# this before it uploads a desktop build, so a bundle that cannot start fails the
# release instead of shipping a silent local-first fallback.
#
# Usage:
#   scripts/verify_bundled_sidecar.sh --bundle-dir dist/sidecars [--port 8100]
#                                     [--timeout 30] [--manifest <path>]
#
# Exit codes: 0 healthy, 1 missing or unstartable bundle, 2 bad usage.
set -euo pipefail

BUNDLE_DIR=""
PORT="8100"
TIMEOUT="30"
MANIFEST=""

while [[ $# -gt 0 ]]; do
    case "$1" in
        --bundle-dir) BUNDLE_DIR="${2:-}"; shift 2 ;;
        --port) PORT="${2:-}"; shift 2 ;;
        --timeout) TIMEOUT="${2:-}"; shift 2 ;;
        --manifest) MANIFEST="${2:-}"; shift 2 ;;
        -h|--help) sed -n '2,15p' "${BASH_SOURCE[0]}"; exit 0 ;;
        *) echo "error: unknown argument $1" >&2; exit 2 ;;
    esac
done

if [[ -z "$BUNDLE_DIR" ]]; then
    echo "error: --bundle-dir is required" >&2
    exit 2
fi

MANIFEST="${MANIFEST:-${BUNDLE_DIR}/sidecars.json}"
if [[ ! -f "$MANIFEST" ]]; then
    echo "error: missing sidecar manifest ${MANIFEST}" >&2
    exit 1
fi

PYTHON="${PYTHON:-python3}"
"$PYTHON" - "$BUNDLE_DIR" "$MANIFEST" <<'PY'
import hashlib
import json
import sys
from pathlib import Path

bundle_dir = Path(sys.argv[1])
manifest_path = Path(sys.argv[2])
manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
expected = {"agentic-odi-studio-api", "agentic-odi-mcp-server"}

listed = {}
for entry in manifest.get("sidecars", []):
    listed[entry["name"]] = entry

missing = expected - listed.keys()
if missing:
    sys.exit(f"error: manifest {manifest_path} does not list {sorted(missing)}")

for name, entry in sorted(listed.items()):
    binary = bundle_dir / entry["relative_path"]
    if not binary.is_file():
        sys.exit(f"error: manifest lists {name} but {binary} is missing")
    digest = hashlib.sha256(binary.read_bytes()).hexdigest()
    if digest != entry["sha256"]:
        sys.exit(
            f"error: sha256 mismatch for {name}: manifest says {entry['sha256']}, "
            f"file is {digest}"
        )
print(f"ok: manifest {manifest_path} matches {len(listed)} frozen sidecars")
PY

for name in agentic-odi-studio-api agentic-odi-mcp-server; do
    binary="${BUNDLE_DIR}/${name}/${name}"
    if [[ ! -f "$binary" ]]; then
        echo "error: missing frozen sidecar ${binary}" >&2
        exit 1
    fi
    if [[ ! -x "$binary" ]]; then
        echo "error: frozen sidecar is not executable: ${binary}" >&2
        exit 1
    fi
done

LOG="$(mktemp)"
cleanup() {
    if [[ -n "${PID:-}" ]] && kill -0 "$PID" 2>/dev/null; then
        kill "$PID" 2>/dev/null || true
        wait "$PID" 2>/dev/null || true
    fi
    rm -f "$LOG"
}
trap cleanup EXIT

echo "==> Starting ${BUNDLE_DIR}/agentic-odi-studio-api/agentic-odi-studio-api"
"${BUNDLE_DIR}/agentic-odi-studio-api/agentic-odi-studio-api" >"$LOG" 2>&1 &
PID=$!

DEADLINE=$((SECONDS + TIMEOUT))
while (( SECONDS < DEADLINE )); do
    if ! kill -0 "$PID" 2>/dev/null; then
        echo "error: the Studio API sidecar exited before answering /health" >&2
        sed -n '1,50p' "$LOG" >&2
        exit 1
    fi
    if curl -fsS --max-time 2 "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then
        echo "ok: frozen sidecars present; Studio API answered /health on ${PORT}"
        exit 0
    fi
    sleep 0.5
done

echo "error: the Studio API sidecar did not answer /health on ${PORT} within ${TIMEOUT}s" >&2
sed -n '1,50p' "$LOG" >&2
exit 1
