---
title: Installation
blurb: Binaries, the installer, and updates.
nav_group: Get started
nav_order: 1
slug: installation
---

# Installation

Prebuilt binaries are available for Linux, macOS, and Windows. Install the latest
release with one command (Linux, macOS):

```bash
curl -fsSL https://github.com/alehar9320/agentic-odi/releases/latest/download/install.sh | sh
```

On Windows (PowerShell):

```powershell
iex (Invoke-WebRequest -Uri https://github.com/alehar9320/agentic-odi/releases/latest/download/install.ps1 -UseBasicParsing)
```

Both installers verify the download against `checksums.txt`. `install.sh`
also verifies `checksums.txt.minisig` against the pinned updater pubkey
(the minisign key from `tauri.conf.json`) whenever a signature is published:
a bad or malformed signature, an unreachable signature file, or a missing
`minisign` binary fails the install closed. Releases published before signing
existed (no signature file: HTTP 404/410) install with a warning, unless
`AGENTIC_ODI_REQUIRE_SIGNATURE=1` demands a signature. Set
`AGENTIC_ODI_MINISIGN` to use a `minisign` binary outside `PATH`. (`install.ps1`
does not verify signatures yet.) The installer places the binary under
`~/.local/share/agentic-odi/versions/<version>/`, creates a `current` symlink,
and symlinks `odi`, `odipm`, `odi-cli`, and `agentic-odi` into `~/.local/bin/`.

