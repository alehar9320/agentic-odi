# Round 16 (install.sh signature verification) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for checking off.

**Goal:** `install.sh` verifies `checksums.txt.minisig` whenever a signature is published (fail-closed on bad signature or missing verifier), warns and proceeds checksum-only when none is published yet, and supports strict mode via `AGENTIC_ODI_REQUIRE_SIGNATURE=1`.

**Architecture:** Add `UPDATE_PUBKEY` pin + `_verify_checksums_signature()` to `install.sh` (optional sig download → missing-verifier refusal → `minisign -V` → checksum verify → extract), extend the loopback e2e harness with a stub minisign and five signature cases, and make the harness target overridable for arm64 sandboxes.

**Tech Stack:** Bash, curl, minisign CLI (stubbed in tests), loopback `python3 -m http.server`.

**Spec:** `docs/superpowers/specs/2026-12-11-round-016-installer-signature-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–15 areas — touch none of those hunks. `install.ps1` is out of scope (follow-up candidate, recorded in spec).
- Reuse ladder: pin reuses the existing Tauri updater pubkey (third pin, equality-guarded by e2e); no new downloads of verifier binaries. Provenance: n/a.
- TDD: e2e cases 4–8 written first and watched failing against the current installer (forged/tampered manifests install today).
- Sandbox disk nearly full: e2e uses mktemp dirs; clean up after runs.

## Review Focus

- Forged archive + forged checksums (consistent pair): rejected only when a signature is published and invalid/missing-verifier; with no signature published the transitional warning path installs (documented expiry).
- Tampered checksums after signing (sig valid for other bytes): stub minisign rejects → installer exits non-zero, no symlink/binary installed.
- Signature present, minisign absent (`AGENTIC_ODI_MINISIGN=/nonexistent`): fail closed, message names the missing verifier.
- Signature absent + `AGENTIC_ODI_REQUIRE_SIGNATURE=1`: fail closed before extraction.
- Signature absent (default): warning printed, checksum verification still enforced (existing checks 1–3 unchanged).
- Pinned pubkey in installer == `tauri.conf.json` pubkey line (drift guard in harness).
- Existing checks 1–3 (multi-platform checksums, tampered archive, missing entry) stay green on both x86_64 (CI) and arm64 (this sandbox, via `TARGET` override).

---

### Task 1: E2E harness — target override + signature cases (RED)

**Files:**
- Modify: `scripts/tests/install_e2e.sh` (`TARGET="${TARGET:-linux_x86_64}"`, skip `TARGET` in the other-platforms loop, stub-minisign builder, cases 4–8, pin-consistency check)

**Interfaces:**
- Consumes: loopback release server + `run_installer` env pattern already in the harness.
- Produces: cases that Task 2's installer change must pass.

- [ ] **Step 1: Extend the harness**

  - `TARGET="${TARGET:-linux_x86_64}"`; other-platforms loop skips `$TARGET`.
  - Stub minisign at `$WORK/fakebin/minisign`: parses `-m <file>`; exits 1
    if the file contains `TAMPERED-SIG`, else 0; records the `-P` argument
    to `$WORK/stub-pubkey` for the pin check.
  - Case 4 (signed happy): publish `checksums.txt.minisig` (dummy two-line
    content), run installer with stub on PATH → succeeds, binary runs,
    stub received the pinned pubkey.
  - Case 5 (tampered manifest): checksums.txt gains a `# TAMPERED-SIG`
    comment line (archive entry intact) → installer fails, no `odi` symlink.
  - Case 6 (sig present, verifier missing): publish sig, run with
    `AGENTIC_ODI_MINISIGN=/nonexistent/minisign` → fails, message mentions minisign.
  - Case 7 (strict absent): remove sig, `AGENTIC_ODI_REQUIRE_SIGNATURE=1` → fails.
  - Case 8 (pin drift guard): extract pinned pubkey from `install.sh` and
    from `tauri.conf.json` (via python3 json) → equal.
  - Case 1 gains: warning text present in installer log (no signature published).

- [ ] **Step 2: Run the harness to verify the new cases fail**

