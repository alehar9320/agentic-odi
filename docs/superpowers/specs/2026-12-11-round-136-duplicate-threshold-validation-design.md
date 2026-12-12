# Round 136 — duplicate-suggestion threshold never validated on the core/local path — silent wrong groups

## The flaw

`find_duplicate_groups`
(`packages/core/src/agentic_odi_core/similarity.py:124-157`) compares
`similar(...) >= threshold` with no validation of `threshold` itself. The
contract is `[0, 1]` (the CLI help says "Similarity threshold, 0 to 1"), and
the MCP layer enforces it (`mcp_server.py`: `if threshold is not None and
not 0.0 <= threshold <= 1.0: return _fail(...)`). The core function, the
service wrapper (`services.py` `suggest_duplicate_groups`), and the local
backend handler (`backend.py` `_suggest_duplicate_candidates`) do not.
Verified first-hand on `origin/main` with two unrelated candidates:

```
find_duplicate_groups(cands, 2.0)   -> []            ("no duplicates" for nonsense input)
find_duplicate_groups(cands, -1.0)  -> [['a1', 'b2']] (unrelated statements grouped)
find_duplicate_groups(cands, nan)   -> []            (every comparison False)
find_duplicate_groups(cands, inf)   -> []
```

Silent wrong results on a read surface people act on: `odi candidates
duplicates --threshold 2` reports "no duplicates" when the input was
nonsense; `--threshold -1` groups unrelated candidates as duplicates,
inviting a wrongful merge review. The same tool disagrees by backend: MCP
rejects the value, core/local silently degenerates. This is the same
class of flaw `repository.page()` already guards for limit/offset — the
shared core function is the one place validation currently missing.

Screening: `similarity.py` and the CLI interviews entry are touched by zero
of 135 prior round branches (diff-grep screened for
`find_duplicate_groups` — no hits). No prior round validated this threshold.

## Root cause

Validation lives only in the MCP adapter. The shared core function and its
local-backend/CLI callers accept any float, and the `>=` comparisons make
out-of-range values silently degenerate (above-range/NaN → no links ever;
below-range → every pair linked) instead of failing at the boundary where
the contract is defined.

## Decision

Validate once, at the shared core seam, and surface it cleanly on the
local path:

- `find_duplicate_groups`: raise
  `ValueError("threshold must be between 0 and 1")` unless
  `0.0 <= threshold <= 1.0` (NaN fails the chained comparison and is
  rejected; the message mirrors the MCP layer's existing wording). Placed
  before any grouping work, so service, local-backend, CLI, and
  `duplicate_suggestions` callers all inherit it in one place. Boundary
  values 0.0 and 1.0 remain valid, as today.
- Local backend `_suggest_duplicate_candidates`: translate that
  `ValueError` to `BackendError(str(exc))`, mirroring its neighboring
  handlers, so `run_tool` renders the existing one-line
  `Error: threshold must be between 0 and 1` + exit 1 instead of a
  traceback. The MCP path is unchanged (it pre-validates and returns its
  own `_fail` payload).

## Atomic steps

1. RED pins in `packages/core/tests/test_similarity.py`: out-of-contract
   thresholds (2.0, −1.0, NaN, ±Inf) raise `ValueError` matching
   "between 0 and 1"; boundary thresholds 0.0/1.0 and the 0.82 default
   behave as today. Confirm silent degeneration first.
2. GREEN in `similarity.py` (core guard) and `backend.py` (handler
   translation to `BackendError`).
3. Run similarity + interviews CLI suites + `ruff check`/`ruff format`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The MCP layer's existing contract wording and the local backend's
neighboring `ValueError → BackendError` translation pattern. No new seam.
