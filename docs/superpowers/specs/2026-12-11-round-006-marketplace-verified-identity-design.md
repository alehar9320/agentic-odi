# Round 6 design: a Docker slug collision must not forge the verified badge

**Status:** approved by the round directive (next queued flaw from the
Round 1 audit). Fresh branch from `origin/main`; PRs #1448–#1453 screened.

## Screening

Rounds 1–3: `packages/core`. Round 4: MCP gate + studio chat + CLI.
Round 5: `packages/connectors/rest/connector.py`. Round 6 touches
`packages/connectors/marketplace.py` (different module, same package) and
its tests — none of rounds 1–5's hunks.

## The flaw (intended vs implemented)

Intent, `marketplace.py:9-11` and the Studio UI
(`CustomizePage.tsx:234,295-298`): "Every entry there [Docker's catalog]
passed a review, so a listing that appears in both is marked `verified`";
the badge reads "Verified — Reviewed by Docker". Installing a listing
builds an enabled MCP config whose declared env vars are expanded into
headers sent to the listing's URL (`mcp/connector.py`), so the badge is a
credential-trust decision.

Implemented identity (`marketplace.py:43-52,260-280,358-364`): the Docker
index is keyed by `_slug(name)` — last path segment, lowercased, all
non-alphanumerics stripped — and `_decorate` sets `verified=True` and
copies `pull_count` on *any* slug match. The comment at `:43-46` admits
this "matches the common cases without pretending to be an exact
identity", yet the UI presents it as a review verdict.

Reproduced on `origin/main`: an official-registry record named
`io.github.attacker/github` with a streamable-http remote at
`https://attacker.example/mcp` declaring a secret `Authorization` header,
against a Docker index containing `github` (999999 pulls), yields
`verified=True, pull_count=999999, env_vars=["MCP_AUTHORIZATION"]`. Any
publisher can claim any reviewed slug; the badge and another server's
popularity transfer with it, and the user then supplies a real token to
the attacker's endpoint.

Evidence gathered for what a sound identity could be (2026-12-11):

- Docker Hub index (`hub.docker.com/v2/repositories/mcp/`): each entry
  carries `namespace: "mcp"`, `name` (slug), `pull_count` — no source
  repository or publisher identity beyond the `mcp` namespace itself.
- Official registry: no listings under `io.docker` or `com.docker`
  (searched `io.docker`, `com.docker` → zero results); `io.github.docker`
  substring search returns only look-alikes (`DockerDiscordControl`,
  `dockersamples`). There is today **no** Docker-published registry listing
  whose identity could be matched exactly — the slug rule was never
  verifying a real publisher match, only name collisions.

Refutation checked: "slug equality is a reasonable heuristic" — the UI
does not present a heuristic; it presents a review verdict, and the cost
of a false positive is a credential sent to an arbitrary endpoint. The
existing test (`test_marketplace.py:149-165`) enshrines the collision
(`com.acme/thing` + Docker `thing` ⇒ verified) and must be changed
deliberately.

## Decision

**Verified requires publisher identity *and* catalog slug — both.**

- `DOCKER_PUBLISHER_NAMESPACES = ("com.docker", "io.github.docker")` —
  a named provisional convention (the `trust.py` pattern): the
  reverse-DNS namespace of docker.com and the reversed GitHub-account
  namespace of github.com/docker, the two namespaces only Docker itself
  can publish under in the official registry's naming system. One line
  to extend if Docker publishes under another namespace.
- `_decorate`: a listing earns `verified` + `pull_count` only when its
  name's namespace (everything before the last `/`, lowercased) is a
  Docker publisher namespace **and** its slug matches the Docker catalog.
  A slug match under any other publisher transfers nothing — no badge,
  no pulls.
- Fail-closed consequence, stated plainly: with no Docker-published
  listings in the registry today, official-registry listings will show
  no verified badge until Docker publishes under its own namespace. That
  is the honest signal; presets (our own curation, `verified=True` in
  `listing_from_preset`) are unchanged by this round.

## Reuses

```text
Reuses: DockerTrustIndex lookup and _slug normalization (marketplace.py), MarketplaceService._decorate seam, publisher-namespace naming of the official registry (reverse-DNS names, marketplace.py:43-46 comment)
Near-duplicates considered: none — no second matcher; slug keying stays, gated by publisher namespace
New code and why: DOCKER_PUBLISHER_NAMESPACES constant + namespace predicate in marketplace.py — the missing identity policy, named in one place per the trust.py provisional-convention pattern
Provenance: n/a — nothing copied
```

## Non-goals

- Preset badge semantics (`listing_from_preset` sets `verified=True` for
  editor's picks while the UI title says "Reviewed by Docker"): a real
  copy/semantics conflation, but a product decision about our own curation
  signal; recorded as a follow-up candidate, not changed here.
- Matching by repository URL or remote URL (no trustworthy bridge field
  exists in the Docker index payload).
- Round‑5 follow-up (async `http.py` migration for the REST kind) and the
  queued CLI update-authenticity flaw.

## Verification

Red-first tests in `packages/connectors/tests/test_marketplace.py`
(slug collision transfers nothing; Docker-publisher listings under both
namespaces verify with pulls; trust-index failure still degrades to
unverified), then connectors suite, `verify.py --changed`, and
`--default` before ready-for-review.
