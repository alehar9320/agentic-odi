#!/usr/bin/env bash
#
# Simulate a published GitHub release locally and run scripts/install.sh against
# it, exactly as the release e2e workflow would. Checks:
#   1. install succeeds when checksums.txt lists every platform (only ours exists)
#   2. install fails when our archive is tampered with
#   3. install fails when checksums.txt has no entry for our archive
#   4. install succeeds when a signature is published and verifies
#   5. tampered manifest, malformed signature, and signature from a different
#      key fail closed
#   6. a published signature with minisign unavailable fails closed
#   7. strict mode refuses an unsigned release
#   8. a non-404 signature fetch failure fails closed instead of looking absent
#   9. installer pubkey pin matches tauri.conf.json
#  10. file:// base URLs work both signed and unsigned (and respect strict mode)
#  11. missing sha256 tool fails closed instead of installing unverified archive
#  12. file://localhost/... and percent-encoded paths verify signatures (no silent 404 fallback)
#  13. dangling symlink checksums.txt.minisig in file:// base fails closed without strict mode
#  14. an older, flat archive (no `odi/` wrapper) still installs and runs
#
# Usage: bash scripts/tests/install_e2e.sh   (PORT=8731 by default)
#
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
INSTALLER="${INSTALLER:-$REPO_ROOT/scripts/install.sh}"
WORK="$(mktemp -d)"
PORT="${PORT:-8731}"
VERSION="0.3.0"
LEGACY_VERSION="0.2.0"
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
mkdir -p "$WORK/release/download/v${VERSION}" "$WORK/bundle/odi"
cat > "$WORK/bundle/odi/odi" <<'EOF'
#!/usr/bin/env bash
echo "fake odi 0.3.0"
EOF
chmod +x "$WORK/bundle/odi/odi"
# Mirror scripts/build_binary.sh: the bundle is wrapped in an `odi/` directory.
tar -C "$WORK/bundle" -czf "$WORK/release/download/v${VERSION}/${ARCHIVE}" odi

(
  cd "$WORK/release/download/v${VERSION}"
  sha256sum "$ARCHIVE" > checksums.txt
  for other in linux_arm64 macos_arm64 macos_x86_64 windows_x86_64; do
    [[ "$other" == "$TARGET" ]] && continue
    echo "0000000000000000000000000000000000000000000000000000000000000000  odi_${VERSION}_${other}.tar.gz" >> checksums.txt
  done
)
# A release published before the `odi/` wrapper existed: flat, binary at the
# archive root. install.sh must keep installing these.
mkdir -p "$WORK/release/download/v${LEGACY_VERSION}" "$WORK/legacy"
cat > "$WORK/legacy/odi" <<'EOF'
#!/usr/bin/env bash
echo "fake odi 0.2.0"
EOF
chmod +x "$WORK/legacy/odi"
LEGACY_ARCHIVE="odi_${LEGACY_VERSION}_${TARGET}.tar.gz"
tar -C "$WORK/legacy" -czf "$WORK/release/download/v${LEGACY_VERSION}/${LEGACY_ARCHIVE}" .
(
  cd "$WORK/release/download/v${LEGACY_VERSION}"
  sha256sum "$LEGACY_ARCHIVE" > checksums.txt
)

cp "$WORK/release/download/v${VERSION}/checksums.txt" "$WORK/checksums.good"
cp "$WORK/release/download/v${VERSION}/${ARCHIVE}" "$WORK/archive.good"

# --- serve it ----------------------------------------------------------------
cat > "$WORK/serve_release.py" <<'EOF'
import http.server
import os
import sys

port, root, fail_flag = int(sys.argv[1]), sys.argv[2], sys.argv[3]


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=root, **kwargs)

    def do_GET(self):
        if self.path.endswith(".minisig") and os.path.exists(fail_flag):
            self.send_error(503, "simulated signature fetch outage")
            return
        super().do_GET()

    def log_message(self, *args):
        pass


