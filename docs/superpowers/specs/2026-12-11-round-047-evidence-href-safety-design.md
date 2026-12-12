# Round 47 — connector-supplied evidence URLs render as unchecked `href`s (`javascript:`/`data:` XSS sinks)

## The flaw

Evidence URLs originate from connectors — third-party-controlled text:

- `packages/connectors/.../mapping.py:91-98,105` takes the URL from
  source-controlled `raw` keys (`url`/`html_url`/`link`/`uri`) with only an
  `isinstance(url, str)` check;
- `Evidence.url` (`models.py:469`) is a bare `str | None` with no scheme
  validation, and `ODIService.add_evidence` stores it verbatim.

Three Studio render sites then place that stored string directly into an
anchor `href` with no scheme check:

- `EvidenceStream.tsx:321` — `href={item.url}` ("Open in {source} ↗");
- `OutcomeCard.tsx:285` — `href={item.url}` ("Source ↗");
- `CustomizePage.tsx:343` — `href={listing.docs}`, where `docs` comes from
  remote marketplace JSON (`websiteUrl`, `marketplace.py:67,174,189`) —
  third-party listing data, same sink class.

A malicious or compromised MCP/REST source returning
`"url": "javascript:alert(document.domain)"` thus gets a clickable anchor
in the victim's Studio whose click executes script in page context
(same-origin access to the full workspace API). Packaged Tauri/sidecar
CSP currently blunts `javascript:` in some builds, but hosted/Vite-dev
deployments lack it — defense rests on deployment configuration, not on
the code path, for data the codebase itself classifies as untrusted
(connector supply chain). Verified flow (scout, executed):
`drafts_from_batch` → `add_evidence` stores the `javascript:` URL
verbatim.

The codebase already recognizes and guards this exact class in one
place: `Markdown.tsx:23-24,41-46` allows only `https?://`/`mailto:` and
refuses `javascript:|data:|vbscript:|file:`, rendering refused links as
plain text. The three sites above were simply missed when that policy
was established.

Screened: no round 1–46 branch touched these render sites (round 13
touched `CustomizePage.test.tsx` for the preset badge only; round 42
touched `build_site.py` slug containment, a different sink).

## Root cause

The safe-href policy lives as two regex constants inside `Markdown.tsx`,
scoped to markdown rendering — the one surface where links are authored
in chat text. Evidence/marketplace URLs arrive through a different data
path (connector ingestion → store → canvas components) that was built
before/without the policy, per-site hrefs were written directly, and no
shared helper existed to reuse. Policy-by-location instead of
policy-by-construction: every new href site must remember to re-derive
the check, and these three didn't.

## Why it matters

Stored, click-to-execute script injection from the supply chain the
product explicitly integrates (third-party MCP servers, marketplace
listings). The click is a routine user gesture ("Open in source",
"Source ↗", "Docs") on data the user reasonably trusts the Studio to
have vetted. CSP variance across deployments must not be the only thing
standing between a connector record and script execution.

## Decision

One shared render-side guard, applied at every stored-URL anchor:

1. **Extract `isSafeHref` into `apps/studio/src/lib/safeHref.ts`** —
   the exact Markdown policy: non-empty string matching
   `^(https?:\/\/|mailto:)` (case-insensitive) and not matching
   `^(javascript:|data:|vbscript:|file:)`. `Markdown.tsx` refactors to
   use it (behavior byte-identical; its existing tests pin this).
2. **Apply at the three unchecked sites**: when a stored URL is present
   but unsafe, render the same label as plain text (span/no anchor)
   instead of a link — `EvidenceStream` ("Open in {source} ↗" as a
   quiet-action span), `OutcomeCard` ("Source ↗" as text), `CustomizePage`
   ("Docs" as a span). Safe URLs render anchors exactly as today.
3. **Render-side only.** Ingestion/storage keeps accepting and storing
   any URL string (legitimate non-http URIs like `resource://…` exist in
   stored evidence and must not break ingestion or existing rows);
   neutralization happens where the URL becomes clickable, matching how
   Markdown already treats authored links.

## Non-goals

- No ingestion/storage validation changes (`Evidence.url` stays a plain
  string; existing stored rows keep working, rendered safely).
- No CSP changes (defense in depth belongs in code, not deployment luck).
- No change to Markdown rendering output for safe or unsafe links
  (existing pins byte-identical).

## Reuse

- `Markdown.tsx`'s established SAFE/UNSAFE regex policy, extracted once
  instead of copy-pasted per site.
- `apps/studio/src/lib/` as the shared client-util home (same layer as
  `records.ts`/`odi.ts` helpers other components already import).
- Existing component tests (EvidenceStream https-link pin, Markdown
  unsafe-scheme pin) as regression base.
- No new dependency; provenance: policy already in this codebase,
  centralized.
