# 0008 — Dependency advisories are a gate, not a report

- **Status:** accepted
- **Date:** 2026-11-16

## Context

The `security` job ran Bandit only. Bandit reads first-party Python for unsafe
code patterns; it has no advisory database and cannot say that a pinned version
is vulnerable. `.github/dependabot.yml` watched two ecosystems (`github-actions`
and `pip`), so the Studio's 50 npm packages and the Tauri shell's Cargo tree were
updated by nobody. The release pipeline builds and signs binaries from those
dependencies, so a compromised transitive package reaches a signed artifact a
user installs with a one-line script (#1090).

Running the three audits against `main` found live advisories rather than a clean
bill: `pip-audit` on the runtime export reported `dnspython 2.9.0`
(GHSA-vvf4-9x63-8xvv) and `opentelemetry-api 1.45.1` (GHSA-mf5v-w3w3-f6cg), and
`npm audit --omit=dev` reported `pdfjs-dist` (GHSA-hq66-cqwq-w95j), whose only fix
is a breaking major. A job that blocks immediately would have been red on the day
it landed.

## Decision

1. **Four ecosystems are watched, not two.** `.github/dependabot.yml` adds `npm`
   at `/apps/studio` and `cargo` at `/apps/studio/src-tauri`, both weekly with a
   five-PR limit and a grouped minor+patch update so the queue stays bounded.
2. **A `dependencies` CI job fails on a high-severity advisory.** It audits the
   Python runtime export (`uv export --no-dev`), the Studio's runtime npm
   dependencies, and the Tauri `Cargo.lock`, and it joins `ci-green`'s `needs`
   and enforced-results list. Dev-only advisories are left to Dependabot: a
   linter's transitive advisory is not a reason to fail a build.
3. **Accepting an advisory is a dated entry, not a flag.**
   `security/audit-ignore.toml` records one entry per accepted advisory with the
   package, the reason, and an `expires` date no more than 90 days out.
   `scripts/audit_ignore.py` validates the ledger, turns each id into the ignore
   argument `pip-audit` and `cargo audit` understand, and filters `npm audit
   --json` itself because npm has no per-advisory ignore. An expired entry fails
   the job. The three advisories found on `main` are the initial entries.
4. **The severity threshold is `high` for runtime dependencies.** `moderate` and
   below are reported by the tools but do not fail the build.

## Consequences

- Easier: a vulnerable pinned version fails a pull request before it reaches a
  signed release, and the four ecosystems Dependabot now watches keep the pinned
  versions moving without a human reading a lockfile diff.
- Harder: a dependency bump can now turn CI red for a reason unrelated to the
  change. That is the point — it is the moment the advisory is cheap to fix — and
  the ignore ledger is the escape hatch, with a date attached.
- Maintained: the ledger needs a review every quarter. An entry that reaches its
  expiry fails the build; the gate now also warns for 21 days before the date and
  a weekly workflow opens a tracking issue, so the deadline is visible before it
  blocks every pull request (2026-12-17 amendment).
- Maintained: the audit tools are pinned (`pip-audit==2.7.3`,
  `cargo-audit 0.22.2`), so a tool change is a deliberate edit rather than a
  silent behavior change in CI. `cargo-audit` needs 0.22.0 or newer: earlier
  releases cannot parse the CVSS 4.0 vectors the RustSec database began
  carrying, and fail before auditing anything.

## Amendment (2026-11-23, #1325)

`cargo audit` cloned the live RustSec database on every run, so an advisory
published upstream failed every open pull request for a change it did not make,
and an upstream correction turned the same tree green again. The `dependencies`
job now checks the database out at the last commit before the current UTC
midnight, audits with `--no-fetch`, and logs the snapshot commit for triage. The
gate stays blocking and the data still refreshes daily; what changed is that a
run is reproducible for the day it ran.

## Amendment (2026-12-17, audit ledger expiry)

The 2026-12-16 expiries (six `zip`, two `webpki`, plus `url`, `cookie`,
`dnspython`, and `opentelemetry-api`) lapsed and the `dependencies` job failed on
every pull request. The advisories were fixable: `tauri-plugin-updater` 2.14.1
(already published 2026-10-28) moves `zip` to 9.x, and the rest were patch bumps.
They are now fixed in the lockfiles and their entries removed, instead of renewed.

The first signal was the blocking gate itself, and the unit test validated the
committed ledger against a fixed past date, so nothing surfaced the deadline in
advance. Two changes close that gap: `scripts/audit_ignore.py --check` warns when
an entry enters the last 21 days before its expiry (`--strict-warnings` makes that
an error), and `.github/workflows/audit-ledger-watch.yml` runs weekly, opens one
tracking issue in the warning window, and closes it when the ledger is clear. The
committed ledger is now validated against today's date in
`tests/scripts/test_audit_ignore.py`, so the expiry is visible locally too.

## Alternatives considered

- **Make the job blocking immediately.** Rejected: three live advisories would
  have made every pull request red on landing, and the first fix would have been
  to delete the job. The ledger makes the existing risk explicit and expiring
  instead.
- **`cargo audit` without a pinned version.** Rejected: `cargo install
  cargo-audit` resolves latest, so CI's behavior would change without a commit.
  Pinning keeps the gate reproducible.
- **Rely on Dependabot alone.** Rejected: Dependabot opens an update PR; it does
  not fail a pull request that adds a vulnerable dependency, and it cannot know
  which advisories were accepted. The two are complements — Dependabot moves the
  version, the job enforces the threshold.
- **Audit the full export including dev dependencies.** Rejected: the test,
  lint, and build toolchains carry their own advisories that never ship, and
  gating on them would fail the build for a package no user installs.
