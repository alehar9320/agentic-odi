# Round 119 — `odi update` version parsing crashes on prerelease tags and silently truncates 4-part versions

## The flaw

`parse_version`/`is_newer` (`apps/cli/src/agentic_odi_cli/update.py:38-50`)
assume exactly ≤3 dot-separated unsigned integers, and `latest_release`
calls `is_newer` **outside** its fail-soft `try` (`update.py:189-197`).
Verified first-hand on `origin/main`:

```
parse_version('v1.2.3-rc1')  -> ValueError: invalid literal for int(): '3-rc1'
parse_version('1.2.3+build.5') -> ValueError: invalid literal for int(): '3+build'
parse_version('1.2.3.4')     -> (1, 2, 3)            # 4th component silently dropped
parse_version('1.-2.3')      -> (1, -2, 3)           # negative accepted
parse_version('1_0.2.3')     -> (10, 2, 3)           # underscore literal accepted
parse_version('')            -> ValueError: invalid literal for int(): ''
is_newer('1.2.3.4', '1.2.3') -> False                # 4-part release never offered
latest_release('1.2.0', fetch -> tag 'v1.3.0-beta.1') -> ValueError escapes (outside try)
```

Two user-visible failures: (1) `odi update --check` dies with a raw traceback
the moment the latest release tag carries a prerelease/build suffix — a
routine release shape — despite `latest_release` being written to fail soft
(`maybe_auto_update` survives only because it catches everything);
(2) a 4-part release (`1.2.3.4`) is invisible forever: permanent, silent
update blindness from `split(".")[:3]`.

Screening: grep of every prior round's `update.py` diff for
`parse_version|is_newer` — zero matches. Prior update rounds are 007
(minisign manifest), 018 (download bounds), 082 (`perform_update` path guard
on the version string, an unmerged sibling that does not touch parsing).

## Root cause

`parse_version` encodes three assumptions as accidents of `int()`:
at most three components (`[:3]` truncation), components are bare `int()`
literals (negatives, underscores, and unicode digits all pass), and no
`-prerelease`/`+build` suffixes exist. `latest_release` then places the one
call that can raise on a remote-supplied tag outside the `try` that exists
precisely to fail soft on remote data.

## Decision

Make parsing explicit and total, and keep the fail-soft seam honest:

- `parse_version`: strip whitespace and one leading `v`/`V`; drop any
  `-prerelease`/`+build` suffix (precedence is decided on the numeric core —
  `1.3.0-beta.1` reads as `(1, 3, 0)`, so it is offered over `1.2.0`, while a
  prerelease of the *current* core is not "newer"); require every remaining
  dot-component to be non-empty ASCII digits, else
  `ValueError(f"invalid version: {s!r}")`. Keep **all** components and pad
  with zeros to at least three, preserving the pinned contract
  (`"2"` → `(2, 0, 0)`, `"v2.1"` → `(2, 1, 0)`) while `"1.2.3.4"` →
  `(1, 2, 3, 4)`.
- `is_newer`: zero-pad both tuples to a common width before comparing, so
  `1.2.0` vs `1.2` compares equal and `1.2.3.4 > 1.2.3`.
- `latest_release`: move the `is_newer` comparison inside the existing
  fail-soft `try`, so a malformed remote tag (or malformed current version)
  returns `None` — the documented outcome — instead of raising.
  `parse_version` itself still raises a clear `ValueError` for direct
  callers; only the remote-data seam swallows it.

The returned version string format is unchanged (`tag.lstrip("v")`), so
`download()`/`perform_update` (and Round 82's path guard on that string)
are unaffected.

## Atomic steps

1. RED pins in `apps/cli/tests/test_update_edges.py`: suffix stripping
   (`-rc1`, `+build.5`, `-beta.1`); 4-part parse + `is_newer` both directions;
   width-padding equality (`1.2.0` not newer than `1.2`); invalid inputs
   (`""`, `"1.-2.3"`, `"1_0.2.3"`, `"1..2"`, `"-1.2.3"`, `"v"`) →
   `ValueError` matching "invalid version"; `latest_release` with a
   prerelease tag returns the tag; malformed tag and malformed current
   return `None`. Existing padding/newer pins stay green.
2. Rewrite `parse_version`/`is_newer` as above; move the comparison inside
   `latest_release`'s `try`.
3. Run update test suites (edges, check, command, update) + ruff.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The existing zero-padding contract (`test_update_edges.py:24-26`) and
`latest_release`'s fail-soft seam. No new dependency (no `packaging` import
for one parser).
