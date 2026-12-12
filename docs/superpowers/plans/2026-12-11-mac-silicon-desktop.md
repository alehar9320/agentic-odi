# Apple Silicon desktop readiness — plan

**Date:** 2026-12-11
**Status:** in execution (inline; the human partner directed "start now, do not stop
to ask what to do next", which waives the brainstorming question round)
**Branch:** `opencode/1279-mac-silicon-desktop` → claims issue #1279 (stale claim
2026-11-24, PR #1339 closed unmerged; re-claimed 2026-12-11)
**Goal:** a person with an Apple Silicon Mac can download the Living Studio
desktop bundle from a GitHub release, install it, launch it, and use it —
without a repo checkout, `uv`, or Python.

## Evidence gathered as a user (2026-12-11, arm64, macOS 27.2)

1. Downloaded `Agentic.ODI.Living.Studio_0.14.0_aarch64.dmg` from v0.14.0.
   The `.app` is a thin arm64 binary, adhoc **linker-signed only**:
   `codesign --verify` fails ("code has no resources but signature indicates
   they must be present"), `spctl` fails, sealed resources = none. That is the
   "damaged and can't be opened" Gatekeeper failure for downloaded apps.
2. Launched v0.14.0 app: UI renders, local setup flow works (browser BFF),
   but a persistent critical strip claimed "The studio sidecar isn't running…
   assistant is paused", and its **Start the sidecar** button only opened the
   setup conversation — it starts nothing. No sidecar process, nothing on
   :8100. Root cause: `apps/studio/src-tauri/src/lib.rs:13` spawns
   `uv run python -m …` only when a repo root is found by walking the cwd;
   an installed app's cwd is `/`, so installed apps never get a sidecar.
3. `origin/main` (569 commits past local) no longer raises that strip on first
   paint (pinned by `App.test.tsx`), and is local-primary by design (#1284).
   The v0.14 flaws below, however, reproduce from current `main`:
4. **Current main does not build on macOS at all.** `npm run build` fails with
   TS1261/TS2305: `components/studies/StudyComparison.tsx` and
   `studyComparison.ts` differ only by case in their stem; TypeScript refuses
   the program on case-insensitive APFS. Linux CI (case-sensitive) cannot see
   it; macOS release runners (case-insensitive) hit it in `beforeBuildCommand`.
5. Locally built `main` app shows, on first paint, "This hosted page can only
   call approved model providers. http://localhost:8001 isn't one of them."
   Root cause: the Tauri CSP `connect-src` allows only ports 5173/8100 on
   loopback; the default configured endpoint is `http://localhost:8001/v1`,
   and any local model a desktop user configures (Ollama :11434, LM Studio
   :1234) is likewise refused — then mislabelled as a *hosted* page.
6. v0.14.0 ships **no `darwin-x86_64` bundle and no `checksums.txt`**; the
   x86_64 macOS leg of the Dec 4 release run was cancelled mid-build, `verify`
   was skipped, and later runs still report the release "complete" because
   `scripts/release_assets.py` gates the studio stream on *any* `*.dmg`
   being present. `scripts/release_manifest.py:select_artifact` additionally
   falls back to *any* bundle when no architecture token matches, so a
   manifest can hand the arm bundle to Intel (or vice versa) and `verify`
   still passes.
7. No `APPLE_*` secrets exist in this repo (`gh secret list`): macOS builds
   are unsigned by the workflow's own design (`tauri-release.yml` "building
   unsigned macOS bundle"). Tauri signing key secrets do exist.
8. Out of scope here, already claimed by open PRs #1353/#1365 (#1278):
   `release.yml`'s `macos-15-intel` runner, CLI PyInstaller ad-hoc signing,
   archive layout, `install.sh` quarantine handling. This plan does not touch
   those files.

## Decision record

- **Standalone is the shipped desktop experience.** Current main is
  local-primary (IndexedDB BFF, deterministic assistant, WebLLM); the sidecar
  is an optional live-data add-on started from a repo checkout
  (`AGENTIC_ODI_REPO_ROOT`). Bundling frozen Python sidecars into the `.app`
  (new PyInstaller specs, nested-binary signing, spawn/DB-path wiring) is a
  separate project; file it as a follow-up issue instead of half-doing it here.
  The installed app must therefore never *claim* a sidecar is required.
- **Ad-hoc signing now, Developer ID later.** `"signingIdentity": "-"` in
  `tauri.conf.json` seals the bundle (no more "damaged"); the
  `APPLE_SIGNING_IDENTITY` env var overwrites the config value in Tauri, so a
  future Developer ID secret switches CI to real signing with no config edit.
  Ad-hoc is **not** notarization: docs must say first launch needs
  Privacy & Security → "Open Anyway" (or the documented `xattr` command).
- **One universal macOS build** (`universal-apple-darwin`) replaces the two
  per-arch legs: one `.dmg` for Apple Silicon and Intel, no second leg to be
  cancelled, and both updater platform keys (`darwin-aarch64`,
  `darwin-x86_64`) name the same universal artifact.

## Reuses ladder

- **Reuse what exists:** `scripts/release_manifest.py` discovery + `verify`
  (extended, not replaced); `scripts/release_assets.py` gate (one more
  required name); `tests/scripts/test_release_workflow.py` /
  `test_release_manifest.py` / `test_release_assets.py` patterns (extended);
  the Tauri env-override signing mechanism (no new signing code);
  `release_instructions.py` quarantine note (corrected, not duplicated).
- **Use what is declared:** Tauri 2 `bundle.macOS.signingIdentity`, already a
  declared config surface; `universal-apple-darwin` Rust target via the
  existing `dtolnay/rust-toolchain` setup step.
- **Copy with ledger:** nothing copied.
- **Write new:** the case-collision rename (`studyComparison.ts` →
  `waveComparison.ts`, content describes waves) and one guard test. No new
  dependency, no new source file in `apps/` (the rename is a move).

## Tasks

### Task 1 — Unbreak the macOS build (case-colliding module stems)

- Rename `apps/studio/src/components/studies/studyComparison.ts` →
  `waveComparison.ts`; update the two imports (`StudyComparison.tsx`,
  `StudyComparison.test.tsx`).
- Add a guard test (repo-wide, filesystem-based so it runs on Linux CI too):
  no two files in the same directory may have stems differing only by case.
- Verify: `npm run build` passes on this case-insensitive APFS volume;
  `StudyComparison` tests pass.

### Task 2 — Seal the macOS bundle (ad-hoc signingIdentity)

- `apps/studio/src-tauri/tauri.conf.json`: add `bundle.macOS.signingIdentity: "-"`.
- Test: config carries the ad-hoc identity **and** the workflow still exports
  `APPLE_SIGNING_IDENTITY` when `APPLE_CERTIFICATE` is present (env override
  path unchanged).
- Verify: rebuild aarch64; `codesign --verify --deep --strict` passes;
  `codesign -dvv` shows Sealed Resources and adhoc,runtime flags.

### Task 3 — Desktop CSP must allow the user's own loopback models

- `tauri.conf.json` CSP `connect-src`: add `http://localhost:*` and
  `http://127.0.0.1:*` (any port on the user's own machine; the hosted
  browser build's CSP is served by its host, not by this file).
- Test: CSP allows an arbitrary loopback origin (reuse the wildcard-port
  semantics already implemented in `src/lib/cspViolation.ts:originAllowed` —
  assert the source list form, not a reimplementation).
- Verify in the rebuilt app: no "hosted page" warning on first paint with
  default settings.

### Task 4 — Honest blocked-reason wording outside the hosted page

- `hostPolicyBlockedReason` must not say "hosted page" when the shell is the
  desktop app. Make the sentence shell-neutral ("This page's security policy
  can only call approved model providers…") or shell-aware via the existing
  runtime facts; update the pinned tests in `BlockedReasonNote.test.tsx`,
  `ChatStage.test.tsx`, `cspViolation.test.ts` accordingly.

### Task 5 — One universal macOS build; manifest can never cross architectures

- `tauri-release.yml`: replace the two macOS matrix legs with one
  `universal-apple-darwin` leg; Rust setup installs both arch targets plus
  universal.
- `scripts/release_manifest.py`: architecture tokens gate strictly — a
  `darwin-*` key matches only a bundle naming its architecture **or**
  `universal`; otherwise return `None` (fail loudly) instead of falling back
  to any bundle. Tests: arm-only assets → `darwin-x86_64` discovery fails;
  universal assets → both darwin keys resolve to the universal bundle.
- `scripts/release_assets.py`: the studio gate also requires `latest.json`
  (a release with bundles but no manifest is not complete and must rebuild).
- Soften `preflight` per #1279: missing `TAURI_SIGNING_PRIVATE_KEY` warns and
  sets `signed_updater=false` instead of failing; `manifest`/`verify` gate on
  it; the build step drops `createUpdaterArtifacts` via `TAURI_CONFIG` when
  the key is absent so unsigned bundles still build.
- Tests in `test_release_workflow.py` / `test_release_assets.py` /
  `test_release_manifest.py` for each behaviour.

### Task 6 — Docs that match the artifact a Mac user downloads

- `docs/installation.md`: desktop section — universal `.dmg`, ad-hoc signed
  and **not notarized** (no Developer ID secret configured), exact first-launch
  steps (open → Privacy & Security → Open Anyway, or the `xattr -d -r`
  command), and that the app runs standalone with live sidecar data optional
  via a repo checkout.
- `docs/living-studio.md` desktop signing table: `signingIdentity: "-"` is
  the config default; `APPLE_SIGNING_IDENTITY` env overrides it in CI.
- `scripts/release_instructions.py`: same first-launch honesty in the release
  page's desktop section (it already names the quarantine command; add
  Open Anyway + universal naming) with its tests updated.
- README via its generator if the desktop download becomes a documented
  capability (check `scripts/docs_index.py` ownership first; never hand-edit
  a generated block).

### Task 7 — Verify like a user on Apple Silicon, then ship the PR

- `uv sync --all-packages`, then the repository's default test tier
  (`.agents/workflows/test.md`) plus the studio tests touching changed files.
- Rebuild `universal-apple-darwin` locally (throwaway updater key env), mount
  the `.dmg`, copy the `.app` out, `codesign --verify`, launch from Finder
  semantics (`open`), walk first paint + one composer turn via the GUI,
  screenshot as evidence.
- File the bundled-sidecar follow-up issue (honest gap, not a silent one).
- Push `opencode/1279-mac-silicon-desktop`, open the PR with the template +
  `AGENT_METADATA` + a truthful `Reuses:` block, run `pr_guards.py body-truth`
  and `diff-summary` for the body numbers.

## Review focus (inputs most likely to bite a person)

- A quarantined download on a stock Mac: sealed-but-adhoc bundle must show
  "unknown developer" (recoverable), never "damaged" (unrecoverable without
  terminal commands) — Task 2 + docs.
- An Intel Mac updater offered the arm artifact (or the reverse) — Task 5.
- A desktop user pointing the model at Ollama/LM Studio on an arbitrary
  loopback port — Task 3.
- A fresh clone on a case-insensitive filesystem (every Mac) — Task 1.
- A release whose macOS leg was cancelled: the next run must rebuild, not
  pronounce the release complete — Task 5 gate.