http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
EOF
( exec python3 "$WORK/serve_release.py" "$PORT" "$WORK/release" "$WORK/fail-signature" >/dev/null 2>&1 ) &
SERVER_PID=$!
for _ in $(seq 1 40); do
  curl -sf -o /dev/null "http://127.0.0.1:${PORT}/download/v${VERSION}/checksums.txt" && break
  sleep 0.25
done
curl -sf -o /dev/null "http://127.0.0.1:${PORT}/download/v${VERSION}/checksums.txt" \
  || fail "local release server did not come up"

run_installer() { # $1 = installer path (overridable for regression checks), $2 = home dir, $3 = version
  local installer="${1:-$INSTALLER}" home="$2" version="${3:-$VERSION}"
  rm -rf "$home" "${home}-bin"
  local env_args=(
    env -i "PATH=${EXTRA_PATH:+$EXTRA_PATH:}$PATH" "HOME=$WORK"
    "AGENTIC_ODI_VERSION=$version"
    "AGENTIC_ODI_BASE_URL=http://127.0.0.1:${PORT}"
    "AGENTIC_ODI_INSTALL_DIR=$home"
    "AGENTIC_ODI_BIN_DIR=${home}-bin"
  )
  [[ -n "${EXTRA_ENV:-}" ]] && env_args+=("$EXTRA_ENV")
  "${env_args[@]}" bash "$installer" >"$WORK/installer.log" 2>&1
}

# Test fixture for the stub minisign: structurally valid minisign framing
# with the key id from tauri.conf.json, plus a test-sha256 trusted comment
# binding the manifest bytes. This is not a real Ed25519 signature; the stub
# exercises installer argument passing and refusal routing. Real cryptography
# is delegated to the external `minisign` binary and is not exercised here.
mkdir -p "$WORK/fakebin"
WORK="$WORK" CONF="$REPO_ROOT/apps/studio/src-tauri/tauri.conf.json" python3 - <<'PY'
import base64
import hashlib
import json
import os
import pathlib
import re

work = pathlib.Path(os.environ["WORK"])
conf = pathlib.Path(os.environ["CONF"])
blob = json.loads(conf.read_text())["plugins"]["updater"]["pubkey"]
key_lines = [
    line.strip()
    for line in base64.b64decode(blob).decode().splitlines()
    if line.strip() and not line.startswith("untrusted comment")
]
assert len(key_lines) == 1
pubkey = key_lines[0]
pub = base64.b64decode(pubkey)
assert len(pub) == 42 and pub[:2] in (b"Ed", b"ED")
key_id = pub[2:10]
digest = hashlib.sha256((work / "checksums.good").read_bytes()).hexdigest()
(work / "conf-pubkey").write_text(pubkey)


def write_signature(path, sig_bytes, comment_digest):
    path.write_text(
        "untrusted comment: test fixture (stub, not a real signature)\n"
        + base64.b64encode(sig_bytes).decode()
        + "\n"
        + f"trusted comment: test-sha256:{comment_digest}\n"
        + base64.b64encode(b"\0" * 64).decode()
        + "\n"
    )


write_signature(work / "signature.good", pub[:2] + key_id + b"\0" * 64, digest)
(work / "signature.malformed").write_text("untrusted comment: malformed\nFAKE\n")
wrong_key_id = bytes([key_id[0] ^ 0xFF]) + key_id[1:]
write_signature(work / "signature.wrongkey", pub[:2] + wrong_key_id + b"\0" * 64, digest)
PY
cat > "$WORK/fakebin/minisign" <<'EOF'
#!/usr/bin/env python3
"""Stub minisign: checks CLI shape, framing, key id, and a test digest."""
import base64
import binascii
import hashlib
import pathlib
import sys

args = sys.argv[1:]
opts = {}
verify = False
i = 0
while i < len(args):
    arg = args[i]
    if arg == "-V":
        verify = True
        i += 1
    elif arg in ("-P", "-m", "-x") and i + 1 < len(args):
        opts[arg] = args[i + 1]
        i += 2
    else:
        sys.exit(2)
if not verify or set(opts) != {"-P", "-m", "-x"}:
    sys.exit(2)
