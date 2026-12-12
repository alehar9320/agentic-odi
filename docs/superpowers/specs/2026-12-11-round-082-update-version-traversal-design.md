# Round 82 — Self-update version string path traversal deletes arbitrary directory

## The flaw

`perform_update` (`apps/cli/src/agentic_odi_cli/update.py:129-136`) uses
the caller-supplied `version` verbatim as a path segment and recursively
deletes whatever it points at:

```python
final_dir = versions / version
...
elif final_dir.is_dir():
    shutil.rmtree(final_dir)
os.replace(tmp_dir, final_dir)
```

`version` provenance: CLI `--version` flag (`cli.py:758`, user/local
input) or the release `tag_name` from the GitHub API
(`latest_release`, line 194). Neither is segment-validated. Reproduced
first-hand on `origin/main` in a disposable temp install root:
`perform_update("../victim", archive, sha, install)` deleted the
pre-existing `install/victim/keep.txt` and replaced the directory with
the extracted archive. Absolute paths (`/etc/...` via `Path / str`
semantics on join of an absolute right operand) and nested traversal
(`a/../../x`) escape `versions/` the same way.

Reachability is constrained (frozen installs only; the auto-update path
feeds it a release tag), but the primitive is a general-purpose
`rmtree` on unvalidated input at the exact moment the tool holds a
verified archive — a compromised/malformed release tag or a careless
`--version ../something` converts an update into arbitrary directory
deletion inside the install tree's parent reach.

## Root cause

Path construction from untrusted strings without a containment contract:
`versions / version` silently accepts absolute and multi-segment values,
and the replace-existing-version logic (`rmtree` + `os.replace`) happily
targets anything the join produces. Validation existed for the archive
(checksum/signature rounds) but never for the destination name.

## Decision

Validate `version` as a single path segment at `perform_update` entry,
before any filesystem mutation:

- Reject empty, `.`/`..`, and any value containing `/` or `\`
  (platform separator and Windows alternate separator) with
  `UpdateError` — the function's existing failure type.
- Defense in depth: after joining, assert the resolved `final_dir`
  parent is the resolved `versions/` directory; a mismatch also raises
  `UpdateError`.
- Legitimate versions (`0.2.0`, `v1.2.3` post-strip, any single-segment
  name) are unaffected; extraction/activation/lock flow unchanged.

Validation lives in `perform_update` (the sink), not only at CLI
callers, so every provenance path (flag, tag, direct API) is covered.

## Non-goals

- No change to `download()` URL construction (remote fetch; the proven
  local-deletion sink is `perform_update`'s `rmtree`).
- No version-format tightening to strict semver (single-segment names
  that aren't versions remain the caller's problem; containment is the
  safety property).
- Archive extraction member safety already handled (`filter="data"`).

## Reuse

- Existing `UpdateError` failure type and `_activate_version` flow.
- Existing `test_update_edges.py` `_archive` harness + tmp_path installs.
- Screened rounds 1–81: rounds 7/16 hardened signature/download paths in
  this module — destination-name validation untouched (distinct site).