If `~/.local/bin` is not on your PATH, add it (e.g.,
`export PATH="$HOME/.local/bin:$PATH"`). On Windows, the PowerShell installer
uses `~\AppData\Local\agentic-odi\` and copies `.exe` files to
`~\AppData\Local\agentic-odi\bin\`.

## Prebuilt archives

Prefer a direct archive? Pick the build for your machine and expand it. Every
release carries each of these with a SHA-256 checksum in `checksums.txt`. Each
tarball expands into a single `odi/` directory holding the binary and its
bundled files, so extraction never litters your current directory. Archives
published before that change — and the Windows `.zip` — stay flat; `install.sh`
accepts either layout, so pinning an older version still works:

**Direct download buttons:**

[![Download Linux](https://img.shields.io/badge/Linux-odi__latest__linux__x86__64.tar.gz-blue?logo=linux&logoColor=white)](https://github.com/alehar9320/agentic-odi/releases/latest/download/odi_latest_linux_x86_64.tar.gz)
[![Download macOS Apple Silicon](https://img.shields.io/badge/macOS-Apple%20Silicon-blue?logo=apple&logoColor=white)](https://github.com/alehar9320/agentic-odi/releases/latest/download/odi_latest_macos_arm64.tar.gz)
[![Download macOS Intel](https://img.shields.io/badge/macOS-Intel-blue?logo=apple&logoColor=white)](https://github.com/alehar9320/agentic-odi/releases/latest/download/odi_latest_macos_x86_64.tar.gz)
[![Download Windows](https://img.shields.io/badge/Windows-odi__latest__windows__x86__64.zip-blue?logo=windows&logoColor=white)](https://github.com/alehar9320/agentic-odi/releases/latest/download/odi_latest_windows_x86_64.zip)

| Platform | Archive |
|---|---|
| Linux (x86_64) | [`odi_0.14.0_linux_x86_64.tar.gz`](https://github.com/alehar9320/agentic-odi/releases/latest/download/odi_0.14.0_linux_x86_64.tar.gz) |
| macOS (Apple Silicon) | [`odi_0.14.0_macos_arm64.tar.gz`](https://github.com/alehar9320/agentic-odi/releases/latest/download/odi_0.14.0_macos_arm64.tar.gz) |
| macOS (Intel) | [`odi_0.14.0_macos_x86_64.tar.gz`](https://github.com/alehar9320/agentic-odi/releases/latest/download/odi_0.14.0_macos_x86_64.tar.gz) |
| Windows (x86_64) | [`odi_0.14.0_windows_x86_64.zip`](https://github.com/alehar9320/agentic-odi/releases/latest/download/odi_0.14.0_windows_x86_64.zip) |

Or grab one directly — each link goes to `releases/latest/download/<asset>`:

[Download Linux](https://github.com/alehar9320/agentic-odi/releases/latest/download/odi_0.14.0_linux_x86_64.tar.gz)
[Download macOS Apple Silicon](https://github.com/alehar9320/agentic-odi/releases/latest/download/odi_0.14.0_macos_arm64.tar.gz)
[Download macOS Intel](https://github.com/alehar9320/agentic-odi/releases/latest/download/odi_0.14.0_macos_x86_64.tar.gz)
[Download Windows](https://github.com/alehar9320/agentic-odi/releases/latest/download/odi_0.14.0_windows_x86_64.zip)

## Living Studio desktop app

The desktop app is a separate download from the CLI archives: a Tauri bundle
attached to each [release](https://github.com/alehar9320/agentic-odi/releases/latest),
self-updating in place via the signed updater manifest.

**Desktop app downloads.** The desktop downloads the current release actually
publishes are listed in the README section
[Living Studio (Desktop App)](../README.md#living-studio-desktop-app), which is
generated from `website/content/desktop_downloads.json` — the single source of
truth for these links, kept true by `scripts/desktop_downloads.py --check`. macOS
and Windows desktop builds are not published yet (tracked in #89 and #573), so
`.dmg` and `.msi` bundles are not offered for the current release. When
`release-please` opens a release PR, `.github/workflows/release-please.yml` runs
`python3 scripts/desktop_downloads.py --prepare` to advance the snapshot to the
new version with an empty `assets` list so the release PR does not require
unpublished assets. After a release is published, copy the new release's desktop
asset filenames and version into that snapshot, run
`python3 scripts/desktop_downloads.py --write`, then run
`python3 scripts/desktop_downloads.py --check`.

On macOS, download the `.dmg` that matches your Mac (Apple Silicon or Intel)
from the latest release, open it, and drag **Living Studio** to Applications.
The app bundles its Python sidecars, so it runs standalone on your device with
no server, account, Python, or repo checkout needed (see the desktop section
of [The Living Studio](living-studio.md)).

The macOS build is **ad-hoc signed but not notarized** — this project has no
Apple Developer ID certificate, so Gatekeeper cannot verify it and a
downloaded copy cannot open on the first double-click:

1. **On macOS Sequoia (15+)**: try opening **Living Studio** once, then open
   **System Settings → Privacy & Security**, scroll to the blocked message for
   Living Studio, and choose **Open Anyway** (Finder Control-click → Open no
   longer overrides Gatekeeper for non-notarized apps on Sequoia); or
2. **On earlier macOS versions**: in Finder, **right-click** (or
   Control-click) **Living Studio** in Applications and choose **Open**, then
   confirm **Open** in the dialog; or
3. remove the quarantine flag yourself:
   `xattr -d -r com.apple.quarantine '/Applications/Living Studio.app'`

A build that fails `codesign --verify` ("damaged") is a different fault from
the not-yet-notarized prompt above — report it as a release bug rather than
working around it.

## Update

By default, `odi` auto-checks for updates once every 24 hours and applies the
update on the next run (auto-update is enabled by default). Control behavior
with:

- `odi update` — explicit check and update
- `--no-update` flag — skip auto-update for this run
- `AGENTIC_ODI_NO_UPDATE=1` — disable auto-update globally. It accepts
  `1`/`true`/`yes`/`on` and `0`/`false`/`no`/`off`, so a bare `=0` leaves
  updates on; any other value is reported once and never read as "updates off".

When running from a non-frozen source install, auto-update is suppressed
automatically.

An update is installed only when the release's `checksums.txt` carries a
valid minisign signature from the project updater key (the same key the
desktop updater trusts, pinned in `apps/studio/src-tauri/tauri.conf.json`).
The CLI verifies that signature before trusting any checksum in the
manifest, and verifies the archive against the manifest entry — never
against a hash of the archive itself. An unsigned or badly signed release
is refused by name; auto-update simply skips it.

The store records the schema version it was written with. A database newer than
the installed build is refused on open — the message names the stored version,
the version the build supports, and `odi update` as the way forward. Nothing is
downgraded and no data is rewritten while a store is refused.

## Install layout

```text
~/.local/share/agentic-odi/
  ├── versions/<version>/
  │   └── odi (and bundled files)
  └── current -> versions/<version>

~/.local/bin/
  ├── odi -> ../share/agentic-odi/current/odi
  ├── odipm
  ├── odi-cli
  └── agentic-odi