pubkey = opts["-P"]
manifest = pathlib.Path(opts["-m"])
signature = pathlib.Path(opts["-x"])
pathlib.Path("%WORK%/stub-pubkey").write_text(pubkey)
try:
    if manifest.name != "checksums.txt" or signature.name != "checksums.txt.minisig":
        sys.exit(2)
    pub = base64.b64decode(pubkey, validate=True)
    lines = [line.strip() for line in signature.read_text().splitlines() if line.strip()]
    if len(pub) != 42 or pub[:2] not in (b"Ed", b"ED"):
        sys.exit(1)
    if len(lines) != 4 or not lines[0].startswith("untrusted comment:"):
        sys.exit(1)
    if not lines[2].startswith("trusted comment:"):
        sys.exit(1)
    sig = base64.b64decode(lines[1], validate=True)
    global_sig = base64.b64decode(lines[3], validate=True)
    if len(sig) != 74 or sig[:2] not in (b"Ed", b"ED") or sig[2:10] != pub[2:10]:
        sys.exit(1)
    if len(global_sig) != 64:
        sys.exit(1)
    prefix = "trusted comment: test-sha256:"
    if not lines[2].startswith(prefix):
        sys.exit(1)
    if hashlib.sha256(manifest.read_bytes()).hexdigest() != lines[2][len(prefix):]:
        sys.exit(1)
except (OSError, ValueError, binascii.Error):
    sys.exit(1)
sys.exit(0)
EOF
# Portable in-place substitution (BSD sed's -i needs an extension argument).
WORK="$WORK" python3 -c 'import os, sys; p = sys.argv[1]; s = open(p).read().replace("%WORK%", os.environ["WORK"]); open(p, "w").write(s)' "$WORK/fakebin/minisign"
chmod +x "$WORK/fakebin/minisign"

echo "== 1. install with a multi-platform checksums.txt (only our archive present)"
if run_installer "$INSTALLER" "$WORK/home1" "$VERSION"; then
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
if run_installer "$INSTALLER" "$WORK/home2" "$VERSION"; then
  fail "installer accepted a tampered archive"
fi
grep -q "Checksum verification failed" "$WORK/installer.log" || { cat "$WORK/installer.log" >&2; fail "expected checksum failure message"; }
pass "tampered archive rejected"

echo "== 3. missing checksum entry is rejected"
cp "$WORK/checksums.good" "$WORK/release/download/v${VERSION}/checksums.txt"
grep -v "$ARCHIVE\$" "$WORK/checksums.good" > "$WORK/release/download/v${VERSION}/checksums.txt"
if run_installer "$INSTALLER" "$WORK/home3" "$VERSION"; then
  fail "installer accepted a checksums.txt without our archive"
fi
grep -q "No checksum entry" "$WORK/installer.log" || { cat "$WORK/installer.log" >&2; fail "expected missing-entry message"; }
pass "missing checksum entry rejected"

echo "== 4. signed release with a working verifier installs"
cp "$WORK/checksums.good" "$WORK/release/download/v${VERSION}/checksums.txt"
cp "$WORK/archive.good" "$WORK/release/download/v${VERSION}/${ARCHIVE}"
cp "$WORK/signature.good" "$WORK/release/download/v${VERSION}/checksums.txt.minisig"
EXTRA_ENV="AGENTIC_ODI_MINISIGN=$WORK/fakebin/minisign" run_installer "$INSTALLER" "$WORK/home4" \
  || { cat "$WORK/installer.log" >&2; fail "signed release did not install"; }
[[ -L "$WORK/home4-bin/odi" ]] || fail "odi was not symlinked into the bin dir (signed case)"
pass "signed release installed"

echo "== 5a. tampered manifest is rejected when a signature is published"
cp "$WORK/signature.good" "$WORK/release/download/v${VERSION}/checksums.txt.minisig"
printf '\n# tampered\n' >> "$WORK/release/download/v${VERSION}/checksums.txt"
if EXTRA_PATH="$WORK/fakebin" run_installer "$INSTALLER" "$WORK/home5"; then
  fail "installer accepted a tampered manifest"
