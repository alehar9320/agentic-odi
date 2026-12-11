# Round 13 design: editor's picks must not wear the Docker-reviewed badge

**Status:** approved by the round directive (next queued flaw from the
Round 6 audit follow-ups). Fresh branch from `origin/main`; PRs
#1448–#1464 screened.

## Screening

Round 6 fixed marketplace *identity* for official listings (verified
requires Docker publisher namespace + catalog slug, PR #1456, unmerged).
Round 12 hardened the fetcher. Round 13 touches `listing_from_preset` in
the same `marketplace.py` — the one remaining place `verified` is asserted
without any Docker check — plus a UI pin test. No other round touched it.

## The flaw (copy vs semantics)

The Customize UI makes a precise claim: "A verified badge means Docker
reviewed the server" (`CustomizePage.tsx:234`), rendered as
`Verified` / `title="Reviewed by Docker"` whenever `listing.verified`
(`:295-298`).

Semantics today: `listing_from_preset` (`marketplace.py:332` on main)
constructs every editor's-pick preset with `verified=True` unconditionally.
No Docker catalog lookup is consulted for presets at construction
(`featured()` decorates afterwards, but the flag is already set), and
preset ids are our own slugs (`notion`, `github`, …), not publisher
identities. Reproduced on `origin/main`: `listing_from_preset(github
preset).verified is True`, and `featured()` returns every preset with
`verified=True`. So the shelf's most prominent trust badge asserts a
Docker review that never happened for exactly the listings most users
install first. Round 6 (PR #1456) explicitly recorded this conflation as
a follow-up product decision; this round settles it in the honest
direction: `verified` means Docker-reviewed (publisher identity + catalog
slug), nothing else.

Refutation checked: "`verified` for presets means *we* verified them" —
then the badge copy would say so; it says Docker, and the section note
defines the badge's meaning for every card. Either the copy or the flag
must change; the flag is the single source the copy reads, so the flag
changes. Presets keep their honest signals: the `editor's pick` source
tag and `is_recommended` ranking, both already rendered/ranked.

## Decision

- **Backend semantics:** `listing_from_preset` no longer sets
  `verified=True` (field default `False`), with a comment stating presets
  are our curation, not a Docker review. `featured()`/`resolve()` inherit
  the honest value; round 6's `_decorate` gate (publisher namespace)
  additionally means presets can never be decorated into verified either.
- **UI unchanged:** the badge conditional and copy become true as-is. A
  pin test renders a preset listing and asserts no Docker badge, keeping
  the copy/semantics contract from drifting again.
- Consequence stated plainly: preset cards lose the badge they never
  earned; "editor's pick" remains their signal.

## Reuses

```text
Reuses: MarketplaceListing.verified semantics as redefined by round 6 (Docker publisher + slug), featured() ranking by is_recommended, the existing CustomizePage badge conditional
Near-duplicates considered: none — one flag flips at the single constructor
New code and why: none — deletion of an unjustified true plus tests
Provenance: n/a — nothing copied
```

## Non-goals

- Giving presets a Docker-derived badge via catalog lookup (publisher
  identity for presets does not exist; see round 6 evidence).
- Renaming the `verified` field or the API schema (round 6 decided the
  semantics; this round makes the last producer obey them).
- Round 12 follow-ups (async fetcher migration) or `install.sh` signing.

## Verification

Red-first backend tests (`listing_from_preset` and `featured()` presets
are not verified), a UI pin (preset card shows no Docker badge), then
touched suites, `verify.py --changed`/`--default` with honest reporting
(local Studio typecheck remains environmentally blocked).
