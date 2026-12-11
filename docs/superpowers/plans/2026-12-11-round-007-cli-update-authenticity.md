# Round 7 (CLI self-update authenticity) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `odi update` and auto-update install only archives whose `checksums.txt` carries a valid minisign signature from the pinned updater key, and every caller verifies against the manifest digest — never a hash of the archive itself.

**Architecture:** `download()` fetches `checksums.txt.minisig`, verifies it with the pinned Tauri pubkey (minisign `Ed`/`ED` formats via `cryptography` Ed25519), then returns `(archive_path, manifest_digest)`. Both call sites thread that digest into the unchanged `perform_update`. The release workflow signing step ships as a separate local commit (maintainer pushes; see spec sequencing).

**Tech Stack:** Python 3.10+, `cryptography` Ed25519 (declared in `apps/cli`), minisign file format, pytest with injected fetchers.

**Spec:** `docs/superpowers/specs/2026-12-11-round-007-cli-update-authenticity-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–6 areas — touch none of those files.
- **Merge sequencing:** do not merge the code commit before the release-signing workflow commit is on `main` (prepared locally; push needs `workflow` scope this session lacks).
- Reuse ladder: no new keypair (reuse Tauri's), no new crypto dependency beyond declaring `cryptography` (already in the lock). Provenance: n/a.
- TDD per task; test keys are generated locally per-test, never the real secret.
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

## Review Focus

- Forged manifest + archive (self-consistent, unsigned): `download()` refuses before returning; nothing activates.
- Valid-format signature from a *different* key: refused (key-id/pubkey mismatch).
- Valid signature over *different* checksums bytes (tampered manifest): refused.
- Missing `.minisig` (fetch raises): refused, `UpdateError` naming the signature fetch.
- Happy path: valid minisign over the manifest → `download` returns `(path, manifest_digest)`; `perform_update` receives exactly that digest at both call sites (auto-update and `odi update`), even when the archive's own hash differs in the fake (threading pin).
- Pre-existing behaviours stay: checksum-entry-missing error, archive-fetch wrapping, bad-checksum rejection in `perform_update`, non-HTTPS refusal.

---

### Task 1: Authenticated manifest + threaded digest in `download()`

**Files:**
- Modify: `apps/cli/src/agentic_odi_cli/update.py` (`UPDATE_SIGNING_PUBKEY`, `_verify_checksums_signature`, `download` return + signature fetch/verify)
- Modify: `apps/cli/src/agentic_odi_cli/cli.py:768-770`, `apps/cli/src/agentic_odi_cli/update.py:267-270` (call sites use returned digest; drop self-hash)
- Modify: `apps/cli/pyproject.toml` (declare `cryptography`), `uv.lock`
- Test: `apps/cli/tests/test_update_edges.py` (signing helper + 4 download tests; update archive-failure fake to serve a valid signature), `apps/cli/tests/test_update_command.py` (download fakes return `(archive, digest)`; assert perform receives digest), `apps/cli/tests/test_update_edges.py` maybe-auto fake

**Interfaces:**
- Consumes: pinned minisign pubkey blob (value from `tauri.conf.json` updater.pubkey); `fetch_bytes(url) -> bytes` seam (now also for `checksums.txt.minisig`).
- Produces: `download(version, dest_dir, *, fetch_bytes=None) -> tuple[Path, str]`; `perform_update(version, archive_path, expected_sha, install_root)` unchanged.

- [ ] **Step 1: Write the failing tests**

Test helper (in `test_update_edges.py`): generate an Ed25519 keypair, build
the minisign pubkey blob (`untrusted comment:` line + base64 of
`b"Ed" + key_id(8) + pubkey(32)`), sign checksums bytes as `ED`
(prehashed: Ed25519 over `blake2b(digest)`), build the `.minisig` text
(comment line + base64 of `b"ED" + key_id + signature`). Patch
`update.UPDATE_SIGNING_PUBKEY` to the test blob.

```python
def test_download_refuses_an_unsigned_checksums_file(tmp_path, monkeypatch) -> None:
    # fetcher serves checksums.txt + archive but raises OSError for .minisig
    with pytest.raises(update.UpdateError, match="signature"):
        update.download("0.2.0", tmp_path, fetch_bytes=_fetch)

def test_download_refuses_a_forged_signature(tmp_path, monkeypatch) -> None:
    # .minisig made with a different key than the pinned test pubkey
    with pytest.raises(update.UpdateError, match="signature"):
        update.download(...)
    # assert archive file was not returned/activated

