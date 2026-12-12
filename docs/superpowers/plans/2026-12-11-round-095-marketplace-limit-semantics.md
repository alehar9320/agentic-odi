# Round 95 (marketplace limit semantics) Implementation Plan

**Goal:** Area-filtered search returns up to `limit` matches; negative limits never slice from the tail.

**Spec:** `docs/superpowers/specs/2026-12-11-round-095-marketplace-limit-semantics-design.md`

## Global Constraints
- Screened rounds 1–94 by diff (marketplace trust/env rounds distinct sites).
- TDD: RED pins first (beta limit=6 → 0 today; featured(-1) → 17 today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins: studio-api marketplace adapter test (fake service, area starvation); connectors featured/_filter negative-limit pins.
- [ ] Run RED: `uv run pytest <marketplace suites> -q`.
- [ ] GREEN: `StudioMarketplace.search` over-fetches `MAX_LIMIT` when area present, filters, then slices clamped limit; `MarketplaceService.featured/_filter` slice with `max(limit, 0)`.
- [ ] Run GREEN (marketplace suites); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
