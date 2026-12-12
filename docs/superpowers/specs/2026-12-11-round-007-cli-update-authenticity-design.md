# Round 7 design: CLI self-update must authenticate the release, not checksum itself

**Status:** approved by the round directive (next queued flaw from the
Round 1 audit). Fresh branch from `origin/main`; PRs #1448–#1456 screened.
**Merge sequencing caveat (read first):** the code change fails closed on
unsigned releases. The release-workflow signing step must land on `main`
first — it is prepared as a local commit on this branch
(`ci(release): sign checksums.txt with minisign`) that this session's
credential cannot push (no `workflow` scope, same limitation as round 4's
smoke fix). Do not merge this PR's code before that commit is on `main`.

## Screening

Rounds 1–6 touched core trust/strategy, MCP gate, studio chat, CLI
backend/chat token, REST connector, marketplace. Round 7 touches
`apps/cli/src/agentic_odi_cli/update.py`, its call site in `cli.py`, CLI
tests, and `apps/cli/pyproject.toml` (`cryptography` direct dependency) —
disjoint from all prior rounds.

## The flaw (intended vs implemented)

Intent, `docs/installation.md` + `docs/architecture/trust-boundaries.md:65-67`:
installers "verify the download against `checksums.txt`", and the desktop
updater verifies artifact signatures against a pinned key
(`tauri.conf.json:51`, minisign pubkey `B8D1E7F0FCFCA64…`; secret
`TAURI_SIGNING_PRIVATE_KEY` already in repo settings).

Implemented (`update.py`):

- `download()` (`:209-240`) fetches `checksums.txt` and the archive from
  the same release origin and checks the archive against that unsigned,
  same-origin manifest. Anyone who can replace release assets consistently
  (maintainer token theft, compromised release workflow) replaces both.
- Worse, `perform_update`'s own checksum check is **tautological**: both
  call sites — `maybe_auto_update` (`:269-270`) and the `odi update`
  command (`cli.py:768-770`) — compute the expected digest *from the
  downloaded archive itself*
  (`hashlib.sha256(archive.read_bytes()).hexdigest()`) and pass it in, so
  `verify_checksum` (`:66-72,125-126`) can never fail on those paths.
- Auto-update is on by default every 24h (`:248-273`), extraction +
  `current` symlink swap makes it live next run, and failures are swallowed
  silently — fleet-wide code execution with no authenticity failure possible.

Reproduced on `origin/main`: a fake fetcher serving an attacker archive
plus its matching forged `checksums.txt` is accepted by `download()`, and
the self-digest check passes trivially. No signature is requested anywhere
in `apps/cli` (grep: no minisign/pubkey reference).

Refutation checked: "`download()` already verifies against the manifest" —
that covers transit corruption and TLS-without-valid-cert, not release
compromise; and the second (perform_update) check verifies nothing at all.

## Decision

1. **Authenticate the manifest with the existing signing key.** Reuse the
   Tauri updater keypair: pin the same minisign public key in
   `update.py` (`UPDATE_SIGNING_PUBKEY`, value copied from
   `tauri.conf.json` — public key, drift guarded by comment; rotating it is
   a deliberate two-place change). `download()` fetches
   `checksums.txt.minisig`, verifies it over the exact checksums bytes
   (minisign format: `Ed` pure or `ED` prehashed-over-BLAKE2b-512,
   key-id must match the pinned key), and **refuses** (UpdateError) when the
   signature is missing, malformed, or invalid. Verification uses
   `cryptography`'s Ed25519 (already resolved in the workspace lock as a
   transitive dep; declared directly in `apps/cli`).
2. **Kill the tautology.** `download()` returns `(archive_path, expected)`
   where `expected` is the digest from the *verified* manifest; both call
   sites pass that to `perform_update` and stop hashing the archive
   themselves. `perform_update`'s signature is unchanged.
3. **Sign at release (prepared local commit, maintainer pushes).**
   `release.yml` checksums job: install minisign, sign `checksums.txt`
   with `TAURI_SIGNING_PRIVATE_KEY`, upload `checksums.txt.minisig`
   alongside. Until that lands on `main`, do not merge the code (see
   sequencing note above). Transition is safe for existing installs:
   pre-fix clients ignore the `.minisig` asset entirely.
4. **Fail closed, loudly where the caller can hear.** `download()` raises
   `UpdateError` naming the signature problem; the manual `odi update`
   surfaces it and exits 1 (existing handling). `maybe_auto_update` keeps
   its never-raises contract (returns `None`) — an unsigned release simply
   never auto-installs.

## Reuses

```text
Reuses: Tauri updater minisign keypair and pinned pubkey value (tauri.conf.json:51, TAURI_SIGNING_PRIVATE_KEY secret), verify_checksum/perform_update extraction+activation (update.py), cryptography (already in the workspace lock transitively; declared directly in apps/cli/pyproject.toml)
Near-duplicates considered: scripts/install.sh checksum flow — left unchanged this round (bootstrap trust for a shell installer without a minisign binary is a separate design; recorded below)
New code and why: minisign verification (~40 lines) in update.py — no existing verifier in the repo (Tauri verifies in Rust); hand-verifying format parsing around cryptography's Ed25519 primitive
Provenance: n/a — nothing copied (minisign format implemented from its public specification behaviour, tested against locally generated keys)
```

## Non-goals

- `scripts/install.sh` signature verification (separate round candidate;
  the installer is fetched over TLS and its trust story differs).
- Key rotation machinery, multiple trusted keys, or revocation.
- Changing release cadence, `latest_release` API parsing, or extraction.
- Pushing the workflow commit from this session (credential lacks
  `workflow` scope — maintainer pushes local commit `ci(release): …`
  prepared on this branch, exactly as with round 4's `8f22780`).

## Verification

Red-first tests (unsigned manifest refused; forged-key signature refused;
tampered manifest refused; valid signature returns manifest digest;
auto/manual call sites receive the manifest digest, not a self-hash),
then CLI update suites, `verify.py --changed`, and `--default` before
ready-for-review. Local smoke: boot-path simulation with a locally
generated test key (never the real secret).
