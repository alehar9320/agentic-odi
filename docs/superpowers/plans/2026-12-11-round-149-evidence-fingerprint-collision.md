# Round 149 — evidence fingerprint unambiguous encoding: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-149-evidence-fingerprint-collision-design.md`

Reuses: the promotion fingerprint's boundary-safe intent upgraded to a
self-delimiting JSON encoding; existing `or ""`/`or {}` normalizations.
No migration (fingerprints recomputed on both sides).

## Steps

1. Branch `opencode/2026-12-11-round-149` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins beside `test_add_evidence_deduplicates_by_fingerprint`
   in `packages/core/tests/test_service.py` —
   - Boundary-shifted pair hashes distinctly:
     `('manual','src','name','content|https://x','https://y',None)` !=
     `('manual','src','name','content','https://x|https://y',None)`.
   - Identical records still dedupe (existing pin stays green);
     `url=None` ≡ `url=""` and `raw=None` ≡ `raw={}` equivalences hold.
   Run the new pins; confirm the collision first.
3. GREEN in `repository.py` `compute_evidence_fingerprint`: replace the
   `"|".join(...)` payload with
   `json.dumps([source_kind, source_name, name, content, url or "", raw or {}], sort_keys=True, separators=(",", ":"))`
   before the same SHA-256 hexdigest. No consumer changes.
4. QA: service/proposals/repository suites; `ruff check` +
   `ruff format --check`; then `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
