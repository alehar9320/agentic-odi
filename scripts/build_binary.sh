#!/usr/bin/env bash
#
# Build a self-contained, onedir PyInstaller bundle of the `odi` CLI and
# package it into a distributable archive at the repository root.
#
# Environment:
#   VERSION            required, e.g. 0.1.0
#   RELEASE_DATE_UTC   optional, e.g. 2026-10-15T21:13:00Z (default: empty;
#                      the human-friendly date is also written to the release
#                      title/notes by the release workflow)
#   COMMIT             optional (default: dev)
#   TARGET             optional, e.g. linux_x86_64 (default: dev)
#
# The absolute path of the produced archive is printed on the last line.
set -euo pipefail

export UV_PYTHON="${UV_PYTHON:-3.11}"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

VERSION="${VERSION:?VERSION is required}"
RELEASE_DATE_UTC="${RELEASE_DATE_UTC:-}"
COMMIT="${COMMIT:-dev}"
TARGET="${TARGET:-dev}"

# _build_info.py is tracked with committed dev defaults; the build regenerates
# it from the environment. Back it up and always restore it on exit (even on
# failure) so a build never leaves the working tree dirty.
BUILD_INFO="apps/cli/src/agentic_odi_cli/_build_info.py"
BUILD_INFO_BACKUP="$(mktemp)"
cp "$BUILD_INFO" "$BUILD_INFO_BACKUP"
restore_build_info() {
    cp "$BUILD_INFO_BACKUP" "$BUILD_INFO"
    rm -f "$BUILD_INFO_BACKUP"
}
trap restore_build_info EXIT

echo "==> Syncing workspace (uv)"
# --all-extras is not decoration: a PyInstaller bundle cannot `pip install` an extra
# at runtime, so the frozen CLI either reads .xlsx workbooks or tells the person to
# save CSV, and the bundle must not be the reason it says the second one.
uv sync --all-packages --all-extras --locked

echo "==> Writing apps/cli/src/agentic_odi_cli/_build_info.py"
cat > apps/cli/src/agentic_odi_cli/_build_info.py <<EOF
VERSION = "${VERSION}"  # x-release-please-version
RELEASE_DATE_UTC = "${RELEASE_DATE_UTC}"
COMMIT = "${COMMIT}"
TARGET = "${TARGET}"
EOF

echo "==> Running PyInstaller"
uv run pyinstaller --clean --noconfirm \
    --distpath dist --workpath build/odi \
    packaging/pyinstaller/odi.spec

if [[ "$TARGET" == macos* ]]; then
    # Apple Silicon refuses to exec an unsigned Mach-O binary (SIGKILL), and
    # PyInstaller rewrites the main executable, invalidating its signature.
    echo "==> Applying ad-hoc Mach-O code signatures"
    find dist/odi -type f \( -name odi -o -name "*.so" -o -name "*.dylib" \) \
        -exec codesign --force --sign - {} +
fi

ARCHIVE_NAME="odi_${VERSION}_${TARGET}"
if [[ "$TARGET" == windows* ]]; then
    rm -f "${ARCHIVE_NAME}.zip"
    uv run python -c "import shutil, sys; shutil.make_archive(sys.argv[1], 'zip', 'dist/odi')" "${ARCHIVE_NAME}"
    ARCHIVE_PATH="${REPO_ROOT}/${ARCHIVE_NAME}.zip"
else
    rm -f "${ARCHIVE_NAME}.tar.gz"
    # Keep an enclosing `odi/` directory so extracting does not dump ~100
    # bundled files into the caller's current directory.
    tar -C dist -czf "${ARCHIVE_NAME}.tar.gz" odi
    ARCHIVE_PATH="${REPO_ROOT}/${ARCHIVE_NAME}.tar.gz"
fi

echo "$ARCHIVE_PATH"