~/.config/agentic-odi/  # state/preferences
```

Environment variables: `AGENTIC_ODI_INSTALL_DIR` (override install root),
`XDG_DATA_HOME`, `XDG_BIN_HOME`. The default backend is `local`
(`--backend local`); no MCP server is required.

## Bundled desktop sidecars

The downloaded desktop bundles (`.dmg`, `.deb`, `.AppImage`, `.msi`) ship both
Python sidecars frozen with PyInstaller under
`Contents/Resources/sidecars/<target-triple>/` (or the install dir on Linux and
Windows). The shell launches them in this order:

1. the bundled `agentic-odi-studio-api` and `agentic-odi-mcp-server` executables;
2. otherwise `AGENTIC_ODI_REPO_ROOT`, run with `uv`;
3. otherwise a repository checkout found by walking up from the cwd;
4. otherwise standalone (browser-first) mode, with the missing sidecar logged.

Bundled mode sets `AGENTIC_ODI_DB` and `AGENTIC_ODI_STUDIO_DB` to the OS
app-data directory, so an installed app never writes a cwd-relative store. If
only one bundled binary is present, the shell logs which one is missing and
falls back rather than running a half-set. Build them with
`TARGET=<triple> scripts/build_sidecars.sh`; the release workflow proves the
result with `scripts/verify_bundled_sidecar.sh`.

## Unsigned binaries

macOS bundles are ad-hoc signed (`codesign -s -`) at build time, because Apple
Silicon refuses to start an unsigned Mach-O binary. `install.sh` also clears the
Gatekeeper quarantine flag on the installed bundle. If you extracted a tarball
by hand instead, run
`xattr -dr com.apple.quarantine odi/` (if needed). Windows SmartScreen may show a
warning for unsigned binaries; choose "More info → Run anyway" if you trust the
release.

## Release automation

Releases are cut and published by CI with no approval step:

1. Conventional commits land on `main`; `release-please` opens or updates the
   release PR.
2. The `release-please` workflow arms auto-merge on that PR. `main` requires the
   `CI green` and `PR guardrails` checks (rulesets `main-requires-ci-green` and
   `protect-main`), so the PR merges itself
   as soon as CI passes — nobody clicks merge.
3. The merge cuts tag `vX.Y.Z` and publishes the GitHub Release. The `release`
   and `Tauri Release` workflows attach the CLI archives, `checksums.txt`, the
   install scripts, the desktop bundles, and the signed `latest.json` updater
   manifest. They run on the published release, on the `release-please` run
   itself, and on a hand-cut `v*` tag; the `resolve` gate makes whichever fires
   first do the work and the rest no-ops. `scripts/release_manifest.py write`
   is what produces `latest.json`: it discovers each platform's bundle among the
   assets the build just attached, reads that bundle's `.sig` verbatim into the
   manifest's `signature`, and the job signs the manifest itself with the
   project key before attaching it and its `.sig`. The `release-instructions`
   job then sets a human-friendly release title (`vX.Y.Z — YYYY-MM-DD`, the date pulled
   from the tagged commit — the same `RELEASE_DATE_UTC` the CLI prints via
   `odi --version`) and appends an end-user "## 📦 Download & Run" section to
   the release page: numbered download / verify / install / quick-start steps,
   a per-platform SHA-256 table, and a "Living Studio (desktop)" subsection
   with install commands for each Tauri bundle (`.deb`, `.AppImage`, `.dmg`,
   `.msi`). All edits are idempotent on re-runs.
4. `e2e-install` runs after `release` succeeds and installs the published binary
   on Linux, macOS, and Windows.
5. The `Tauri Release` workflow ends in a `verify` job that fails the release
   unless `latest.json` is attached to the tag's Release, advertises exactly the
   tag's version, and names an artifact for each of `linux-x86_64`,
   `windows-x86_64`, `darwin-aarch64`, and `darwin-x86_64` that is attached to
   the Release with its `.sig` twin and downloads with HTTP 200. A release with
   a broken updater manifest goes red, not quietly wrong.

**Why assets are triggered by `workflow_run`, not the tag.** `release-please`
creates the tag with the repository `GITHUB_TOKEN`, and GitHub does not start
workflow runs for events that token produces. A `push: tags` trigger alone
therefore never fired, and releases shipped with no assets at all —
`install.sh` and `checksums.txt` under `/releases/latest/download/` returned
404. Both asset workflows now also run on
`workflow_run: {workflows: [release-please], types: [completed]}`, which fires
from the `release-please` run itself and is not subject to that block.

**The gate keeps it cheap and self-healing.** `release-please` runs on every
push to `main`, so the `resolve` job runs `scripts/release_assets.py` first: it
reports the tag to build and whether that release is actually missing assets.
A run that finds the release complete does nothing instead of rebuilding every
platform. Because the check is "what is missing", re-running also repairs a
release that lost assets — the next push to `main`, or a manual run, fills the
gap. A platform whose runner never arrives cannot take the whole manifest with
it: the `checksums` job runs whenever the build job ran, so it publishes
`checksums.txt` for the archives that did attach and records in the run
summary which archives are covered.

**Manual self-heal.** To repair a specific release:

```bash
# Fill in whatever the release is missing (no-op if it is already complete)
gh workflow run release.yml -f tag=v0.12.0
gh workflow run tauri-release.yml -f tag=v0.12.0

