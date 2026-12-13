#!/usr/bin/env bash
#
# Simulate a published GitHub release locally and run scripts/install.sh against
# it, exactly as the release e2e workflow would. Checks:
#   1. install succeeds when checksums.txt lists every platform (only ours exists)
#   2. install fails when our archive is tampered with
#   3. install fails when checksums.txt has no entry for our archive
#
# Usage: bash scripts/tests/install_e2e.sh   (PORT=8731 by default)
#
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
INSTALLER="${INSTALLER:-$REPO_ROOT/scripts/install.sh}"
WORK="$(mktemp -d)"
PORT="${PORT:-8731}"
VERSION="0.3.0"
TARGET="${TARGET:-linux_x86_64}"
ARCHIVE="odi_${VERSION}_${TARGET}.tar.gz"

cleanup() {
  [[ -n "${SERVER_PID:-}" ]] && kill "$SERVER_PID" 2>/dev/null
  rm -rf "$WORK"
}
trap cleanup EXIT

fail() { echo "FAIL: $*" >&2; exit 1; }
pass() { echo "PASS: $*"; }

# --- fake release ------------------------------------------------------------
mkdir -p "$WORK/release/download/v${VERSION}" "$WORK/bundle"
cat > "$WORK/bundle/odi" <<'EOF'
#!/usr/bin/env bash
echo "fake odi 0.3.0"
EOF
chmod +x "$WORK/bundle/odi"
tar -C "$WORK/bundle" -czf "$WORK/release/download/v${VERSION}/${ARCHIVE}" .

(
  cd "$WORK/release/download/v${VERSION}"
  sha256sum "$ARCHIVE" > checksums.txt
  for other in linux_arm64 macos_arm64 macos_x86_64 windows_x86_64; do
    [[ "$other" == "$TARGET" ]] && continue
    echo "0000000000000000000000000000000000000000000000000000000000000000  odi_${VERSION}_${other}.tar.gz" >> checksums.txt
  done
)
cp "$WORK/release/download/v${VERSION}/checksums.txt" "$WORK/checksums.good"
cp "$WORK/release/download/v${VERSION}/${ARCHIVE}" "$WORK/archive.good"

# --- serve it ----------------------------------------------------------------
( cd "$WORK/release" && exec python3 -m http.server "$PORT" --bind 127.0.0.1 >/dev/null 2>&1 ) &
SERVER_PID=$!
for _ in $(seq 1 40); do
  curl -sf -o /dev/null "http://127.0.0.1:${PORT}/download/v${VERSION}/checksums.txt" && break
  sleep 0.25
done
curl -sf -o /dev/null "http://127.0.0.1:${PORT}/download/v${VERSION}/checksums.txt" \
  || fail "local release server did not come up"

run_installer() { # $1 = installer path (overridable for regression checks), $2 = home dir
  local installer="${1:-$INSTALLER}" home="$2"
  rm -rf "$home" "${home}-bin"
  local env_args=(
    env -i "PATH=${EXTRA_PATH:+$EXTRA_PATH:}$PATH" "HOME=$WORK"
    "AGENTIC_ODI_VERSION=$VERSION"
    "AGENTIC_ODI_BASE_URL=http://127.0.0.1:${PORT}"
    "AGENTIC_ODI_INSTALL_DIR=$home"
    "AGENTIC_ODI_BIN_DIR=${home}-bin"
  )
  [[ -n "${EXTRA_ENV:-}" ]] && env_args+=("$EXTRA_ENV")
  "${env_args[@]}" bash "$installer" >"$WORK/installer.log" 2>&1
}

# A stub minisign: records the -P pubkey it was handed, rejects a manifest
# carrying the TAMPERED-SIG marker, accepts everything else. The real
# cryptography is covered by the CLI updater tests (round 7); this stub
# exercises the installer's decision logic, which is what is under test.
mkdir -p "$WORK/fakebin"
cat > "$WORK/fakebin/minisign" <<'EOF'
#!/usr/bin/env bash
file="" pubkey=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    -P) pubkey="$2"; shift 2 ;;
    -m) file="$2"; shift 2 ;;
    *) shift ;;
  esac
done
printf '%s' "$pubkey" > "%WORK%/stub-pubkey"
if grep -q "TAMPERED-SIG" "$file" 2>/dev/null; then exit 1; fi
exit 0
EOF
# Portable in-place substitution (BSD sed's -i needs an extension argument).
WORK="$WORK" python3 -c 'import os, sys; p = sys.argv[1]; s = open(p).read().replace("%WORK%", os.environ["WORK"]); open(p, "w").write(s)' "$WORK/fakebin/minisign"
chmod +x "$WORK/fakebin/minisign"

