# Round 50 — version-parity check hardcodes its pyproject list; new workspace members silently escape it

## The flaw

`scripts/check_version_parity.py` is the release-drift net: every declared
version in the workspace must equal `.release-please-manifest.json`'s
released version, or the `lint` job fails. Its pyproject coverage is the
module-level constant `PYPROJECTS` (root + five member paths), enumerated
by hand. The root `pyproject.toml` already declares the authoritative
member list (`[tool.uv.workspace] members = [...]`), but the parity script
never reads it.

Consequence: adding a workspace member (a new `packages/<x>` or
`apps/<y>`) without remembering to extend this second, duplicate list
makes the new member's version **invisible** to parity: it can drift from
the released version forever while `check_parity(ROOT) == []` and the
script prints the released version as if everything agreed. The test
suite's own `PYPROJECTS` tuple in `test_version_sync.py` duplicates the
same hardcode, so the two lists can drift *together* (both untouched when
a member is added) with every test still green — the same silent-pass
shape as rounds 29 (schema registry) and 35 (verify selection).

Verified by construction on `origin/main` (40aa5cdd9): a synthetic
workspace (the test suite's `_clean_workspace` fixture) extended with a
new member `packages/newpkg` whose pyproject declares a drifted version
reports no drift, because neither the script nor the fixture's member
set includes it. The reproduction is pinned as the RED test in this
round's plan (temp-dir only).

Screened: no round 1–49 branch touched `check_version_parity.py`.

## Root cause

Two hand-kept enumerations of the same fact (workspace members) — the
root pyproject's `[tool.uv.workspace]` declaration (consumed by uv) and
the parity script's `PYPROJECTS` tuple (consumed by the drift net) —
with no derivation or equality pin between them. The script was written
when the member set was fixed; membership is exactly the kind of fact
that changes by adding a directory, at which point every consumer that
re-enumerates it by hand becomes a silent omission.

## Why it matters

Version parity is a release-integrity gate: the bug it exists to catch
(a shipped artifact reporting the wrong version) becomes undetectable
for the newest package — precisely the one most likely to be misconfigured
in `release-please-config.json` extra-files and `uv.lock` on first
release. A gate that silently narrows as the workspace grows fails in
the direction of false confidence at release time.

## Decision

Derive the checked pyprojects from the workspace declaration itself:

1. **`declared_versions` derives members from the root pyproject.**
   Parse `[tool.uv.workspace] members` by hand (the module already
   hand-parses TOML for the 3.10 floor — no `tomllib`), supporting
   single-line and multi-line arrays of double- or single-quoted
   strings. Checked set = root `pyproject.toml` plus
   `{member}/pyproject.toml` for each declared member, in declaration
   order.
2. **Missing section or members fails loud** (`AssertionError` naming
   the file, same style as the existing `_declared_version` refusal) —
   never a silent fallback to a hardcoded subset, per round 35's
   fail-loud selection principle.
3. The hardcoded `PYPROJECTS` constant is removed; the test suite's own
   list remains as the independent expected-set pin (it asserts the
   real tree's versions by name, so a member missing from *both* the
   workspace declaration and release config still surfaces elsewhere —
   `uv.lock` workspace-package test).

Synthetic-workspace fixtures in `test_version_sync.py` gain the
`[tool.uv.workspace]` section in their root pyproject text so the
derived set matches the files they write.

## Non-goals

- No change to the other declared surfaces (build-info, studio
  package.json, Tauri conf/Cargo, wrangler) — those are fixed singular
  paths, not an enumerable set.
- No `tomllib` adoption (3.10 floor, per module docstring) and no new
  dependency.
- No change to release-please config itself (extra-files remain the
  release bumper's own list, separately pinned by existing tests).

## Reuse

- The module's existing hand-parse idiom (`_declared_version`,
  `_toml_value`: section tracking line-by-line with anchored regexes) —
  the members parser follows the same shape.
- Root `pyproject.toml` `[tool.uv.workspace] members` as the single
  source of truth uv itself consumes.
- `_clean_workspace` synthetic fixture in `test_version_sync.py` as the
  RED/GREEN harness (extended with the workspace section).
- No new dependency; provenance n/a.
