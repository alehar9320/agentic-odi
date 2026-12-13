# Round 131 — connectors ingest propose-mode store routing: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-131-connectors-ingest-db-design.md`

Reuses: the apply branch's `run_tool("add_evidence", …)` payload in the same
function and the existing `propose_outcome` contract tool. No new seam.

## Steps

1. Branch `opencode/2026-12-11-round-131` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pin to `apps/cli/tests/test_connectors_cli.py` —
   `AGENTIC_ODI_DB` env store configured, job created only in the `--db`
   flag store, fake connector returning one complaint record
   ("It takes too long to rotate production secrets before the next
   deploy."); default-propose ingest with `--db <flag>` → exit 0,
   "Proposal created" rendered, evidence listed from the flag store,
   env-store evidence empty. Confirm it fails first (wrong-store
   `JobNotFoundError`).
3. GREEN in `connectors.py` propose branch: replace the direct
   `build_repository()`/`ODIService` construction with
   `run_tool("add_evidence", {draft fields})` followed by
   `run_tool("propose_outcome", {"evidence_id": evidence["id"]})`, rendered
   via the existing `render_saved(..., noun="Proposal")`.
4. QA: connectors CLI suites; `ruff check` + `ruff format --check`; then
   `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
