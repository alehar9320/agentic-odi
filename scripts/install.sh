#!/usr/bin/env bash
set -euo pipefail

# Default install locations (user-local)
INSTALL_ROOT="${AGENTIC_ODI_INSTALL_DIR:-${XDG_DATA_HOME:-${HOME}/.local/share}/agentic-odi}"
BIN_DIR="${AGENTIC_ODI_BIN_DIR:-${XDG_BIN_HOME:-${HOME}/.local/bin}}"

# Base URL overrides (for local testing)
BASE_URL_DEFAULT="https://github.com/alehar9320/agentic-odi/releases"
API_BASE_DEFAULT="https://api.github.com/repos/alehar9320/agentic-odi"

# Pinned updater pubkey: the minisign public-key line, decoded from the
# base64-wrapped key file in apps/studio/src-tauri/tauri.conf.json
# plugins.updater.pubkey. It is embedded here, never fetched or overridden at
# install time; scripts/tests/install_e2e.sh and
# tests/scripts/test_installer_signature_pins.py assert the equality.
UPDATE_PUBKEY="RWRkysDP8OfRuHp1s4+h23VFsa/hrj48dNCX3PduOW1xVVNQewjjVZL7"

# The download directory must outlive main() so the EXIT trap can clean it up
# (`set -u` makes a function-local reference in a trap fatal).
TMPDIR_INSTALL=""
cleanup() { [[ -n "$TMPDIR_INSTALL" ]] && rm -rf "$TMPDIR_INSTALL"; }
trap cleanup EXIT

detect_os() {
  case "$(uname -s)" in
    Linux*)  echo "linux" ;;
    Darwin*) echo "macos" ;;
    *)       echo "linux" ;;
  esac
}

detect_arch() {
  local m
  m="$(uname -m)"
  case "$m" in
    x86_64|amd64|AMD64) echo "x86_64" ;;
    aarch64|arm64)      echo "arm64" ;;
    *)                  echo "$m" ;;
  esac
}

