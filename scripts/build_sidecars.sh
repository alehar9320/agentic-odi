#!/usr/bin/env bash
#
# Freeze the two Python sidecars with PyInstaller and stage them inside the
# Tauri source tree so `tauri build` copies them into the app bundle.
#
# Environment:
#   TARGET                 required, Rust target triple, e.g. aarch64-apple-darwin
#   APPLE_SIGNING_IDENTITY optional, codesign identity for nested Mach-O files
#                          (default: "-" ad-hoc)
#
# The absolute path of the staged sidecar directory is printed on the last line.
set -euo pipefail

export UV_PYTHON="${UV_PYTHON:-3.11}"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

TARGET="${TARGET:?TARGET is required (e.g. aarch64-apple-darwin)}"
DEST="apps/studio/src-tauri/resources/sidecars/${TARGET}"

echo "==> Syncing workspace (uv)"
uv sync --all-packages --all-extras --locked

rm -rf "$DEST"
mkdir -p "$DEST"

build_sidecar() {
    local spec="$1" name="$2" work="$3"
    echo "==> Freezing ${name}"
    uv run pyinstaller --clean --noconfirm \
        --distpath dist --workpath "build/${work}" "$spec"
    rm -rf "${DEST:?}/${name}"
    cp -R "dist/${name}" "${DEST}/${name}"
}

build_sidecar packaging/pyinstaller/studio_api.spec agentic-odi-studio-api studio-api
build_sidecar packaging/pyinstaller/mcp_server.spec agentic-odi-mcp-server mcp-server

# The outer bundle signature only covers what it can see; PyInstaller emits
# nested Mach-O files (Python, .so, .dylib) that macOS refuses to load unsigned
# inside a signed app. Sign each one with the app's identity, or ad-hoc.
if [[ "$(uname -s)" == "Darwin" ]]; then
    identity="${APPLE_SIGNING_IDENTITY:--}"
    echo "==> Codesigning nested binaries with '${identity}'"
    while IFS= read -r -d '' file; do
        codesign --force --sign "$identity" "$file"
    done < <(find "$DEST" -type f \
        \( -name '*.so' -o -name '*.dylib' -o -perm -u+x \) -print0)
fi

echo "$REPO_ROOT/$DEST"
