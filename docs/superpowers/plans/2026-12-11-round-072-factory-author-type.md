# Round 72 (factory author type) Implementation Plan

**Goal:** Factory queue passes real `author.type` to provenance classification at both sites.

**Spec:** `docs/superpowers/specs/2026-12-11-round-072-factory-author-type-design.md`

## Global Constraints
- Screened rounds 1–71 (round 65 provenance tokens distinct site; scout one-sided advisory screened out per spec ruling).
- TDD: RED pins first (Bot author → 👤 human today at both sites).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `tests/scripts/test_factory_queue.py`: velocity Bot author → 🤖 agent vendor; velocity missing-type dependabot[bot] login still agent; build_factory_queue vendor for Bot-typed author with human-looking login → 🤖 agent.
- [ ] Run RED: `uv run pytest tests/scripts/test_factory_queue.py -q`.
- [ ] GREEN in `scripts/factory_queue.py`: `PRCandidate.author_type` default "User"; parse from author.type; rank + velocity pass through.
- [ ] Run GREEN (factory + provenance/labels suites); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
