#!/usr/bin/env bash
#
# Prove that a built desktop bundle starts its bundled sidecars without a repo
# checkout and without `uv` on PATH: launch the .app from a temp cwd, poll the
# Studio API health endpoint, then quit and assert both children are gone.
#
# Environment:
#   BUNDLE   optional, path to the .app (default: the newest macOS bundle under
#            apps/studio/src-tauri/target/**/release/bundle/macos)
#   PORT     optional, Studio API port (default: 8100)
#
# Exits 0 on success. Skips cleanly (exit 0 with a message) off macOS.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

if [[ "$(uname -s)" != "Darwin" ]]; then
    echo "verify_bundled_sidecar: not macOS; skipping the bundled-sidecar proof."
    exit 0
fi

PORT="${PORT:-8100}"

if [[ -z "${BUNDLE:-}" ]]; then
    BUNDLE="$(find apps/studio/src-tauri/target -type d -path '*/release/bundle/macos/*.app' -print 2>/dev/null | head -n 1)"
fi
if [[ -z "${BUNDLE:-}" || ! -d "$BUNDLE" ]]; then
    echo "verify_bundled_sidecar: no .app bundle found; build the desktop app first." >&2
    exit 1
fi

APP_BIN="$(find "$BUNDLE/Contents/MacOS" -maxdepth 1 -type f -perm -u+x | head -n 1)"
if [[ -z "$APP_BIN" ]]; then
    echo "verify_bundled_sidecar: $BUNDLE has no executable in Contents/MacOS." >&2
    exit 1
fi

WORKDIR="$(mktemp -d)"
SAFE_PATH="/usr/bin:/bin:/usr/sbin:/sbin"
cleanup() {
    if [[ -n "${APP_PID:-}" ]] && kill -0 "$APP_PID" 2>/dev/null; then
        kill "$APP_PID" 2>/dev/null || true
        wait "$APP_PID" 2>/dev/null || true
    fi
    rm -rf "$WORKDIR"
}
trap cleanup EXIT

echo "==> Launching $BUNDLE from $WORKDIR with no uv on PATH"
(
    cd "$WORKDIR"
    PATH="$SAFE_PATH" "$APP_BIN" >"$WORKDIR/app.log" 2>&1
) &
APP_PID=$!

HEALTH="http://127.0.0.1:${PORT}/health"
deadline=$((SECONDS + 60))
until curl -fsS "$HEALTH" >/dev/null 2>&1; do
    if (( SECONDS >= deadline )); then
        echo "verify_bundled_sidecar: $HEALTH did not answer within 60s." >&2
        echo "--- app log ---" >&2
        cat "$WORKDIR/app.log" >&2 || true
        exit 1
    fi
    if ! kill -0 "$APP_PID" 2>/dev/null; then
        echo "verify_bundled_sidecar: the app exited before the sidecar answered." >&2
        cat "$WORKDIR/app.log" >&2 || true
        exit 1
    fi
    sleep 1
done
echo "==> $HEALTH answered 200"

CHILDREN="$(pgrep -P "$APP_PID" || true)"
if [[ -z "$CHILDREN" ]]; then
    echo "verify_bundled_sidecar: the app started no sidecar children." >&2
    exit 1
fi

echo "==> Quitting the app"
kill "$APP_PID" 2>/dev/null || true
wait "$APP_PID" 2>/dev/null || true

for pid in $CHILDREN; do
    if kill -0 "$pid" 2>/dev/null; then
        echo "verify_bundled_sidecar: sidecar $pid outlived the app." >&2
        exit 1
    fi
done
echo "==> Both sidecars stopped with the app"
