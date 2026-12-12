# Round 153 — `list_candidates` interview filter: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-153-list-candidates-interview-filter-design.md`

Reuses: the existing conjunctive filter pattern in both repository
implementations and the adapters' extracted-branch structure. The new
parameter is appended after `offset` so no positional caller can break.

## Steps

1. Branch `opencode/2026-12-11-round-153` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins —
   - Repository level (both backends where the existing fixtures allow):
     `list_extracted_candidates(interview_id=…)` narrows to one interview;
     combined interview+job and contradictory quote+interview return only
     matching / empty rows respectively.
   - Backend adapter level: `_list_candidates` with
     `interview_id`+`job_id` returns only that interview's rows;
     contradictory quote+interview returns `[]`.
   Run the new pins; confirm the leak/contradiction first.
3. GREEN:
   - `repository.py` protocol + in-memory and `sqlite_repository.py`:
     add `interview_id: str | None = None` (after `offset`) with the
     conjunctive filter before `page()`.
   - `backend.py` `_list_candidates` and `mcp_server.py` `list_candidates`:
     forward `interview_id` in the extracted branch.
4. QA: repository/review/spine + backend/MCP candidate suites;
   `ruff check` + `ruff format --check`; then
   `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
