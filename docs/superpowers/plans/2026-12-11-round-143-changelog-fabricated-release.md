# Round 143 — changelog honest empty state + standard format parsing: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-143-changelog-fabricated-release-design.md`

Reuses: the existing parser structure and route shape. No new dependency,
no packaging change (bundling `CHANGELOG.md` is a deferred follow-up).

## Steps

1. Branch `opencode/2026-12-11-round-143` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `apps/studio-api/tests/test_studio_api.py` —
   - Standard Keep-a-Changelog markdown (`## [1.2.3] - 2024-01-01`,
     `### Features`, `- dash item`, `* star item`) parses to the expected
     release with both items.
   - `get_changelog()` with `find_changelog_path` monkeypatched to `None`
     returns `{"releases": []}` (no fabricated 0.8.0).
   - Existing route pin (repo-format changelog parses, releases non-empty)
     stays green.
   Run the new pins; confirm `[]`/fabricated first.
3. GREEN in `changelog.py`: broaden `VERSION_HEADER_RE` (optional compare
   parens; bare `- YYYY-MM-DD` or parenthesised date; date optional) and
   accept `-` bullets alongside `*` (`ITEM_RE` + prefix check); delete the
   hard-coded fallback, returning `{"releases": []}` on missing/unparseable.
4. QA: studio-api suite (changelog route tests); `ruff check` +
   `ruff format --check`; then `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
