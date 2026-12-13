# Round 130 — npm audit gate fails open: missing/foreign `vulnerabilities` object prints OK and exits 0

## The flaw

`unignored_npm_advisories` (`scripts/audit_ignore.py:163-165`) reads
`data.get("vulnerabilities", {})` — a missing key defaults to an empty dict,
so a report that contains no audit result at all is indistinguishable from
"zero advisories". `main` (lines 231-235) then prints OK and returns 0 on
the empty remainder. Verified first-hand on `origin/main`:

```
printf '{"error":{"code":"EAI","summary":"npm failed"}}' | audit_ignore --npm-json
  -> OK: no unignored high or critical npm advisories   exit:0
printf '{}' | audit_ignore --npm-json
  -> OK ...                                              exit:0
printf '{"vulnerabilities":{}}' | audit_ignore --npm-json
  -> OK ...                                              exit:0   (the only legitimate one)
printf 'not json' | audit_ignore --npm-json
  -> raw JSONDecodeError traceback                       exit:1   (crash, not a gate message)
```

This script is a security gate, and CI runs it as the *sole* npm filter:
`.github/workflows/ci.yml` runs `npm audit … || true` (discarding npm's own
exit code) and then trusts this script's verdict. If npm fails (registry
unreachable, error JSON on stdout) or its report shape changes (the old
`advisories` format likewise yields `[]` here), the gate reports green
while no audit actually happened. A gate that cannot distinguish "audited,
clean" from "never audited" is fail-open by construction.

Screening: `scripts/audit_ignore.py` is touched by zero of 129 prior round
branches (diff-screened). No prior round changed the npm filter.

## Root cause

Absence is conflated with emptiness. `data.get("vulnerabilities", {})`
collapses three distinct states — present-and-empty (audited, clean),
absent (error/foreign report), and wrong-typed — into one empty iteration,
and `main` has no `try` around the filter call, so the one failure mode
that does surface (unparseable JSON) escapes as a traceback instead of a
gate error.

## Decision

Fail closed on an unusable report, in the gate's existing idiom:

- `unignored_npm_advisories` requires the parsed report to be a JSON object
  carrying a `vulnerabilities` object; anything else (missing key, error
  payload, old `advisories` format, non-object top level) raises
  `ValueError("npm audit report has no 'vulnerabilities' object")`.
- `main` wraps the filter call in `try/except ValueError` and reports
  `unusable npm audit report <path>: <exc>` via `_print_issues`, returning
  1 — the same fail-closed shape as the unreadable-ledger and
  unreadable-report branches above it. Malformed JSON text lands here too
  (`JSONDecodeError` is a `ValueError`), replacing the traceback with a
  gate message.
- A present-but-empty `vulnerabilities` object (a real clean audit) still
  passes with OK, exactly as today.

No workflow change: the script's exit code is what CI ultimately trusts,
and it now goes nonzero precisely when no audit result was consumed.

## Atomic steps

1. RED pins in `tests/scripts/test_audit_ignore.py`: unusable reports
   (error payload, `{}`, old `advisories` format, top-level list/string) →
   `unignored_npm_advisories` raises `ValueError` matching
   "vulnerabilities"; `main --npm-json` on an error report returns 1 with an
   "unusable" error and no OK line; valid empty `vulnerabilities` still
   passes. Confirm fail-open first.
2. GREEN in `scripts/audit_ignore.py`: shape-require the vulnerabilities
   object in `unignored_npm_advisories`; catch `ValueError` around the
   filter call in `main` and fail closed.
3. Run audit-ignore suite + `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The gate's existing `_print_issues` + return-1 fail-closed shape (ledger
load and report read branches). No new exception type, no workflow change.
