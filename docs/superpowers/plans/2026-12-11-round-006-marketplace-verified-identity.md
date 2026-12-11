# Round 6 (marketplace verified-badge identity) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** `verified` + `pull_count` from Docker's catalog are granted only when the listing's publisher namespace is Docker's own *and* its slug matches the catalog; a slug collision under any other publisher transfers nothing.

**Architecture:** Add a named `DOCKER_PUBLISHER_NAMESPACES` provisional convention and a namespace predicate in `marketplace.py`; gate the existing `_decorate` decoration on publisher identity before the slug lookup. No model/API shape change.

**Tech Stack:** Python 3.10+, pydantic models, pytest with injected fetchers (existing style).

**Spec:** `docs/superpowers/specs/2026-12-11-round-006-marketplace-verified-identity-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–5 areas — touch none of those files.
- Reuse ladder: no new dependency. Reuses: `DockerTrustIndex.lookup`, `_slug`, `_decorate` seam. Provenance: n/a.
- TDD: collision test watched failing before the gate exists; the enshrined loose-match test is deliberately replaced, called out in the PR body.
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

## Review Focus

- `io.github.attacker/github` + Docker `github` (999999 pulls): `verified is False`, `pull_count == 0` — the forged-badge reproduction.
- `com.acme/thing` + Docker `thing`: no badge, no pulls (replaces the enshrined loose-match expectation).
- `com.docker/thing` + Docker `thing`: verified, pulls transferred.
- `io.github.docker/thing` + Docker `thing`: verified, pulls transferred.
- Case: registry names preserve case (`io.github.DockerDiscordControl` must not match `io.github.docker`) — namespace compared lowercased as a whole, segment-exact.
- Trust-index failure / no match: still unverified, listing still installable (existing degradation pin stays green).
- Presets: untouched — `listing_from_preset` still yields `verified=True` for editor's picks.

---

### Task 1: Publisher identity gate in `_decorate`

**Files:**
- Modify: `packages/connectors/src/agentic_odi_connectors/marketplace.py` (module docstring :9-11, slug comment :43-48, new `DOCKER_PUBLISHER_NAMESPACES` + predicate near `_slug`, `_decorate` :358-364)
- Test: `packages/connectors/tests/test_marketplace.py` (replace `test_docker_trust_index_marks_verified_and_counts_pulls` :149-165; add collision tests)

**Interfaces:**
- Consumes: `DockerTrustIndex.lookup(listing_name) -> dict | None`, `MarketplaceListing.name` (reverse-DNS publisher path).
- Produces: unchanged `MarketplaceListing` shape and `MarketplaceService.search` signature; `verified`/`pull_count` semantics narrowed as specified.

- [ ] **Step 1: Write the failing tests**

Replace the loose-match test with:

```python
def test_a_slug_collision_does_not_mark_verified_or_transfer_pulls() -> None:
    fetch = _fetcher({
        "registry.modelcontextprotocol.io": {"servers": [HTTP_RECORD]},  # com.acme/thing
        "hub.docker.com": {"results": [{"name": "thing", "pull_count": 153521}]},
    })
    service = MarketplaceService(
        provider=OfficialRegistryProvider(fetcher=fetch),
        trust=DockerTrustIndex(fetcher=fetch),
    )

    listings, _ = service.search("acme", 10)

    assert listings[0].verified is False
    assert listings[0].pull_count == 0


def test_a_docker_published_listing_matching_the_catalog_is_verified() -> None:
    # records named com.docker/thing and io.github.docker/thing, Docker index thing/153521
    # assert both verified is True and pull_count == 153521
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest packages/connectors/tests/test_marketplace.py -q`
Expected: FAIL — `com.acme/thing` is verified with pulls today; the Docker-publisher test passes already only if written against current behaviour for those names (it will pass before the fix too; the collision test is the red proof).

- [ ] **Step 3: Implement the gate**

Add near `_slug`:

```python
#: Provisional convention: the only official-registry publisher namespaces
#: Docker itself can publish under (reverse DNS of docker.com, and of the
#: github.com/docker account). Verified needs this *and* a catalog slug.
DOCKER_PUBLISHER_NAMESPACES = ("com.docker", "io.github.docker")

def _docker_publisher(name: str) -> bool:
    namespace = name.rsplit("/", 1)[0].lower() if "/" in name else ""
    return namespace in DOCKER_PUBLISHER_NAMESPACES
```

In `_decorate`, skip the trust lookup unless `_docker_publisher(listing.name)`.
Update the module docstring and slug comment to state slug alone is not identity.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest packages/connectors/tests/test_marketplace.py -q`
Expected: PASS (19 pre-existing, with the loose-match test replaced).

- [ ] **Step 5: Commit**

```bash
git add packages/connectors/src/agentic_odi_connectors/marketplace.py packages/connectors/tests/test_marketplace.py
git commit -m "fix(connectors): verified requires a Docker publisher identity, not a slug"
```

### Task 2: Verify and PR

**Files:**
- Modify: none planned. `docs/connectors.md` marketplace section only if it states the slug-match rule (grep first); no README hand-edit.

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`
Expected: PASS; then `uv run python scripts/verify.py --default` before ready-for-review. Free `/tmp/pytest-of-agent` between runs if the disk fills.

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main`; check `body-truth`; update the draft PR created from the plan commit; name the deliberately replaced test and the fail-closed consequence (no Docker-published listings exist today, so the badge goes quiet rather than lying).
