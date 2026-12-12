# Round 148 — package `__all__` truthfulness: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-148-package-all-exports-design.md`

Reuses: the existing submodule-import style in `__init__.py` and the
traceability module's already-public names. No new API surface.

## Steps

1. Branch `opencode/2026-12-11-round-148` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pin beside the existing `__all__` assertions in
   `packages/core/tests/test_n_advisory.py` — `len(__all__) ==
   len(set(__all__))` and every listed name resolves as a package
   attribute (star-import succeeds). Confirm `AttributeError` on
   `Objective` first.
3. GREEN in `__init__.py`: import `Objective`,
   `compute_traceability_report`, `normalize_objective`, `objective_key`,
   `objectives_from_v2mom` from `.traceability` (alphabetical position);
   delete both `OnDeviceLLMEngine` entries; dedupe `__all__` keeping first
   occurrences (`CandidateStatus` ×3→×1, `CandidateNotFoundError` ×2→×1,
   `OutcomeCandidate` ×2→×1, `RelationshipType` ×2→×1, `Objective` ×2→×1).
4. QA: n-advisory + core import-adjacent suites; `ruff check` +
   `ruff format --check`; then `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
