# Round 46 — bundled `odi` binary crashes on its primary entry point: PyInstaller spec excludes `openai`, which `chat` requires at import

## The flaw

The shipped binary (`packaging/pyinstaller/odi.spec`, produced by
`scripts/build_binary.sh`, distributed via `install.sh`/self-update) has
`_excludes` containing `"openai"` (line 75), justified by the comment
"Heavy optional dependencies pulled in transitively by fastmcp's optional
extras… The CLI never exercises these code paths" (lines 64–67).

That premise is false for `openai`: `apps/cli/src/agentic_odi_cli/chat.py:28`
does a **top-level** `from openai import AsyncOpenAI`, and `chat.py` is
deliberately hidden-imported by the spec (line 45) precisely because the
entry points need it. Both primary entry points import `chat` lazily at
runtime:

- bare `odi` on a TTY (no subcommand) → `agentic_odi_cli.chat`
  (`cli.py:179-185`) — the first-run experience;
- explicit `odi chat` → same import (`cli.py:218`).

PyInstaller `excludes` means the module is not bundled even though
Analysis follows the import. Verified first-hand without PyInstaller by
blocking `openai` imports (exactly the bundle's condition):
`import agentic_odi_cli.chat` raises `ModuleNotFoundError: No module
named 'openai'`. Lazy import in `cli.py` means `--help`/`--version` still
work, which is how this escapes any smoke check that doesn't invoke chat;
`scripts/build_binary.sh` has no chat smoke test either. Dev/`uv run`
installs work fine — only the primary distribution channel (the bundled
binary) is broken, on its headline command.

Screened (first-hand AST/grep sweep): `openai` is the *only* excluded
module top-level-imported by bundled CLI/core/connectors sources — the
other excludes (pandas, numpy, streamlit, …) are genuinely unexercised.

## Root cause

The exclude list was written from the fastmcp-optional-extras viewpoint
("what can we drop from the bundle?") without checking the direction
that matters: *what do our own hidden-imported modules import at module
load?* Excluding a dependency of a hidden-imported module doesn't just
omit a feature — it makes that module unimportable, and because `cli.py`
defers the chat import to the two entry points that need it, the failure
hides behind a working `--help`. No test cross-checked `_excludes`
against the bundled modules' top-level imports, so the contradiction
between line 45 (hidden-import chat) and line 75 (exclude its import)
survived every release.

## Why it matters

Every install from the primary channel (bundled binary via installer /
self-updater) hits a crash on the first thing a new user tries: running
`odi` interactively or `odi chat`. Support cost lands on the exact
moment of first impression, and the fix requires a binary release
because the broken artifact is already shipped. The same latent shape —
an exclude silently amputating a hidden-imported module's dependency —
will recur for any future excluded name that a bundled module imports
top-level, unless the invariant is pinned by test.

## Decision

1. **Remove `"openai"` from `_excludes`** in `odi.spec`, with the comment
   corrected to record why it must stay: `agentic_odi_cli.chat`
   top-level-imports it, so PyInstaller must bundle it (Analysis follows
   the hidden import automatically). All other excludes stay.
2. **Pin the invariant with a regression test**
   (`tests/scripts/test_packaging_spec.py`): parse the spec's `_excludes`
   list via AST, collect top-level (module-scope) imports across the
   bundled source trees (`apps/cli/src`, `packages/core/src`,
   `packages/connectors/src` — the hidden-import roots), and assert the
   sets are disjoint. A future exclude that a bundled module imports
   top-level fails CI by name instead of shipping a broken binary.
   Function-local/lazy imports are deliberately not scanned: optional
   dependencies imported lazily behind guards remain excludable by
   design.

## Non-goals

- No change to other excludes, hiddenimports, collect_all packages, or
  the build script (a chat smoke test in `build_binary.sh` would be
  welcome follow-up, but the AST invariant pins the root cause in CI
  without needing a full PyInstaller build per PR).
- No lazy-import refactor of `chat.py` (deferring `AsyncOpenAI` import
  into functions would also fix the crash but hides a real dependency
  from Analysis and contradicts the hidden-import design; bundling the
  small `openai` client is the straightforward correct fix).
- No bundle-size work beyond un-excluding `openai` (its closure is
  httpx-scale, already mostly present via fastmcp collect_all).

## Reuse

- PyInstaller's own import following from the existing `chat` hidden
  import — removing the exclude is sufficient; no hiddenimport additions
  needed for `openai` itself.
- AST-based source scanning already used by sibling script tests
  (`test_verify_ci_parity.py`, `test_blind_excepts.py` style invariants
  over this repo's own sources).
- No new dependency; provenance n/a.