# Rebuild every platform even if the release looks complete
gh workflow run release.yml -f tag=v0.12.0 -f force=true
```

Omit `-f tag=` to target the latest release.

**Version sync (no manual work).** release-please is the single writer of every
version literal in the repo — the six `pyproject.toml` files, the six workspace
entries in `uv.lock`, the CLI `_build_info.py`, the Studio `package.json` /
`Cargo.toml` / `tauri.conf.json`, and `wrangler.jsonc` (`vars.RELEASE_VERSION`) —
via the `extra-files` entries in `release-please-config.json`. The
`tests/scripts/test_version_sync.py` gate asserts they all match
`.release-please-manifest.json`, so a release PR stays green and auto-merges;
there is no longer a `chore: sync the declared version` step to do by hand. The
same check is runnable directly: `uv run python scripts/check_version_parity.py`
prints the one version, or lists every drifted file and exits non-zero.

**Updater proof.** `scripts/verify-desktop-update.sh` builds signed 0.1.0 and
0.2.0 AppImages against a local `latest.json` with a throwaway key, runs the
app, and asserts it replaces its own file and then reports no update. The wait
after the second launch polls the feed's access log for up to 120 seconds and
reports the app process state, because the launch needs longer than any fixed
sleep — the updater's own 4-second startup delay plus the extraction of an 83 MB
bundle. A failure prints both logs, `ls -l run/`, and the elapsed wait.
`bash scripts/tests/desktop_update_wait_e2e.sh` exercises that wait against a
stub app and a real local feed in about 30 seconds, with no build, and the CI
`smoke` job runs it on every pull request.

The full proof runs where the release decision is made. `updater-proof` in
`.github/workflows/tauri-release.yml` runs the script against the tagged tree,
and the `build` job that attaches and publishes the desktop bundles waits for it
(#613) — three weekly runs had failed on the second-launch assertion while
nothing read the result. The Sunday `updater-e2e` job in CI stays as early
warning, outside the `CI green` gate: a schedule-only job reports `skipped` on a
pull request, and that aggregate treats `skipped` as a failure. A release may
still be shipped with `skip_updater_proof`, which records on the run summary
that the updater is unproven in it. Neither run needs a repository secret: the
script generates a throwaway minisign key per run and the committed updater
public key is untouched. It is also runnable from a workstation with
`bash scripts/verify-desktop-update.sh`. The running version is visible in the
app itself: the top bar shows it, and Settings → About lists the version, build
date, platform, and update status.

**Optional one-time setup (GitHub App).** A release-only GitHub App is no longer
required for assets to be attached, but it still makes the release PR merge
without a maintainer approval. GitHub holds workflow runs that start from
`GITHUB_TOKEN`-authored pull requests ("This workflow requires approval from a
maintainer"):

1. Settings → Developer settings → GitHub Apps → New GitHub App, with
   repository permissions: Metadata `Read-only`, Contents `Read and write`,
   Issues `Read and write`, Pull requests `Read and write` (no webhook).
2. Install the App on this repository.
3. Add repository secrets `RELEASE_PLEASE_APP_CLIENT_ID` (the App's client ID)
   and `RELEASE_PLEASE_APP_PRIVATE_KEY` (a generated private key).
4. Turn on automatic branch cleanup so merged release PRs delete their branch:
   `gh repo edit alehar9320/agentic-odi --delete-branch-on-merge` (this is a
   repository setting, not a `release-please-config.json` key). Existing stale
   branches from before that setting need a one-time sweep — delete only
   branches whose pull requests are closed, never ones still open.

If those secrets are missing — or if the App is not installed on the
repository (which causes `actions/create-github-app-token` to fail with HTTP
`404 Not Found`) — the `release-please` workflow logs a warning and falls back
to `GITHUB_TOKEN` instead of aborting: releases still happen and assets are
still attached (the `workflow_run` trigger does not depend on the App), but the
release PR needs a maintainer approval. After adding the secrets and installing
the App on this repository, re-run the workflow (`gh workflow run
release-please.yml`, which triggers `workflow_dispatch`) or push to `main` so
the open release PR is re-driven by the App.

To check the installer without cutting a release, run
`bash scripts/tests/install_e2e.sh` — it serves a simulated release over HTTP and
exercises `scripts/install.sh` end to end (CI runs it too).