Run: `TARGET=linux_arm64 bash scripts/tests/install_e2e.sh`
Expected: FAIL at case 4/5/6/7/8 — current installer ignores signatures
entirely (tampered manifest installs; strict mode unknown).

### Task 2: Signature verification in install.sh

**Files:**
- Modify: `scripts/install.sh` (`UPDATE_PUBKEY` pin, `_verify_checksums_signature()`, invoked in `main()` after downloads, before `sha256_verify`)

**Interfaces:**
- Consumes: `minisign` CLI (`-V -P <pubkey> -m <file> -x <sigfile>`) via `AGENTIC_ODI_MINISIGN` (default `minisign`); `AGENTIC_ODI_REQUIRE_SIGNATURE` env.
- Produces: transitional semantics from the spec (present-but-invalid → exit 1; present-but-unverifiable → exit 1; absent → warn, or exit 1 in strict mode).

- [ ] **Step 1: Implement**

```bash
# Pinned updater pubkey (minisign base64 line). Must match
# apps/studio/src-tauri/tauri.conf.json plugins.updater.pubkey and
# UPDATE_SIGNING_PUBKEY in apps/cli/src/agentic_odi_cli/update.py;
# scripts/tests/install_e2e.sh asserts the tauri.conf.json equality.
UPDATE_PUBKEY="RWRkysDP8OfRuHp1s4+h23VFsa/hrj48dNCX3PduOW1xVVNQewjjVZL7"

verify_checksums_signature() {
  local dl_base="$1" checksums="$2" tmpdir="$3"
  local sig_name="checksums.txt.minisig"
  if ! curl -fsSL "${dl_base}/${sig_name}" -o "${tmpdir}/${sig_name}" 2>/dev/null; then
    if [[ "${AGENTIC_ODI_REQUIRE_SIGNATURE:-}" == "1" ]]; then
      echo "No ${sig_name} published for this release; refusing to install unsigned (AGENTIC_ODI_REQUIRE_SIGNATURE=1)" >&2
      exit 1
    fi
    echo "Warning: no ${sig_name} published for this release; verifying checksum only (pre-signing release)" >&2
    return
  fi
  local minisign_bin="${AGENTIC_ODI_MINISIGN:-minisign}"
  if ! command -v "$minisign_bin" >/dev/null 2>&1; then
    echo "Signature present but minisign not found (looked for: ${minisign_bin}); refusing to install unverified. Install minisign or set AGENTIC_ODI_MINISIGN." >&2
    exit 1
  fi
  if ! "$minisign_bin" -V -P "$UPDATE_PUBKEY" -m "$checksums" -x "${tmpdir}/${sig_name}" >/dev/null 2>&1; then
    echo "Signature verification failed for checksums.txt" >&2
    exit 1
  fi
}
```

Call it in `main()` between the checksums download and `sha256_verify`.
Update the header comment to describe the transitional semantics + expiry.

- [ ] **Step 2: Run the harness to verify all cases pass**

Run: `TARGET=linux_arm64 bash scripts/tests/install_e2e.sh`
Expected: PASS (cases 1–8). Also run default-target syntax check:
`bash -n scripts/install.sh scripts/tests/install_e2e.sh`.

- [ ] **Step 3: Commit**

```bash
git add scripts/install.sh scripts/tests/install_e2e.sh
git commit -m "fix(installer): verify the signed manifest when one is published"
```

### Task 3: Docs, verify, PR

**Files:**
- Modify: `docs/installation.md` (installer verification paragraph ~:24: signatures verified when published; strict-mode env; ps1 follow-up note).

- [ ] **Step 1: Doc update** — one short paragraph by the existing
  "Both installers verify the download against checksums.txt" sentence
  (note ps1 does not verify signatures yet).

- [ ] **Step 2: Changed-slice verification**

Run: `bash scripts/tests/install_e2e.sh` (x86_64 default target where the
host permits; arm64 override locally) and
`uv run python scripts/verify.py --changed`, then
`uv run python scripts/verify.py --default` — report actual outcomes
(local Studio typecheck may fail on stale `node_modules` if selected;
this diff touches no TS).

- [ ] **Step 3: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main --head-ref origin/opencode/2026-12-11-round-016`; check `body-truth`; update the draft PR from the plan commit; state the transitional semantics + expiry plainly.
