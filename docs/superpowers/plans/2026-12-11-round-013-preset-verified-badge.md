# Round 13 (preset verified-badge conflation) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Preset (editor's pick) listings no longer claim `verified` — the badge the UI renders as "Reviewed by Docker" — because no Docker review was ever consulted for them.

**Architecture:** Remove `verified=True` from `listing_from_preset` (the single constructor every preset flows through: `featured()`, `resolve()`, search fallback), leaving `verified` to mean exactly what round 6 defined (Docker publisher namespace + catalog slug). No UI production change; a pin test keeps the copy/semantics contract.

**Tech Stack:** Python 3.10+ (connectors marketplace), React/TypeScript + Vitest (pin test only).

**Spec:** `docs/superpowers/specs/2026-12-11-round-013-preset-verified-badge-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–12 areas — touch none of those hunks (round 6's `_decorate` gate and round 12's fetcher stay as-is).
- Reuse ladder: no new code paths; deletion + tests. Provenance: n/a.
- TDD: backend tests watched failing (presets verified today) before the flip.
- Sandbox disk nearly full; local `node_modules` stale: single-file vitest runs, full typecheck may fail environmentally — report honestly.

## Review Focus

- Every preset from `listing_from_preset` / `featured()` / `resolve("preset:…")`: `verified is False`.
- Preset ranking unchanged: `is_recommended` still orders `featured()` (existing pin stays green).
- Official-listing verified semantics unchanged (round 6 branch behaviour; on `main` the loose-slug test remains round 6's to replace — this diff must not disturb it beyond the preset constructor).
- UI: a preset card renders no "Reviewed by Docker" badge; a genuinely verified listing still does (existing fixture coverage).
- Install path unchanged: `connector_config_from_listing` for presets unaffected (config never reads `verified`).

---

### Task 1: Presets are not Docker-verified

**Files:**
- Modify: `packages/connectors/src/agentic_odi_connectors/marketplace.py` (`listing_from_preset`, ~:283-300 on main)
- Test: `packages/connectors/tests/test_marketplace.py`

**Interfaces:**
- Consumes: `ConnectorPreset` catalog entries (unchanged), `MarketplaceListing.verified` default `False`.
- Produces: `listing_from_preset(preset).verified is False`; `featured()`/`resolve()` inherit it.

- [ ] **Step 1: Write the failing tests**

```python
def test_a_preset_listing_is_not_docker_verified() -> None:
    preset = next(p for p in PRESETS if p.id == "github")
    listing = listing_from_preset(preset)
    assert listing.source == "preset"
    assert listing.verified is False


def test_featured_presets_are_not_verified() -> None:
    service = MarketplaceService(trust=DockerTrustIndex(fetcher=lambda url, timeout: (500, b"{}")))
    listings, _ = service.featured(4)
    assert listings
    assert all(listing.verified is False for listing in listings)
    assert listings[0].is_recommended is True  # ranking signal unchanged
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest packages/connectors/tests/test_marketplace.py -q`
Expected: FAIL — presets construct with `verified=True` today (reproduced: featured flags all True).

- [ ] **Step 3: Implement**

In `listing_from_preset`, remove `verified=True` and add a comment: presets
are our curation, not a Docker review; `verified` is reserved for the
publisher+slug identity `_decorate` grants. Nothing else changes.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest packages/connectors/tests/test_marketplace.py -q`
Expected: PASS (21 tests).

- [ ] **Step 5: Commit**

```bash
git add packages/connectors/src/agentic_odi_connectors/marketplace.py packages/connectors/tests/test_marketplace.py
git commit -m "fix(connectors): presets must not claim the Docker-reviewed badge"
```

### Task 2: UI pin — preset card shows no Docker badge

**Files:**
- Test: `apps/studio/src/components/customize/CustomizePage.test.tsx`
- Modify: none planned (badge conditional already renders iff `verified`).

- [ ] **Step 1: Write the pin test**

Render the page with `featured: [listing({ id: "preset-notion", source: "preset", verified: false })]`
(overriding the fixture's default `verified: true`) and assert no
"Reviewed by Docker" title/badge text appears for it, while the
"editor's pick" source tag remains. (This pins the copy contract; the
red proof for the round is Task 1's backend tests.)

- [ ] **Step 2: Run the single-file suite**

Run: `npm --prefix apps/studio run test -- --run src/components/customize/CustomizePage.test.tsx`
Expected: PASS (15 tests). If the sandbox's stale modules break this file's
imports, record the exact error and rely on CI.

- [ ] **Step 3: Commit**

```bash
git add apps/studio/src/components/customize/CustomizePage.test.tsx
git commit -m "test(studio): pin that preset cards show no Docker badge"
```

### Task 3: Verify and PR

**Files:**
- Modify: none planned. No schema/OpenAPI change (`verified` field already exists; only preset values change).

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`
Expected: Python steps pass; Studio typecheck may fail locally on stale
`node_modules` (missing-module TS2307s unrelated to this diff) — report
exactly. Then `uv run python scripts/verify.py --default` and report its
actual outcome the same way.

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main --head-ref origin/opencode/2026-12-11-round-013`; check `body-truth`; update the draft PR from the plan commit; state the consequence plainly (preset cards lose a badge they never earned; editor's-pick tag and ranking unchanged).
