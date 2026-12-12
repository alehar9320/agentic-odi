# Round 45 — vendor licence gate misses `require()` and backtick dynamic imports

## The flaw

`scripts/vendor_policy.py` enforces the vendor alley's licence policy in
CI: every npm package the copied sources import must be ledgered in
`docs/architecture/vendor.md` under an allowlisted SPDX licence and
declared in `package.json`. Detection is one regex
(`_SPECIFIER`, line 49):

```python
_SPECIFIER = re.compile(r"""(?:^|[^.\w])(?:from|import)\s*\(?\s*["']([^"']+)["']""")
```

It recognizes `from "x"`, `import x from "y"`, side-effect `import "z"`,
and dynamic `import("w")` with single/double quotes. It misses two
ordinary import forms present in TypeScript/JavaScript sources:

- **CommonJS `require("pkg")`** (including TS `import x = require("pkg")`,
  which contains the same call shape);
- **Dynamic import with a template literal**: ``import(`pkg`)`` (backtick
  is not in the quote class).

Verified first-hand on `origin/main` (40aa5cdd9): a vendored source
containing `import pad from "left-pad"`, `require("gpl-evil")`, and
``await import(`backtick-pkg`)`` yields
`imported_packages(...) == {"left-pad"}` and `policy_errors(...) == []`
with a ledger naming only `left-pad` — the licence gate passes over two
unledgered, undeclared, unlicensed dependencies.

Screened: no round 1–44 branch touched `vendor_policy.py` (round 42
touched `docs_index.py` slug collection, a different script).

## Root cause

The specifier regex was written against the ESM surface syntax the alley
currently uses, enumerating three shapes by hand. Any import spelling
outside that enumeration — `require(...)`, backtick strings — is
invisible by construction, and the gate's downstream checks (ledger
membership, SPDX allowlist, package.json declaration) can only judge
packages the regex surfaces. As with rounds 35/38, a detection gap at a
trust boundary converts into a silent pass: the policy looks enforced
while its input set is attacker/typo-controlled.

## Why it matters

The vendor policy exists so copied code's transitive dependencies are
audited for licence acceptability *before* they ship in the Studio
bundle. A copied file (or a contributor's edit to one) that pulls a
GPL-licensed package via `require()` or a template-literal dynamic
import sails through the licence CI job unledgered and undeclared —
legal exposure discovered, if ever, after release. The gate's false
negative is silent: no error names the missed package.

## Decision

Complete the specifier grammar at the single detection site:

- Extend `_SPECIFIER` to also match `require(<quote>)` calls and
  backtick-quoted specifiers for both `import(...)` and `require(...)`:
  keywords `(?:from|import|require)`, optional `(`, quote class
  `["'`]`, capture `[^"'`]+`.
- Preserve the existing anti-false-positive guards: the leading
  `(?:^|[^.\w])` boundary (so prose like `x.import` or identifier
  suffixes don't match), and `package_name()`'s existing filtering of
  relative/aliased/`node:` specifiers — markdown prose in `.md` sources
  stays excluded by `IMPORTING_SUFFIXES` as today.
- Template-literal specifiers with interpolation
  (``import(`pkg/${name}`)``) capture the static prefix; `package_name`
  reduces it to the package exactly as for static subpaths.

No change to ledger parsing, allowlist, declaration checks, or error
messages — detection widens, judgement is unchanged.

## Non-goals

- No general JS parsing/AST (the module's documented pure-text approach
  stands); this closes the two missed ordinary spellings, not every
  conceivable obfuscation (`eval`, concatenated strings) — copied vendor
  code is reviewed source, not adversarial minified input.
- No change to which files are ledgered (`LEDGERED_SUFFIXES`) or to
  `package_name()` semantics.
- Duplicate-ledger-row collapsing in `dependency_ledger` is a separate
  observation left for a future round (not this fix's scope).

## Reuse

- The single `_SPECIFIER` regex site — one widened pattern covers the
  `imported_packages` funnel every check consumes.
- `package_name()`'s existing relative/alias/builtin filtering (unchanged).
- Existing `imported_packages` pins in `test_vendor_policy.py` (CSS
  `@import`, markdown-prose exclusion) as the regression base.
- No new dependency; provenance n/a.
