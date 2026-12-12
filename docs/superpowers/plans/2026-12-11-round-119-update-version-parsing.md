# Round 119 — update version parsing: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-119-update-version-parsing-design.md`

Reuses: existing zero-padding contract and `latest_release` fail-soft seam.
No new dependency.

## Steps

1. Branch `opencode/2026-12-11-round-119` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `apps/cli/tests/test_update_edges.py` —
   - `parse_version("v1.2.3-rc1") == (1, 2, 3)`,
     `parse_version("1.2.3+build.5") == (1, 2, 3)`,
     `parse_version("1.3.0-beta.1") == (1, 3, 0)`.
   - `parse_version("1.2.3.4") == (1, 2, 3, 4)`;
     `is_newer("1.2.3.4", "1.2.3")` True; reverse False;
     `is_newer("1.2.0", "1.2")` False (width-padding equality).
   - Invalid (`""`, `"1.-2.3"`, `"1_0.2.3"`, `"1..2"`, `"-1.2.3"`, `"v"`)
     → `ValueError` matching "invalid version".
   - `latest_release` with prerelease tag `v1.3.0-beta.1` over `1.2.0`
     returns `"1.3.0-beta.1"`; malformed tag → `None`; malformed current
     → `None`; neither raises.
   Run the new pins; confirm they fail (crash/truncation) first.
3. GREEN in `apps/cli/src/agentic_odi_cli/update.py`:
   - `parse_version`: strip whitespace + one leading `v`/`V`; drop
     `-prerelease`/`+build` suffix; require non-empty ASCII-digit components
     else `ValueError("invalid version: ...")`; keep all components, pad to
     at least 3. Return type `tuple[int, ...]`.
   - `is_newer`: zero-pad both tuples to common width before comparing.
   - `latest_release`: move the `is_newer` comparison inside the existing
     fail-soft `try`.
4. QA: update suites (`test_update_edges`, `test_update_check`,
   `test_update_command`, `test_update`); `ruff check` + `ruff format`;
   then `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
