# Round 143 — Studio changelog drawer fabricates a release when `CHANGELOG.md` isn't found

## The flaw

`get_changelog` (`apps/studio-api/.../studio/changelog.py:102-120`) returns a
hard-coded invented release when no changelog is found or parsed:

```python
{
    "releases": [
        {
            "version": "0.8.0",
            "date": "2026-10-20",
            "categories": [
                {"name": "Features", "items": ["Kiro CLI superpowers integration", ...]}
            ],
        }
    ]
}
```

Verified first-hand on `origin/main`:

```
parse_changelog_markdown('## [1.2.3] - 2024-01-01\n\n### Features\n\n- dash item\n* star item\n') -> []
get_changelog() with find_changelog_path -> None -> fabricated 0.8.0 release above
```

In packaged installs nothing ships `CHANGELOG.md` (no spec/pyproject includes
it; the 5-parent search from site-packages never reaches a repo root), so
the drawer **always shows an invented 0.8.0 release** as if it were the
product's history — fabricated data on a trust surface, exactly what this
codebase elsewhere refuses to do. Compounding it, the parser only accepts
this repo's own generated format: `VERSION_HEADER_RE` requires a
parenthesised date (`## [x.y.z](compare...) (YYYY-MM-DD)`) and items require
`* ` bullets, so standard Keep-a-Changelog (`## [x.y.z] - YYYY-MM-DD`, `- `
bullets) parses to `[]` and drops into the same fabricated fallback.

Screening: `changelog.py` is touched by zero of 142 prior round branches
(diff-screened). No prior round changed the fallback or parser.

## Root cause

On missing/unparseable input the provider invents history instead of
reporting the honest empty state, and the parser's narrow grammar (one
repo's generated header shape, one bullet marker) makes "found but
unparseable" a common path into that invention. A changelog drawer that
shows a fake release is worse than one that shows none: users act on it as
product truth.

## Decision

Honest empty state first, standard formats second — one file, no packaging
change:

- **Delete the fabricated fallback.** Missing file, unreadable file, or a
  parse yielding no releases returns `{"releases": []}` (with the existing
  warning log on parse exceptions). The drawer renders its empty state;
  it never invents a version again.
- **Accept standard Keep-a-Changelog headers:** `VERSION_HEADER_RE` gains
  optional compare-link parens and accepts the date bare after a `-`/`–`/`—`
  separator as well as parenthesised (`## [1.2.3] - 2024-01-01`,
  `## 1.2.3 - 2024-01-01`), with the date group optional (dateless headers
  yield `date: ""`). The repo's generated
  `## [x.y.z](compare-url) (YYYY-MM-DD)` shape matches exactly as today.
- **Accept `-` bullets** alongside `*` in the item matcher and the
  bullet-prefix check, keeping the `**scope:**` handling and commit-link
  stripping unchanged.

Bundling `CHANGELOG.md` into packaged installs is a separate packaging
decision (the file lives at the repo root, outside the studio-api package);
until it lands, packaged installs honestly show the empty state instead of
a fabricated release. That follow-up is deliberately out of scope here.

## Atomic steps

1. RED pins in `apps/studio-api/tests/test_studio_api.py`:
   standard-format markdown parses to the expected release (both bullet
   kinds); `get_changelog()` with no file found returns `{"releases": []}`;
   the existing repo-format route pin stays green. Confirm `[]`/fabricated
   first.
2. GREEN in `changelog.py`: broaden `VERSION_HEADER_RE` and `ITEM_RE`/
   bullet check; delete the hard-coded fallback, returning the honest
   empty state.
3. Run changelog/studio-api suites + `ruff check`/`ruff format`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The existing parser structure (header/category/item state machine) and
route shape — only the grammar widens and the invention is deleted. No new
dependency, no packaging change.
