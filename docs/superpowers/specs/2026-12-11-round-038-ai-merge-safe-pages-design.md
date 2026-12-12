# Round 38 — `ai-merge-safe` trust gates 3/5 are vacuous for the workflow's paginated file payload

## The flaw

The `ai-merge-safe` label marks a PR safe for an AI agent to merge without
human review, purely AND-gated (`scripts/pr_ai_merge.py` docstring):
labels (gates 1–2), size (gate 3), telemetry (4), sensitive areas /
dependency change / protected-file deletion (5), hygiene (6).

The producer workflow (`.github/workflows/pr-ai-merge.yml:111-122`) fetches
files with `gh api …/files?per_page=100 --paginate --slurp` and assembles
facts with jq `files: $files[0]`. With `--slurp`, `$files[0]` is an **array
of pages** (`[[…page1…], […page2…]]`), not a flat entry list.

The consumer expects a flat list of entry dicts and filters defensively:
`filenames = [e.get("filename", "") for e in files if isinstance(e, dict)]`
(`pr_ai_merge.py:130-131`), same `isinstance(e, dict)` filter in
`_size_label` and `_deleted_protected_file`. Nested pages are lists, not
dicts, so every entry is discarded:

- Gate 3 (size): additions/deletions sum to 0 → `size/XS` → pass.
- Gate 5 (sensitive): filenames empty → no sensitive prefix, no dependency
  change, no deleted protected file → pass.

Reproduced first-hand on `origin/main` (40aa5cdd9) with the workflow's exact
assembly shape — page 1: `.github/workflows/ci.yml` +9000 lines and a
`pyproject.toml` change; page 2: deletion of protected
`website/tools/build_site.py` (`.ci/protected-files.txt:9`) — the label
computes **`{'ai-merge-safe'}`**; the same entries flattened compute
`set()`. Gates 1/2/6 work; gates 3 and 5 are dead in production shape.

## Root cause

Shape mismatch across the producer/consumer boundary, blind to both test
suites: the Python tests use only flat fixtures, and the workflow test
asserts `--slurp` is *present* on paginated calls (guarding against gh's
multi-array emission) without asserting the consumer understands slurped
shape. The correct flattening already exists in-repo —
`pr_labels._pages()` (`scripts/pr_labels.py:173-186`, used by pr-risk) —
and `pr_ai_merge.py` already imports from `pr_labels` (`is_dependency_change`,
`size_label`) but never adopted `_pages` for its files input. The
`isinstance(e, dict)` filters, meant as tolerance, converted the mismatch
into silent vacuity instead of an error.

## Why it matters

`ai-merge-safe` is a trust label whose entire purpose is the gates that are
dead: size and sensitive-path protection are what stand between an AI
merge agent and a 9,000-line workflow change or a protected-file deletion.
As shipped, *any* PR whose files payload paginates (or even single-page
slurp: `[[…]]` one page) receives the label provided labels/hygiene pass —
the workflow test's own comment ("only page 1 is read") shows the failure
was anticipated for the *other* consumer (pr-risk) and missed here. The
label removals/additions in the actuating workflow inherit the lie.

## Decision

Flatten at the consumer, reusing the existing precedent:

1. In `compute_ai_merge_label`, normalize `facts["files"]` through
   `pr_labels._pages` (imported alongside the existing `pr_labels`
   imports): accept the nested paginated shape (`[[…],[…]]`), the flat
   shape (`[…]`), and empty/missing (`[]`) — exactly `_pages`' semantics.
   Every downstream gate (size sum, filenames, protected-deletion) then
   sees real entries.
2. Keep the `isinstance(e, dict)` filters downstream (they now only skip
   genuinely malformed entries, as intended).
3. Tests: a nested-pages fixture reproducing the production payload
   (sensitive workflow file + oversize on page 1, protected deletion on
   page 2) must compute no label; a nested-pages *clean small* fixture
   must still compute the label (flattening must not over-refuse); flat
   fixtures keep pinning existing behavior.

No workflow change is needed: the producer's `--slurp` + `$files[0]`
assembly is correct once the consumer understands it, and the pr-risk
path already proves the shape via `_pages`.

## Non-goals

- No change to gate thresholds, sensitive prefixes/areas, protected-file
  loading, or label management in the actuating workflow.
- No change to `pr-risk.yml`/`pr_labels.py` (the precedent is reused
  as-is, not modified).
- Dispatch-only auto-merge actuation (`pr-ai-merge-act.yml`) is unchanged;
  this round fixes the label computation it consumes.

## Reuse

- `pr_labels._pages()` — already imported-from module, already the
  flattening precedent for the identical `gh --paginate --slurp` shape in
  pr-risk (`pr-risk.yml` comment cross-references it).
- Existing `is_dependency_change`/`size_label` imports from the same module.
- Existing flat-fixture tests in `test_pr_ai_merge.py` as the regression
  base; workflow-shape test updated only if needed to pin the assembly.
- No new dependency; provenance n/a (in-repo precedent adopted).