fi
grep -q "Signature verification failed" "$WORK/installer.log" || { cat "$WORK/installer.log" >&2; fail "expected signature failure message"; }
[[ ! -e "$WORK/home5-bin/odi" ]] || fail "binary was installed despite signature failure"
pass "tampered manifest rejected"

echo "== 5b. malformed signature is rejected"
cp "$WORK/checksums.good" "$WORK/release/download/v${VERSION}/checksums.txt"
cp "$WORK/signature.malformed" "$WORK/release/download/v${VERSION}/checksums.txt.minisig"
if EXTRA_PATH="$WORK/fakebin" run_installer "$INSTALLER" "$WORK/home5b"; then
  fail "installer accepted a malformed signature"
fi
grep -q "Signature verification failed" "$WORK/installer.log" || { cat "$WORK/installer.log" >&2; fail "expected malformed-signature failure message"; }
[[ ! -e "$WORK/home5b-bin/odi" ]] || fail "binary was installed despite malformed signature"
pass "malformed signature rejected"

echo "== 5c. signature from a different key is rejected"
cp "$WORK/signature.wrongkey" "$WORK/release/download/v${VERSION}/checksums.txt.minisig"
if EXTRA_PATH="$WORK/fakebin" run_installer "$INSTALLER" "$WORK/home5c"; then
  fail "installer accepted a signature with a different key id"
fi
grep -q "Signature verification failed" "$WORK/installer.log" || { cat "$WORK/installer.log" >&2; fail "expected wrong-key failure message"; }
[[ ! -e "$WORK/home5c-bin/odi" ]] || fail "binary was installed despite wrong-key signature"
pass "wrong-key signature rejected"

echo "== 6. signature published but verifier unavailable fails closed"
cp "$WORK/checksums.good" "$WORK/release/download/v${VERSION}/checksums.txt"
cp "$WORK/signature.good" "$WORK/release/download/v${VERSION}/checksums.txt.minisig"
EXTRA_ENV="AGENTIC_ODI_MINISIGN=/nonexistent/minisign" run_installer "$INSTALLER" "$WORK/home6" \
  && fail "installer proceeded without a verifier"
grep -q "minisign not found" "$WORK/installer.log" || { cat "$WORK/installer.log" >&2; fail "expected missing-verifier message"; }
[[ ! -e "$WORK/home6-bin/odi" ]] || fail "binary was installed despite missing verifier"
pass "missing verifier refused"

echo "== 7. strict mode refuses an unsigned release"
rm -f "$WORK/release/download/v${VERSION}/checksums.txt.minisig"
EXTRA_ENV="AGENTIC_ODI_REQUIRE_SIGNATURE=1" run_installer "$INSTALLER" "$WORK/home7" \
  && fail "installer proceeded unsigned in strict mode"
grep -q "refusing to install unsigned" "$WORK/installer.log" || { cat "$WORK/installer.log" >&2; fail "expected strict-mode refusal message"; }
[[ ! -e "$WORK/home7-bin/odi" ]] || fail "binary was installed in strict mode"
pass "strict mode refused unsigned release"

echo "== 8. failed signature fetch (HTTP 503) fails closed"
cp "$WORK/signature.good" "$WORK/release/download/v${VERSION}/checksums.txt.minisig"
touch "$WORK/fail-signature"
if run_installer "$INSTALLER" "$WORK/home8"; then
  fail "installer proceeded after a signature fetch error"
fi
grep -q "Unexpected HTTP 503" "$WORK/installer.log" || { cat "$WORK/installer.log" >&2; fail "expected signature fetch error message"; }
[[ ! -e "$WORK/home8-bin/odi" ]] || fail "binary was installed after signature fetch error"
rm -f "$WORK/fail-signature"
pass "signature fetch error refused"

echo "== 9. installer pubkey pin matches tauri.conf.json"
INSTALLER_PUBKEY="$(INSTALLER="$INSTALLER" python3 - <<'PY'
import os
import pathlib
import re