def test_download_refuses_a_tampered_checksums_file(tmp_path, monkeypatch) -> None:
    # signature valid for other bytes; manifest entry tampered afterwards
    with pytest.raises(update.UpdateError, match="signature"):
        update.download(...)

def test_download_returns_the_manifest_digest(tmp_path, monkeypatch) -> None:
    # happy path: assert returned digest == manifest entry == sha256(archive)
```

Update `test_maybe_auto_update_installs_a_newer_release` fake to return
`(archive, "manifest-digest")` and assert `perform_update` received
`"manifest-digest"`; update the three `test_update_command.py` download
fakes likewise and assert the threaded digest in
`test_update_explicit_version_installs`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest apps/cli/tests/test_update_edges.py apps/cli/tests/test_update_command.py -q`
Expected: FAIL — forged/unsigned manifests are accepted today; call sites hash the archive themselves.

- [ ] **Step 3: Declare the dependency**

Add `"cryptography"` to `apps/cli/pyproject.toml` dependencies; run `uv lock`.

- [ ] **Step 4: Implement**

In `update.py`: pin `UPDATE_SIGNING_PUBKEY` (same blob as
`tauri.conf.json`, comment noting the mirror); `_verify_checksums_signature(
checksums_bytes, signature_bytes)` parsing minisign format (two-line file,
base64 payload `algo(2) + key_id(8) + sig(64)`, key-id equality with pinned
key, `Ed` = verify over raw bytes, `ED` = verify over
`hashlib.blake2b(data, digest_size=64)`; any parse/verify failure →
`UpdateError` naming the signature). In `download()`: after fetching the
manifest and finding the entry, fetch `checksums.txt.minisig` (wrap failure
as `UpdateError(...signature...)`), verify, then fetch+verify archive as
today, return `(dest, expected)`. Update both call sites to unpack and
pass `expected`; delete the self-hash lines.

- [ ] **Step 5: Run tests to verify they pass**

Run: `uv run pytest apps/cli/tests/test_update.py apps/cli/tests/test_update_edges.py apps/cli/tests/test_update_command.py apps/cli/tests/test_update_check.py -q`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/cli/src/agentic_odi_cli/update.py apps/cli/src/agentic_odi_cli/cli.py apps/cli/pyproject.toml uv.lock apps/cli/tests/test_update_edges.py apps/cli/tests/test_update_command.py
git commit -m "fix(cli): authenticate the update manifest and verify against it"
```

### Task 2: Prepared release-signing workflow commit (local only)

**Files:**
- Modify: `.github/workflows/release.yml` checksums job (install `minisign`, sign `checksums.txt` with `TAURI_SIGNING_PRIVATE_KEY`, upload `checksums.txt.minisig` with the release)

- [ ] **Step 1: Write the workflow change as its own commit**

`ci(release): sign checksums.txt with the updater minisign key` — the
checksums job gains a step that installs minisign (pinned release binary
download or apt, matching runner), decodes
`TAURI_SIGNING_PRIVATE_KEY` to a temp secret file (0600, deleted after),
runs `minisign -S -s <key> -m checksums.txt`, and the upload step's `files:`
gains `checksums.txt.minisig`. Fail the job if the secret is absent
(fail-closed, mirroring `tauri-release.yml:103-108`).

- [ ] **Step 2: Attempt push; expect workflow-scope rejection**

Run: `git push`
Expected: remote rejects `.github/workflows/release.yml` (OAuth token lacks
`workflow` scope). Record the local commit hash in the PR body as the
maintainer-applied prerequisite; do not force, do not bypass protections.

### Task 3: Verify, docs, PR

**Files:**
- Modify: `docs/installation.md` (updater/checksum paragraphs) to state the
  signature requirement and the merge sequencing.

- [ ] **Step 1: Doc update** — signature gate, pinned pubkey source
  (tauri.conf.json), and the "workflow commit lands first" sequencing note.

- [ ] **Step 2: Verification tiers**

Run: `uv run python scripts/verify.py --changed`
Expected: PASS; then `uv run python scripts/verify.py --default` before
ready-for-review. Report tiers honestly; state plainly in the PR body that
the workflow commit is **not pushed** and the code must not merge before it
lands on `main`.

- [ ] **Step 3: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main`
(the local workflow commit is not in the pushed diff — say so); check
`body-truth`; update the draft PR from the plan commit.
