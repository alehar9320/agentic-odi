#!/usr/bin/env bash
#
# Freeze both Python sidecars with PyInstaller and stage them inside the Tauri
# app so an installed build serves live data without a repo checkout or `uv`.
#
# Environment:
#   TARGET                  Rust target triple, e.g. aarch64-apple-darwin
#                           (default: `rustc -vV | sed -n 's/^host: //p'`)
#   APPLE_SIGNING_IDENTITY  optional codesign identity for nested Mach-O files
#                           (default: "-" ad-hoc)
set -euo pipefail

export UV_PYTHON="${UV_PYTHON:-3.11}"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

TARGET="${TARGET:-$(rustc -vV | sed -n 's/^host: //p')}"
if [[ -z "$TARGET" ]]; then
    echo "error: could not determine TARGET; pass it explicitly" >&2
    exit 1
fi

RESOURCES="apps/studio/src-tauri/resources/sidecars/$TARGET"

echo "==> Syncing workspace (uv)"
uv sync --all-packages --all-extras --locked

rm -rf "$RESOURCES"
mkdir -p "$RESOURCES"

build_sidecar() {
    local spec="$1"
    local work="$2"
    local name="$3"

    echo "==> Freezing $name"
    uv run pyinstaller --clean --noconfirm \
        --distpath dist --workpath "build/$work" "$spec"

    rm -rf "${RESOURCES:?}/${name}"
    cp -R "dist/$name" "${RESOURCES}/${name}"
}

build_sidecar packaging/pyinstaller/studio_api.spec studio-api agentic-odi-studio-api
build_sidecar packaging/pyinstaller/mcp_server.spec mcp-server agentic-odi-mcp-server

# The outer app bundle is signed after this script; every nested Mach-O must be
# signed first or the outer signature is invalid. Ad-hoc ("-") keeps unsigned
# local builds installable.
if [[ "$(uname -s)" == "Darwin" ]]; then
    identity="${APPLE_SIGNING_IDENTITY:--}"
    echo "==> Codesigning nested Mach-O files with '$identity'"
    sign_one() {
        local binary="$1"
        if [[ "$identity" != "-" ]]; then
            codesign --force --options runtime --timestamp --sign "$identity" "$binary"
        else
            codesign --force --sign - "$binary"
        fi
    }
    while IFS= read -r -d '' binary; do
        sign_one "$binary"
    done < <(find "$RESOURCES" -type f \( -name '*.so' -o -name '*.dylib' \) -print0)
    while IFS= read -r -d '' binary; do
        sign_one "$binary"
    done < <(find "$RESOURCES" -type f -perm -u+x ! -name '*.so' ! -name '*.dylib' -print0)
fi

echo "==> Staged sidecars under $RESOURCES"
