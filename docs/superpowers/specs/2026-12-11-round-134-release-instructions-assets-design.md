# Round 134 — release instructions silently publish with no assets (`gh api --json` is not a flag)

## The flaw

The assets fetch in `main`
(`scripts/release_instructions.py`, assets block after the `gh release view`
call) invokes:

```
gh api repos/{repo}/releases/tags/{tag} --json assets
```

`gh api` has no `--json` flag (it filters with `-q`/`--jq`; `--json` belongs
to `gh release view`, used correctly a few lines above). Verified first-hand
on `origin/main`:

```
_run(['gh','api','repos/alehar9320/agentic-odi/releases/tags/v0.7.0','--json','assets'])
  -> CalledProcessError rc=1, stderr='unknown flag: --json'
```

The surrounding `except subprocess.CalledProcessError: assets = []` swallows
exactly this failure, so `main()` **always** builds the published
instructions from an empty asset list in real runs: no archive table, no
SHA-256 column, no per-archive verify blocks, no Living Studio section, no
related-artifact links — while the workflow stays green. The sibling script
`scripts/release_assets.py` calls the same endpoint correctly without
`--json` and parses the full release JSON. The existing unit test masks the
bug: its `fake_run` accepts any `gh api` argv, including the invalid one, and
returns canned assets JSON the real CLI would never produce for that argv.

Screening: `release_instructions.py` is touched by zero of 133 prior round
branches (diff-screened). No prior round changed this fetch.

## Root cause

Two compounding defects: an invalid flag makes the call fail
deterministically, and a fail-open `except` converts that programming error
into "release has no assets". Either alone would be survivable — a correct
argv would never raise this way, and a loud failure would have been caught
by the first real release. Together they silently degrade every release
page.

## Decision

Fix the call and remove the silent degradation, matching the sibling
script and the `gh release view` call directly above it:

- Drop `"--json", "assets"` from the `gh api` argv. The endpoint returns the
  full release JSON; the existing `json.loads(api.stdout).get("assets", [])`
  already expects exactly that shape (as in `release_assets.py`).
- Remove the `try/except CalledProcessError: assets = []` degradation. The
  release-view call just above is uncaught at the same loudness; once the
  view has succeeded the release exists, so an assets-fetch failure is a
  genuine error that should fail the publish step rather than295
  publish an asset-less page. A release that truly has no assets still
  returns `assets: []` from the API and renders as today.
- The checksums `curl` fallback below is untouched (a missing
  `checksums.txt` degrades only the verify column, and its failure mode is
  a 404-shaped absence, not a programming error).

## Atomic steps

1. RED pins in `tests/scripts/test_release_instructions.py`: the recorded
   `gh api` argv is exactly
   `["gh", "api", "repos/alehar9320/agentic-odi/releases/tags/v0.7.0"]`
   (no `--json`); a `CalledProcessError` from the assets fetch propagates
   out of `main` instead of publishing asset-less instructions. Confirm
   both fail first (invalid argv recorded; silent `[]`).
2. GREEN in `scripts/release_instructions.py`: correct the argv and drop
   the fail-open except around the assets fetch.
3. Run release-instructions suite + `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The sibling `release_assets.py`'s correct `gh api` invocation and the
already-expected full-release-JSON parse shape. No new dependency, no
workflow change.
