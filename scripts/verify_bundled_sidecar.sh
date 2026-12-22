#!/usr/bin/env bash
#
# Prove that a built desktop bundle serves live data with no repo checkout and
# no `uv` on PATH. Launches the .app from a temp cwd, polls the Studio API
# health endpoint, then quits and checks both sidecar children are gone.
#
# Usage: scripts/verify_bundled_sidecar.sh [<path-to-.app>]
# Environment:
#   BUNDLE  optional path to the .app (default: discovered under
#           apps/studio/src-tauri/target/**/release/bundle/macos/*.app)
#   PORT    optional Studio API port (default: 8100)
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

if [[ "$(uname -s)" != "Darwin" ]]; then
    echo "SKIP: bundled-sidecar health proof only runs on macOS (got $(uname -s))"
    exit 0
fi

APP="${1:-${BUNDLE:-}}"
if [[ -z "$APP" ]]; then
    APP="$(find apps/studio/src-tauri/target -type d -path '*/release/bundle/macos/*.app' -print 2>/dev/null | head -n 1 || true)"
fi
if [[ -z "$APP" || ! -d "$APP" ]]; then
    echo "error: app bundle not found (pass <path-to-.app> or build first): ${APP:-<none>}" >&2
    exit 1
fi

PORT="${PORT:-8100}"
WORKDIR="$(mktemp -d)"
HEALTH_URL="http://127.0.0.1:${PORT}/health"

quit_app() {
    osascript -e 'tell application id "com.agenticodi.livingstudio" to quit' >/dev/null 2>&1 \
        || osascript -e 'tell application "Living Studio" to quit' >/dev/null 2>&1 \
        || true
}

cleanup() {
    quit_app
    sleep 2
    pkill -f 'agentic-odi-(studio-api|mcp-server)' >/dev/null 2>&1 || true
    rm -rf "$WORKDIR"
}
trap cleanup EXIT

# No `uv` on PATH and an empty temp cwd: only the bundled sidecars can answer.
cd "$WORKDIR"
PATH="/usr/bin:/bin:/usr/sbin:/sbin" open -W -n -a "$APP" >/dev/null 2>&1 &
OPEN_PID=$!

echo "==> Waiting for $HEALTH_URL"
ok=0
for _ in $(seq 1 60); do
    if curl -fsS "$HEALTH_URL" >/dev/null 2>&1; then
        ok=1
        break
    fi
    sleep 1
done

if [[ "$ok" -ne 1 ]]; then
    echo "error: $HEALTH_URL did not answer 200 within 60s" >&2
    exit 1
fi

echo "==> Health OK; checking both bundled sidecar children exist"
for sidecar in agentic-odi-studio-api agentic-odi-mcp-server; do
    if ! pgrep -f "$sidecar" >/dev/null 2>&1; then
        echo "error: bundled sidecar child '$sidecar' is not running" >&2
        exit 1
    fi
done

echo "==> Quitting the app"
quit_app
for _ in $(seq 1 15); do
    if ! pgrep -f 'agentic-odi-(studio-api|mcp-server)' >/dev/null 2>&1; then
        break
    fi
    sleep 1
done
wait "$OPEN_PID" 2>/dev/null || true

if pgrep -f 'agentic-odi-(studio-api|mcp-server)' >/dev/null 2>&1; then
    echo "error: sidecar children outlived the app" >&2
    exit 1
fi

echo "OK: bundled sidecars answered health and shut down with the app"
