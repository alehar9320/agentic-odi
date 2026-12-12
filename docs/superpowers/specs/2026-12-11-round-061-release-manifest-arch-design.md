# Round 61 — release manifest hands the wrong-arch bundle to a macOS platform (and can reuse one bundle for both)

## The flaw

`scripts/release_manifest.py` builds the Tauri updater manifest
(`latest.json`) the shipped app trusts to select what to install.
`select_artifact` (lines 110–136) contradicts the module's own invariant
(lines 98–103, 118–120): "an Intel Mac must never be offered the Apple
Silicon bundle, and vice versa… Returning `None` rather than a guess is
the point."

```python
if arch_tokens:
    arch_hits = [name for name in hits if any(token in name for token in arch_tokens)]
    chosen = arch_hits[0] if arch_hits else hits[0]   # <-- the guess
```

When a macOS key's arch tokens are defined but **no candidate carries
one**, it falls back to `hits[0]` — the first suffix-matched bundle,
whatever arch it actually is. Verified first-hand on `origin/main`
(40aa5cdd9):

- `select_artifact("darwin-x86_64", ["s_aarch64.app.tar.gz"], …)` →
  `"s_aarch64.app.tar.gz"` (Apple-Silicon bundle for Intel key)
- `select_artifact("darwin-aarch64", ["s_x86_64.app.tar.gz"], …)` →
  `"s_x86_64.app.tar.gz"` (vice versa)

Compounding it, `_entries_from_discovery` (lines 223–251) selects per
platform key independently from the same `names` list with **no
exclusion of already-chosen bundles**: one archless `Studio.app.tar.gz`
plus linux/windows bundles yields *both* `darwin-aarch64` and
`darwin-x86_64` pointing at the same file (verified). `verify` still
passes for the wrong-arch entries (URL resolves, signature non-empty —
it never checks the signature belongs to that arch), so the release
ships a signature-valid `latest.json` whose Intel (or ARM) updaters
install a bundle that cannot launch. The documented abort — "a platform
with no artifact must fail the release" — never fires.

Screened: no round 1–60 branch touched `release_manifest.py` (round 7's
release-signing work touched the workflow/updater, not discovery).

## Root cause

The fallback was left over from the legacy first-suffix-match behavior
the arch-token machinery was added to replace: when token filtering
produces nothing, the code prefers *some* bundle over none, silently
reclassifying "wrong arch" as "close enough". Absence of a per-key
exclusion in discovery is the same shape one layer up — each key
selects independently, so shared-suffix platforms can double-claim one
artifact. The module's invariant prose correctly states the required
behavior; the code paths simply never implemented the refusal half.

## Why it matters

Release integrity: a missing/misnamed mac build currently ships a
signed manifest systematically handing one macOS arch the other's
bundle — Tauri installs it (signature valid for that bundle) and the
app fails to launch for every updater on that platform, discovered by
users post-release. Failing the release build instead is the designed
behavior the invariant already promises.

## Decision

Make arch selection strict and discovery exclusive:

1. **`select_artifact` never guesses across arch.** When a key defines
   arch tokens, a suffix's hits are filtered to arch-token matches; if
   none match for that suffix, move to the next suffix; if no suffix
   yields an arch match, return `None` (the documented fail-release
   outcome for discovery; command-line `--asset` maps are unaffected —
   they name artifacts explicitly). Keys without arch tokens keep
   legacy first-suffix-match behavior exactly.
2. **`_entries_from_discovery` consumes its candidate pool**: each
   chosen bundle name is removed from the names available to later
   platform keys, so one artifact can never back two manifest entries.
   With strict arch selection, an archless mac bundle now yields a
   clean "no installer found for darwin-aarch64" abort instead of
   double-assignment.

Existing tests whose fixtures name darwin bundles without any arch
token are updated to arch-accurate names (the behavior they encoded is
the bug); linux/windows selection is unchanged.

## Non-goals

- No change to suffix preference order, `.sig` skipping, signature
  reading, `build_manifest` validation, or explicit `--asset` selection.
- No new arch tokens or platform keys (token lists already cover
  aarch64/arm64 and x86_64/x64/amd64 spellings Tauri emits).
- No verification of signature-to-bundle binding beyond non-empty
  (separate release concern; wrong-arch is now impossible to select,
  so the signature necessarily belongs to the selected bundle's twin).

## Reuse

- `PLATFORM_ARCH_TOKENS`/`PLATFORM_SUFFIXES` tables already in the
  module — the fix is enforcing the invariant they were introduced for.
- `select_artifact`'s existing suffix-loop structure (strictness adds a
  `continue`, not a restructure) and `_entries_from_discovery`'s
  existing per-key loop (pool removal is one list operation).
- Existing release-manifest test fixtures as regression base (names
  updated where they encoded the fallback).
- No new dependency; provenance n/a.
