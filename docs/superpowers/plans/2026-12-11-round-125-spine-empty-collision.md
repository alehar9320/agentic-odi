# Round 125 — spine empty-normalise collision: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-125-spine-empty-collision-design.md`

Reuses: the pipeline's own fold step and stdlib `hashlib` (process-stable
digest). No new dependency.

## Steps

1. Branch `opencode/2026-12-11-round-125` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: update/add pins in `packages/core/tests/test_spine_similarity.py` —
   - `test_normalise_empty_input_uses_marker` updated: `""` and `"   "`
     share a marker-prefixed value; `"!!!"` starts with the marker but
     differs from the empty value.
   - `"!!!"` vs `"???"`: distinct `normalise`, distinct
     `normalisation_key("q1", ...)`, `is_same_statement` False.
   - `"!!!"` vs `" !!! "`: same normalised form (whitespace-insensitive).
   - Emoji-only `"😀"` vs `"🔥"`: distinct.
   - Identical repeats still dedupe (`is_same_statement("!!!", "!!!")` True).
   Run the new pins; confirm distinctness pins fail first.
3. GREEN in `spine_similarity.py`: extract `_fold` (NFKC + lowercase +
   whitespace collapse, punctuation kept) under `_strip_punctuation`; on
   the empty path return
   `f"{EMPTY_NORMALISED}:{sha256(_fold(text).encode()).hexdigest()}"`.
   Update the marker/normalise docstrings to state the derived-marker
   contract.
4. QA: similarity + spine extraction suites; `ruff check` +
   `ruff format --check`; then `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
