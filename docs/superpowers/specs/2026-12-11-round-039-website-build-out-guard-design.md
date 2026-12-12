# Round 39 — website build destructively deletes an arbitrary `--out` directory

## The flaw

`website/tools/build_site.py` `build()` (lines 808–813 on main) does:

```python
if out_dir.exists():
    shutil.rmtree(out_dir)
```

with `out_dir` an unrestricted `Path` from `--out` (default
`website/dist`). There is no guard of any kind: point `--out` at the wrong
directory and the builder recursively deletes it — contents first, history
never — before writing today's output. Verified first-hand on
`origin/main` (40aa5cdd9): a sentinel file in a scratch output directory
was gone after one build ("Built 69 files", no warning). The realistic
accident is an operator typo or over-broad variable: `--out website`
(source tree), `--out .` (repo root), `--out $HOME/site` (a real folder
with real files). CI always passes `--out _site` on a fresh checkout, so
the destructive path never fires there — it only fires on a human's
machine, where the loss is theirs.

Screened: no round 1–38 branch touched `website/tools/build_site.py`
(rounds *ran* the website build via `verify.py`, never modified it).

## Root cause

Clean-slate output semantics ("delete, then write") were implemented
without the safety predicate that makes deletion legitimate: *this
directory is disposable build output*. The builder never records that it
owns the directory, and never checks the target against the locations it
must never delete (repo root, website source, cwd, home, ancestors). The
`--check` path is read-only and safe; only the writing path conflates
"exists" with "safe to erase".

## Why it matters

Recursive deletion of an arbitrary operator-chosen path is the single most
destructive footgun a build tool can carry. Sources, uncommitted work, or a
home subdirectory can be destroyed by one typo, after the build has
already rendered (so even the "fail before deleting" ordering doesn't
save you — rendering succeeds, *then* `rmtree` runs).

## Decision

Guard the deletion in the non-check build path, in `build_site.py` only:

1. **Protected-path refusal.** Resolve `out_dir`; refuse (ValueError,
   nothing deleted) when it is the repo root or any ancestor of it, the
   `website/` source tree or any path inside it other than the designated
   output `website/dist`, the current working directory, or the user's
   home. Symlinks resolve before comparison (`Path.resolve()`), so a
   symlink into a protected tree is caught too.
2. **Ownership marker for non-empty dirs.** A non-empty existing output
   directory is only cleaned when it carries the build's marker file
   (`.agentic-odi-build`, written by every successful build). An unmarked
   non-empty directory is refused with a message naming it — the operator
   can empty/remove it manually or pick a fresh path. Empty or
   not-yet-existing directories are accepted as today (fresh `tmp_path`
   in tests, CI's `_site`).
3. **Marker excluded from comparisons.** `_tree()` ignores the root marker
   file, so `--check` against a previously built directory compares site
   files only, exactly as today. The marker is written after the file
   writes, as the last step of a successful build.

Consequence: a pre-existing `website/dist` or `_site` produced by the
pre-fix builder (no marker) is refused once with instructions; deleting
it manually and rebuilding restores normal flow. CI (fresh `_site`) and
all existing tests (empty/fresh dirs, rebuild-after-build with marker)
are unaffected.

## Non-goals

- No change to `--check`/`check_committed` behavior or messages.
- No change to render pipeline, reference checking, or output file set
  (the marker is the only added file, excluded from tree comparisons).
- No prompting/interactive confirmation — a hard refusal with a remedy
  message is the correct non-interactive behavior for CI/agent contexts.

## Reuse

- `ROOT`/`SITE`/`OUT_DIR` path constants already defined in the module —
  the protected set is derived from them, not re-hardcoded.
- `_tree()` as the existing directory-inventory helper (extended by one
  exclusion) rather than a second walker.
- The builder's existing `SystemExit(1)`/print-to-stderr refusal style for
  stale builds,-adapted as `ValueError` from `build()` (its programmatic
  API; tests already assert `SystemExit` only for check mode).
- Existing `website/tests/test_generated.py` build/check pins as the
  regression base (determinism, check-passes-after-build).
- No new dependency; provenance n/a.