echo "== 1. install with a multi-platform checksums.txt (only our archive present)"
if run_installer "$INSTALLER" "$WORK/home1"; then
  [[ -L "$WORK/home1-bin/odi" ]] || fail "odi was not symlinked into the bin dir"
  out="$("$WORK/home1-bin/odi")"
  [[ "$out" == "fake odi 0.3.0" ]] || fail "installed odi did not run (got: $out)"
  grep -q "no checksums.txt.minisig published" "$WORK/installer.log" \
    || { cat "$WORK/installer.log" >&2; fail "expected the unsigned-release warning"; }
  pass "installer succeeded and the binary runs"
else
  cat "$WORK/installer.log" >&2
  fail "installer failed on a well-formed release"
fi

echo "== 2. tampered archive is rejected"
printf 'tampered' >> "$WORK/release/download/v${VERSION}/${ARCHIVE}"
if run_installer "$INSTALLER" "$WORK/home2"; then
  fail "installer accepted a tampered archive"
fi
grep -q "Checksum verification failed" "$WORK/installer.log" || { cat "$WORK/installer.log" >&2; fail "expected checksum failure message"; }
pass "tampered archive rejected"

echo "== 3. missing checksum entry is rejected"
cp "$WORK/checksums.good" "$WORK/release/download/v${VERSION}/checksums.txt"
grep -v "$ARCHIVE\$" "$WORK/checksums.good" > "$WORK/release/download/v${VERSION}/checksums.txt"
if run_installer "$INSTALLER" "$WORK/home3"; then
  fail "installer accepted a checksums.txt without our archive"
fi
grep -q "No checksum entry" "$WORK/installer.log" || { cat "$WORK/installer.log" >&2; fail "expected missing-entry message"; }
pass "missing checksum entry rejected"

echo "== 4. signed release with a working verifier installs"
cp "$WORK/checksums.good" "$WORK/release/download/v${VERSION}/checksums.txt"
cp "$WORK/archive.good" "$WORK/release/download/v${VERSION}/${ARCHIVE}"
printf 'untrusted comment: test signature\nFAKE\n' > "$WORK/release/download/v${VERSION}/checksums.txt.minisig"
EXTRA_PATH="$WORK/fakebin" run_installer "$INSTALLER" "$WORK/home4" \
  || { cat "$WORK/installer.log" >&2; fail "signed release did not install"; }
[[ -L "$WORK/home4-bin/odi" ]] || fail "odi was not symlinked into the bin dir (signed case)"
pass "signed release installed"

echo "== 5. tampered manifest is rejected when a signature is published"
printf '# TAMPERED-SIG\n' >> "$WORK/release/download/v${VERSION}/checksums.txt"
if EXTRA_PATH="$WORK/fakebin" run_installer "$INSTALLER" "$WORK/home5"; then
  fail "installer accepted a tampered manifest"
fi
grep -q "Signature verification failed" "$WORK/installer.log" || { cat "$WORK/installer.log" >&2; fail "expected signature failure message"; }
[[ ! -e "$WORK/home5-bin/odi" ]] || fail "binary was installed despite signature failure"
pass "tampered manifest rejected"

echo "== 6. signature published but verifier unavailable fails closed"
cp "$WORK/checksums.good" "$WORK/release/download/v${VERSION}/checksums.txt"
EXTRA_ENV="AGENTIC_ODI_MINISIGN=/nonexistent/minisign" run_installer "$INSTALLER" "$WORK/home6" \
  && fail "installer proceeded without a verifier"
grep -q "minisign not found" "$WORK/installer.log" || { cat "$WORK/installer.log" >&2; fail "expected missing-verifier message"; }
pass "missing verifier refused"

echo "== 7. strict mode refuses an unsigned release"
rm -f "$WORK/release/download/v${VERSION}/checksums.txt.minisig"
EXTRA_ENV="AGENTIC_ODI_REQUIRE_SIGNATURE=1" run_installer "$INSTALLER" "$WORK/home7" \
  && fail "installer proceeded unsigned in strict mode"
grep -q "refusing to install unsigned" "$WORK/installer.log" || { cat "$WORK/installer.log" >&2; fail "expected strict-mode refusal message"; }
pass "strict mode refused unsigned release"

echo "== 8. installer pubkey pin matches tauri.conf.json"
INSTALLER_PUBKEY="$(grep -o 'RWRk[A-Za-z0-9+/=]*' "$INSTALLER" | head -1)"
CONF_PUBKEY="$(python3 -c "
import base64, json, pathlib
conf = pathlib.Path('$REPO_ROOT/apps/studio/src-tauri/tauri.conf.json')
blob = json.loads(conf.read_text())['plugins']['updater']['pubkey']
print(base64.b64decode(blob).decode().splitlines()[1])")"
[[ -n "$INSTALLER_PUBKEY" ]] || fail "no pubkey pin found in install.sh"
[[ "$INSTALLER_PUBKEY" == "$CONF_PUBKEY" ]] || fail "install.sh pubkey pin drifts from tauri.conf.json"
[[ "$(cat "$WORK/stub-pubkey")" == "$CONF_PUBKEY" ]] || fail "stub minisign was not handed the pinned pubkey"
pass "pubkey pins agree"

echo "ALL CHECKS DONE"