text = pathlib.Path(os.environ["INSTALLER"]).read_text()
match = re.search(r'^UPDATE_PUBKEY="([^"]+)"', text, re.MULTILINE)
print(match.group(1) if match else "")
PY
)"
CONF_PUBKEY="$(cat "$WORK/conf-pubkey")"
[[ -n "$INSTALLER_PUBKEY" ]] || fail "no pubkey pin found in install.sh"
[[ "$INSTALLER_PUBKEY" == "$CONF_PUBKEY" ]] || fail "install.sh pubkey pin drifts from tauri.conf.json"
[[ "$(cat "$WORK/stub-pubkey")" == "$CONF_PUBKEY" ]] || fail "stub minisign was not handed the pinned pubkey"
pass "pubkey pins agree"

echo "== 10. file:// base URL handles signed and unsigned releases"
cp "$WORK/checksums.good" "$WORK/release/download/v${VERSION}/checksums.txt"
cp "$WORK/archive.good" "$WORK/release/download/v${VERSION}/${ARCHIVE}"
cp "$WORK/signature.good" "$WORK/release/download/v${VERSION}/checksums.txt.minisig"
env -i "PATH=${PATH}" "HOME=$WORK" \
  "AGENTIC_ODI_VERSION=$VERSION" \
  "AGENTIC_ODI_BASE_URL=file://${WORK}/release" \
  "AGENTIC_ODI_INSTALL_DIR=$WORK/home10a" \
  "AGENTIC_ODI_BIN_DIR=$WORK/home10a-bin" \
  "AGENTIC_ODI_MINISIGN=$WORK/fakebin/minisign" \
  bash "$INSTALLER" >"$WORK/installer.log" 2>&1 \
  || { cat "$WORK/installer.log" >&2; fail "signed file:// install failed"; }
[[ -L "$WORK/home10a-bin/odi" ]] || fail "odi was not symlinked (signed file://)"

rm -f "$WORK/release/download/v${VERSION}/checksums.txt.minisig"
env -i "PATH=${PATH}" "HOME=$WORK" \
  "AGENTIC_ODI_VERSION=$VERSION" \
  "AGENTIC_ODI_BASE_URL=file://${WORK}/release" \
  "AGENTIC_ODI_INSTALL_DIR=$WORK/home10b" \
  "AGENTIC_ODI_BIN_DIR=$WORK/home10b-bin" \
  bash "$INSTALLER" >"$WORK/installer.log" 2>&1 \
  || { cat "$WORK/installer.log" >&2; fail "unsigned file:// install failed"; }
grep -q "no checksums.txt.minisig published" "$WORK/installer.log" \
  || { cat "$WORK/installer.log" >&2; fail "expected unsigned warning for file://"; }
pass "file:// base URL works for signed and unsigned releases"

echo "== 11. missing sha256 tool fails closed"
mkdir -p "$WORK/no-sha-bin"
for tool in bash env uname curl mktemp rm mkdir awk basename dirname cat ln mv tar; do
  tool_path="$(command -v "$tool" || true)"
  [[ -n "$tool_path" ]] && ln -sf "$tool_path" "$WORK/no-sha-bin/$tool"
done
ln -sf "$(python3 -c 'import sys; print(sys.executable)')" "$WORK/no-sha-bin/python3"
cp "$WORK/checksums.good" "$WORK/release/download/v${VERSION}/checksums.txt"
cp "$WORK/signature.good" "$WORK/release/download/v${VERSION}/checksums.txt.minisig"
if env -i "PATH=$WORK/no-sha-bin" "HOME=$WORK" \
  "AGENTIC_ODI_VERSION=$VERSION" \
  "AGENTIC_ODI_BASE_URL=http://127.0.0.1:${PORT}" \
  "AGENTIC_ODI_INSTALL_DIR=$WORK/home11" \
  "AGENTIC_ODI_BIN_DIR=$WORK/home11-bin" \
  "AGENTIC_ODI_MINISIGN=$WORK/fakebin/minisign" \
  bash "$INSTALLER" >"$WORK/installer.log" 2>&1; then
  fail "installer proceeded without sha256sum or shasum"