resolve_version() {
  if [[ -n "${AGENTIC_ODI_VERSION:-}" ]]; then
    echo "${AGENTIC_ODI_VERSION}"
    return
  fi
  local api_base
  api_base="${AGENTIC_ODI_BASE_URL:-${API_BASE_DEFAULT}}"
  if [[ "${api_base}" == http*://* ]] && [[ "${api_base}" != *api.github.com* ]]; then
    # Local test base; try to read version from a file if present? fallback to 0.1.0
    echo "0.1.0"
    return
  fi
  curl -fsSL "${API_BASE_DEFAULT}/releases/latest" | grep -o '"tag_name"[[:space:]]*:[[:space:]]*"[^"]*"' | sed -E 's/.*"([^"]+)"/\1/' | sed 's/^v//'
}

# Verify checksums.txt against its published minisign signature when one
# exists. Transitional semantics until signing is published for every
# release (see docs/installation.md): a present signature must verify with
# the pinned key — missing verifier or bad signature fails closed — while
# an absent signature (HTTP 404/410) warns and falls back to checksum-only
# verification, unless AGENTIC_ODI_REQUIRE_SIGNATURE=1 demands a signature
# outright. Any other fetch failure fails closed instead of looking absent.
verify_checksums_signature() {
  local dl_base="$1" checksums="$2" tmpdir="$3"
  local sig_name="checksums.txt.minisig"
  local sig_path="${tmpdir}/${sig_name}"
  local http_code
  rm -f "$sig_path"
  if [[ "$dl_base" == file://* ]]; then
    local sig_url="${dl_base}/${sig_name}"
    local curl_rc=0
    curl -fsSL "$sig_url" -o "$sig_path" 2>/dev/null || curl_rc=$?
    if [ "$curl_rc" -eq 0 ]; then
      http_code=200
    elif [ "$curl_rc" -eq 37 ]; then
      local raw_path=""
      local local_sig=""
      case "$sig_url" in
        file://localhost/*) raw_path="${sig_url#file://localhost}" ;;
        file:///*)          raw_path="${sig_url#file://}" ;;
      esac
      if [ -n "$raw_path" ]; then
        local_sig="$(LC_ALL=C RAW_PATH="$raw_path" awk '
          BEGIN {
            hex = "0123456789ABCDEF"
            s = ENVIRON["RAW_PATH"]
            sub(/[?#].*/, "", s)
            out = ""
            while (length(s) > 0) {
              i = index(s, "%")
              if (i == 0) {
                out = out s
                break
              }
              out = out substr(s, 1, i - 1)
              if (length(s) >= i + 2) {
                h1 = index(hex, toupper(substr(s, i + 1, 1))) - 1
                h2 = index(hex, toupper(substr(s, i + 2, 1))) - 1
                if (h1 >= 0 && h2 >= 0) {
                  val = h1 * 16 + h2
                  if (val == 0) exit 2
                  out = out sprintf("%c", val)
                  s = substr(s, i + 3)
                  continue
                }
              }
              out = out "%"
              s = substr(s, i + 1)
            }
            printf "%s", out
          }
        ' 2>/dev/null)" || local_sig=""
      fi
      if [ -n "$local_sig" ] && [ ! -e "$local_sig" ] && [ ! -L "$local_sig" ]; then
        http_code=404
      else
        echo "Could not fetch ${sig_name}; refusing to continue without checking its signature" >&2
        exit 1
      fi
    else
      echo "Could not fetch ${sig_name}; refusing to continue without checking its signature" >&2
      exit 1
    fi
  elif ! http_code="$(curl -sSL -o "$sig_path" -w '%{http_code}' "${dl_base}/${sig_name}" 2>/dev/null)"; then
    echo "Could not fetch ${sig_name}; refusing to continue without checking its signature" >&2
    exit 1
  fi
  case "$http_code" in
    200) ;;
    404|410)
      rm -f "$sig_path"
      if [[ "${AGENTIC_ODI_REQUIRE_SIGNATURE:-}" == "1" ]]; then
        echo "No ${sig_name} published for this release; refusing to install unsigned (AGENTIC_ODI_REQUIRE_SIGNATURE=1)" >&2
        exit 1
      fi
      echo "Warning: no ${sig_name} published for this release; verifying checksum only (pre-signing release)" >&2
      return
      ;;
    *)
      echo "Unexpected HTTP ${http_code} fetching ${sig_name}; refusing to continue without checking its signature" >&2
      exit 1
      ;;
  esac
  if [[ -z "${UPDATE_PUBKEY:-}" ]]; then
    echo "No pinned updater public key in installer; refusing to verify ${sig_name}" >&2
    exit 1
  fi
  local minisign_bin="${AGENTIC_ODI_MINISIGN:-minisign}"
  if ! command -v "$minisign_bin" >/dev/null 2>&1; then
    echo "Signature present but minisign not found (looked for: ${minisign_bin}); refusing to install unverified. Install minisign or set AGENTIC_ODI_MINISIGN." >&2
    exit 1
  fi
  if ! "$minisign_bin" -V -P "$UPDATE_PUBKEY" -m "$checksums" -x "$sig_path" >/dev/null 2>&1; then
    echo "Signature verification failed for checksums.txt" >&2
    exit 1
  fi
}

# checksums.txt lists every platform's archive, but only this platform's archive
# is downloaded here, so verify that single entry instead of the whole file.
sha256_verify() {
  local file="$1"
  local checksums="$2"
  local name entry
  name="$(basename "$file")"
  if ! entry="$(awk -v name="$name" '$2 == name || $2 == "*" name { print; found = 1 } END { if (!found) exit 1 }' "$checksums")"; then
    echo "No checksum entry for $name in $(basename "$checksums")" >&2
    exit 1
  fi
  if command -v sha256sum >/dev/null 2>&1; then
    if ! (cd "$(dirname "$file")" && printf '%s\n' "$entry" | sha256sum -c --quiet -); then
      echo "Checksum verification failed for $name" >&2
      exit 1
    fi
    return
  fi
  if command -v shasum >/dev/null 2>&1; then
    if ! (cd "$(dirname "$file")" && printf '%s\n' "$entry" | shasum -a 256 -c - >/dev/null 2>&1); then
      echo "Checksum verification failed for $name" >&2
      exit 1
    fi
    return
  fi
  echo "No sha256 tool found (sha256sum or shasum); refusing to install unverified archive" >&2
  exit 1
}

main() {
  local os arch version target archive_name checksums_name base
  os="$(detect_os)"
  arch="$(detect_arch)"
  version="$(resolve_version)"
  target="${os}_${arch}"

  archive_name="odi_${version}_${target}.tar.gz"
  checksums_name="checksums.txt"

  base="${AGENTIC_ODI_BASE_URL:-${BASE_URL_DEFAULT}}"
  if [[ "${base}" == *api.github.com* ]]; then
    base="${BASE_URL_DEFAULT}"
  fi
  local dl_base
  dl_base="${base}/download/v${version}"

  mkdir -p "$INSTALL_ROOT/versions" "$BIN_DIR"

  TMPDIR_INSTALL="$(mktemp -d)"
  local tmpdir="$TMPDIR_INSTALL"

  curl -fsSL "${dl_base}/${archive_name}" -o "${tmpdir}/${archive_name}"
  curl -fsSL "${dl_base}/${checksums_name}" -o "${tmpdir}/${checksums_name}"

  verify_checksums_signature "${dl_base}" "${tmpdir}/${checksums_name}" "${tmpdir}"
  sha256_verify "${tmpdir}/${archive_name}" "${tmpdir}/${checksums_name}"

  local ver_dir tmp_ver unpack bundle
  ver_dir="${INSTALL_ROOT}/versions/${version}"
  tmp_ver="${INSTALL_ROOT}/versions/.${version}.tmp.$$"
  rm -rf "$tmp_ver"
  mkdir -p "$tmp_ver"

  # Archives from this layout change onward wrap the bundle in one `odi/`
  # directory; older releases are flat. Unpack first and pick the root, so both
  # layouts install identically and a pinned older version keeps working.
  # (Blindly stripping one path component would silently drop the binary from a
  # flat archive, leaving `current/odi` dangling.)
  unpack="$(mktemp -d "${INSTALL_ROOT}/versions/.${version}.unpack.XXXXXX")"
  tar -xzf "${tmpdir}/${archive_name}" -C "$unpack"
  bundle="$unpack"
  if [[ -d "${unpack}/odi" ]] && [[ "$(ls -A "${unpack}" | wc -l | tr -d ' ')" -eq 1 ]]; then
    bundle="${unpack}/odi"
  fi
  cp -R "${bundle}/." "${tmp_ver}/"
  rm -rf "$unpack"

  if [[ ! -e "${tmp_ver}/odi" ]]; then
    echo "Archive ${archive_name} does not contain the odi binary" >&2
    rm -rf "$tmp_ver"
    exit 1
  fi

  rm -rf "$ver_dir"
  mv "$tmp_ver" "$ver_dir"

  local current_tmp
  current_tmp="${INSTALL_ROOT}/current.tmp.$$"
  ln -sfn "$ver_dir" "$current_tmp"
  mv -T "$current_tmp" "${INSTALL_ROOT}/current"

  # Symlink commands
  for cmd in odi odipm odi-cli agentic-odi; do
    ln -sfn "${INSTALL_ROOT}/current/odi" "${BIN_DIR}/${cmd}"
  done

  if [[ "$os" == "macos" ]]; then
    # Gatekeeper quarantines the freshly downloaded bundle; without this the
    # first run is blocked. Best-effort: a no-op where xattr is unavailable.
    xattr -dr com.apple.quarantine "${ver_dir}" 2>/dev/null || true
  fi

  if [[ ! ":$PATH:" == *":${BIN_DIR}:"* ]]; then
    echo "Add ${BIN_DIR} to your PATH (export PATH=\"${BIN_DIR}:\$PATH\")"
  fi

  echo "Installed odi ${version} to ${ver_dir}"
}

main "$@"
