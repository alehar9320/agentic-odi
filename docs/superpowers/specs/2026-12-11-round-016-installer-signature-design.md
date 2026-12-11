# Round 16 design: install.sh must verify the signed manifest when one is published

**Status:** approved by the round directive (install.sh signature
verification shaped to fail closed without breaking unsigned releases
until signing lands). Fresh branch from `origin/main`; PRs #1448–#1467
screened. No prior round touched `scripts/install.sh`/`.ps1` (round 7
touched the CLI updater and its docs paragraph only).

## Screening

Rounds 1–15: core trust/strategy, MCP gate, studio chat, CLI token/
updater, REST origin/async, marketplace identity/fetcher/async, key
fill/echo, token unification/convergence, preset badge. The installer
scripts are untouched territory.

## The flaw

`scripts/install.sh` downloads the archive and `checksums.txt` from the
same release URL and verifies the archive against that unsigned,
same-origin manifest (`sha256_verify`, `:53-77`) — the identical
self-consistency flaw round 7 fixed for the CLI updater, present in the
bootstrap path itself: anyone who can replace release assets consistently
ships arbitrary code to everyone running
`curl … install.sh | sh`. Reproduced on `origin/main` against a loopback
release server: a forged archive plus its matching forged
`checksums.txt` installs cleanly and the forged binary runs.

Round 7 (PR #1458, unmerged) fixed the *updater* side: `checksums.txt` will
carry a minisign signature from the existing Tauri updater key once its
prepared workflow commit (`d9be19bfd`, maintainer-push pending) lands.
The installer is the bootstrap for that same key's trust and must verify
the same signature — with transitional semantics that do not break
installs from the unsigned releases published until signing lands:

- signature **present**: verification is mandatory — minisign missing →
  fail closed; bad signature → fail closed. Never proceed unverified
  when the publisher *did* sign.
- signature **absent**: loud warning, checksum-only verification, install
  proceeds — but only until signing lands, after which a follow-up round
  flips absence to failure (expiry condition recorded in code + docs).
  `AGENTIC_ODI_REQUIRE_SIGNATURE=1` opts into strict mode today.
- The pubkey is pinned in the installer (`UPDATE_PUBKEY`, the minisign
  base64 line from the same blob as `tauri.conf.json`/`update.py`) —
  drift between the three pins is guarded by the e2e harness asserting
  the installer's pin matches `tauri.conf.json`'s pubkey line.

`install.ps1` has the identical flaw; it is explicitly out of scope here
(no PowerShell runtime exists in this sandbox to test it, and the
directive names install.sh) — recorded as the immediate follow-up
candidate with the same semantics.

Refutation checked: "TLS to GitHub is the root" — the threat is release
asset replacement (the round‑7 threat model), against which same-origin
checksums and TLS both fail; only the signature distinguishes publisher
from asset store. And "opportunistic verification is a downgrade hole" —
true in steady state (strip-the-sig), which is exactly why the
absent-sig path carries an expiry: it exists only until the first signed
release, and `AGENTIC_ODI_REQUIRE_SIGNATURE=1` closes it today for anyone
with a signed release.

## Decision

As above: `_verify_checksums_signature()` in `install.sh`, run after
downloads and before `sha256_verify`/extraction:

1. Try to download `checksums.txt.minisig` (curl failure = absent).
2. Absent → warn (or fail if `AGENTIC_ODI_REQUIRE_SIGNATURE=1`).
3. Present → resolve minisign (`AGENTIC_ODI_MINISIGN` override, else
   `minisign` on PATH); missing binary → fail closed with instructions.
4. `minisign -V -P "$UPDATE_PUBKEY" -m checksums.txt -x checksums.txt.minisig`;
   non-zero → fail closed ("Signature verification failed").

Test harness (`scripts/tests/install_e2e.sh`, today 3 checks) gains:
signed happy path (stub minisign verifying), tampered-manifest refusal
(stub rejects; binary not installed), sig-present-but-minisign-missing
refusal, strict-mode absent-sig refusal, absent-sig warning path
(existing case 1 + warning assertion), and pin-consistency vs
`tauri.conf.json`. The harness also gains a `TARGET` override (default
unchanged `linux_x86_64`) so it can run on this arm64 sandbox.

## Reuses

```text
Reuses: the pinned Tauri updater pubkey (tauri.conf.json) already reused by cli update.py in round 7, sha256_verify flow and e2e loopback harness in scripts/tests/install_e2e.sh, minisign verification model from round 7 (Python side)
Near-duplicates considered: none new — installer shell has no shared library with update.py; the pubkey literal is a third pin guarded by an equality assertion in the e2e harness
New code and why: _verify_checksums_signature + UPDATE_PUBKEY pin in install.sh (shell has no other home for it)
Provenance: n/a — nothing copied (minisign CLI invocation is the tool's public interface)
```

## Non-goals

- `install.ps1` parity (follow-up round; untestable here — no pwsh).
- Flipping absent-signature to failure (needs the first signed release
  published by round 7's workflow commit; recorded expiry).
- Downloading/bootstrapping a minisign binary inside the installer
  (supply-chain bootstrap problem of its own; the env override covers
  non-PATH locations).

## Verification

E2E harness cases above (loopback server + stub minisign), existing
installer checks 1–3 still green, CLI update suites untouched/green,
`verify.py --changed`/`--default` with honest reporting (local Studio
typecheck remains environmentally blocked; this diff touches no TS).