fi
grep -q "No sha256 tool found" "$WORK/installer.log" \
  || { cat "$WORK/installer.log" >&2; fail "expected missing sha256 tool message"; }
[[ ! -e "$WORK/home11-bin/odi" ]] || fail "binary was installed without sha256 verification"
pass "missing sha256 tool refused"

echo "== 12. file://localhost/... and percent-encoded paths verify signatures (no 404 fallback)"
rm -rf "$WORK/release dir"
cp -R "$WORK/release" "$WORK/release dir"
cp "$WORK/checksums.good" "$WORK/release dir/download/v${VERSION}/checksums.txt"
cp "$WORK/archive.good" "$WORK/release dir/download/v${VERSION}/${ARCHIVE}"
cp "$WORK/signature.good" "$WORK/release dir/download/v${VERSION}/checksums.txt.minisig"
env -i "PATH=${PATH}" "HOME=$WORK" \
  "AGENTIC_ODI_VERSION=$VERSION" \
  "AGENTIC_ODI_BASE_URL=file://localhost${WORK}/release%20dir" \
  "AGENTIC_ODI_INSTALL_DIR=$WORK/home12a" \
  "AGENTIC_ODI_BIN_DIR=$WORK/home12a-bin" \
  "AGENTIC_ODI_MINISIGN=$WORK/fakebin/minisign" \
  bash "$INSTALLER" >"$WORK/installer.log" 2>&1 \
  || { cat "$WORK/installer.log" >&2; fail "signed file://localhost/...%20dir install failed"; }
[[ -L "$WORK/home12a-bin/odi" ]] || fail "odi was not symlinked (signed file://localhost/...%20dir)"
if grep -q "no checksums.txt.minisig published" "$WORK/installer.log"; then
  cat "$WORK/installer.log" >&2
  fail "file://localhost/...%20dir silently fell back to unsigned warning"
fi

# Prove signature verification actually ran (not silent 404) by refusing a wrong-key signature
cp "$WORK/signature.wrongkey" "$WORK/release dir/download/v${VERSION}/checksums.txt.minisig"
if env -i "PATH=${PATH}" "HOME=$WORK" \
  "AGENTIC_ODI_VERSION=$VERSION" \
  "AGENTIC_ODI_BASE_URL=file://localhost${WORK}/release%20dir" \
  "AGENTIC_ODI_INSTALL_DIR=$WORK/home12b" \
  "AGENTIC_ODI_BIN_DIR=$WORK/home12b-bin" \
  "AGENTIC_ODI_MINISIGN=$WORK/fakebin/minisign" \
  bash "$INSTALLER" >"$WORK/installer.log" 2>&1; then
  fail "file://localhost/...%20dir accepted wrong-key signature"
fi
grep -q "Signature verification failed" "$WORK/installer.log" \
  || { cat "$WORK/installer.log" >&2; fail "expected signature failure for file://localhost/...%20dir"; }
[[ ! -e "$WORK/home12b-bin/odi" ]] || fail "binary installed despite bad signature on file://localhost/...%20dir"

# Also check file:///...%20dir without localhost host
if env -i "PATH=${PATH}" "HOME=$WORK" \
  "AGENTIC_ODI_VERSION=$VERSION" \
  "AGENTIC_ODI_BASE_URL=file://${WORK}/release%20dir" \
  "AGENTIC_ODI_INSTALL_DIR=$WORK/home12c" \
  "AGENTIC_ODI_BIN_DIR=$WORK/home12c-bin" \
  "AGENTIC_ODI_MINISIGN=$WORK/fakebin/minisign" \
  bash "$INSTALLER" >"$WORK/installer.log" 2>&1; then
  fail "file:///...%20dir accepted wrong-key signature"
fi
grep -q "Signature verification failed" "$WORK/installer.log" \
  || { cat "$WORK/installer.log" >&2; fail "expected signature failure for file:///...%20dir"; }
