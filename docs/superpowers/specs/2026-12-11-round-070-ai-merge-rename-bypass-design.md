# Round 70 — `ai-merge-safe` gate bypassed by renaming a protected file (and path variants)

## The flaw

`scripts/pr_ai_merge.py` Gate 5 (docstring: "the diff touches no CI/infra/
release path, no protected file is deleted") is enforced by two helpers with
holes, all reproduced first-hand on `origin/main` (`compute_ai_merge_label`
returns `{"ai-merge-safe"}` for each; deleting the protected file correctly
returns `set()`):

1. **Rename evades the protected-file gate.** `_deleted_protected_file`
   fires only on `status == "removed"`. GitHub reports renames as
   `status: "renamed"` with `previous_filename` — never read. Renaming
   `.github/workflows/ci.yml` → `scripts/x.py` earns the unattended-merge
   label.
2. **Sensitive areas are label-only outside two prefixes.**
   `_touches_sensitive_area` checks area labels plus `.github/workflows/`
   and `.ci/` prefixes — never `infra/` paths, although `infra/` is the
   `area/infra` tree (`pr_labels.DOMAIN_DIRECTORIES`) and the docstring
   promises infra paths are covered. A direct `infra/cloudflare/worker.ts`
   change with no/stale area label passes.
3. **`./` prefix evades prefix checks.** `./.github/workflows/ci.yml` does
   not `startswith(".github/workflows/")`. Paths are never normalized
   (`./`, leading `/`, backslash on the entry side of the protected check).

## Root cause

Path gates compared raw current filenames against a narrow prefix list and
treated deletion as the only removal shape. The GitHub files API has two
removal shapes (removed, renamed-away) and a destination shape
(renamed-onto); labels are a second, fallible signal layered over paths,
but the path layer itself was incomplete.

## Decision

Make Gate 5 path-based and rename-aware, reusing the repo's own area map:

1. **Normalize every path** (`_normalize_path`: `\` → `/`, strip leading
   `./` segments and leading `/`) in `_paths`, the sensitive-prefix check,
   and both sides of the protected-file comparison.
2. **Protected-file gate covers removals**: disqualify when a protected
   path appears as `filename` or `previous_filename` on an entry whose
   status is `removed` or `renamed` (rename-away loses the protected file;
   rename-onto displaces it). Pure modification remains allowed by this
   gate (existing pinned semantics; area gate covers workflow edits).
3. **Sensitive prefixes grounded in `pr_labels`**: `.github/` (the
   `area/ci` root; subsumes `workflows/`), `.ci/`, `infra/` (the
   `area/infra` tree). Previous filenames participate in sensitive-area
   and dependency-path checks, closing rename-away evasion there too.
4. `scripts/`/`packaging/` (`area/release`) stay label-gated: `scripts/`
   is the primary contribution tree, and path-blocking it would nullify
   the label's purpose; the label system owns that judgment (documented
   non-goal).

## Non-goals

- No change to Gates 1–4, 6, thresholds, or managed-label ownership.
- Modified (non-removed) protected files keep current semantics.
- Round 38's `_pages` flattening (gates 3/5 facts gathering) untouched —
  distinct site in `pr_labels.py`.

## Reuse

- `pr_labels.DOMAIN_DIRECTORIES` area roots as the prefix source of truth
  (`.github/` → area/ci, `infra/` → area/infra) — no new invented taxonomy.
- Existing `compute_ai_merge_label` test harness (`base_facts`/`PROTECTED`)
  extended with rename/path pins; deletion control pin unchanged.
- Screened rounds 1–69: round 38 fixed nested-page flattening feeding
  gates 3/5; Gate-5 path/rename logic itself untouched since.