[[ ! -e "$WORK/home12c-bin/odi" ]] || fail "binary installed despite bad signature on file:///...%20dir"

# Genuinely absent signature in file://localhost/...%20dir still falls back to unsigned warning
rm -f "$WORK/release dir/download/v${VERSION}/checksums.txt.minisig"
env -i "PATH=${PATH}" "HOME=$WORK" \
  "AGENTIC_ODI_VERSION=$VERSION" \
  "AGENTIC_ODI_BASE_URL=file://localhost${WORK}/release%20dir" \
  "AGENTIC_ODI_INSTALL_DIR=$WORK/home12d" \
  "AGENTIC_ODI_BIN_DIR=$WORK/home12d-bin" \
  bash "$INSTALLER" >"$WORK/installer.log" 2>&1 \
  || { cat "$WORK/installer.log" >&2; fail "unsigned file://localhost/...%20dir install failed"; }
grep -q "no checksums.txt.minisig published" "$WORK/installer.log" \
  || { cat "$WORK/installer.log" >&2; fail "expected unsigned warning for genuinely missing signature in file://localhost/...%20dir"; }
pass "file://localhost/... and percent-encoded paths verify signatures consistently"

echo "== 13. dangling symlink checksums.txt.minisig in file:// base fails closed"
rm -f "$WORK/release/download/v${VERSION}/checksums.txt.minisig"
ln -s "$WORK/does-not-exist.minisig" "$WORK/release/download/v${VERSION}/checksums.txt.minisig"
if env -i "PATH=${PATH}" "HOME=$WORK" \
  "AGENTIC_ODI_VERSION=$VERSION" \
  "AGENTIC_ODI_BASE_URL=file://${WORK}/release" \
  "AGENTIC_ODI_INSTALL_DIR=$WORK/home13a" \
  "AGENTIC_ODI_BIN_DIR=$WORK/home13a-bin" \
  bash "$INSTALLER" >"$WORK/installer.log" 2>&1; then
  fail "installer proceeded with dangling symlink signature (file://)"
fi
grep -q "Could not fetch checksums.txt.minisig" "$WORK/installer.log" \
  || { cat "$WORK/installer.log" >&2; fail "expected fetch failure message for dangling symlink"; }
[[ ! -e "$WORK/home13a-bin/odi" ]] || fail "binary installed despite dangling symlink signature"

ln -s "$WORK/does-not-exist.minisig" "$WORK/release dir/download/v${VERSION}/checksums.txt.minisig"
if env -i "PATH=${PATH}" "HOME=$WORK" \
  "AGENTIC_ODI_VERSION=$VERSION" \
  "AGENTIC_ODI_BASE_URL=file://localhost${WORK}/release%20dir" \
  "AGENTIC_ODI_INSTALL_DIR=$WORK/home13b" \
  "AGENTIC_ODI_BIN_DIR=$WORK/home13b-bin" \
  bash "$INSTALLER" >"$WORK/installer.log" 2>&1; then
  fail "installer proceeded with dangling symlink signature (file://localhost/...%20dir)"
fi
grep -q "Could not fetch checksums.txt.minisig" "$WORK/installer.log" \
  || { cat "$WORK/installer.log" >&2; fail "expected fetch failure message for dangling symlink in release%20dir"; }
[[ ! -e "$WORK/home13b-bin/odi" ]] || fail "binary installed despite dangling symlink signature in release%20dir"
pass "dangling symlink signature refused without strict mode"

echo "== 14. a pre-change flat archive still installs"
if run_installer "$INSTALLER" "$WORK/home14" "$LEGACY_VERSION"; then
  [[ -L "$WORK/home14-bin/odi" ]] || fail "legacy install did not symlink odi into the bin dir"
  out="$("$WORK/home14-bin/odi")"
  [[ "$out" == "fake odi 0.2.0" ]] || fail "legacy archive did not install a runnable odi (got: $out)"
  pass "flat (pre-odi-root) archive installs"
else
  cat "$WORK/installer.log" >&2
  fail "installer rejected a flat archive from an older release"
fi
echo "ALL CHECKS DONE"
