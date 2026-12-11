# Round 19 (replay drop visibility) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A replayed `*_UPDATED` event that fails validation is dropped exactly as today (entity unchanged, replay continues) but now emits one WARNING naming model + entity id + failure locations/types — never the rejected values.

**Architecture:** Add a module logger to `sqlite_repository.py` and log inside `_merge_updates`' existing `except ValidationError` branch, extracting `(loc, type)` pairs from `exc.errors()` so payload values never reach the log.

**Tech Stack:** Python 3.10+ stdlib `logging`, pytest `caplog`, SQLite event store fixtures already in `test_sqlite_repository.py`.

**Spec:** `docs/superpowers/specs/2026-12-11-round-019-replay-drop-visibility-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–18 hunks — touch none (round 2's `services.py` ordering stays as-is).
- Reuse ladder: stdlib logging only; no new API surface. Provenance: n/a.
- TDD: log-assertion test watched failing first (no warning emitted today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- Corrupt update (invalid field value) replayed: entity state unchanged (drop semantics preserved), one WARNING logged naming model + entity id.
- Rejected payload values (e.g. the invalid `999.0`, or statement text in an invalid update) never appear in the log line.
- Valid updates still apply during the same replay (loop continues past the drop).
- Live (non-replay) invalid updates still return `None` from their handlers — unchanged, out of scope.
- A store written by a newer build (foreign field values) opens and replays all valid events; only the un-appliable ones log.

---

### Task 1: Log dropped replay merges

**Files:**
- Modify: `packages/core/src/agentic_odi_core/sqlite_repository.py` (module logger; `_merge_updates` except branch `:458-468`)
- Test: `packages/core/tests/test_sqlite_repository.py`

**Interfaces:**
- Consumes: `ValidationError.errors()` (loc/type only), existing `_apply_event` dispatch (unchanged).
- Produces: unchanged `_merge_updates(entities, payload, model)` signature and drop semantics; one WARNING per drop via `logging.getLogger(__name__)`.

- [ ] **Step 1: Write the failing tests**

```python
def test_replay_logs_and_drops_an_unappliable_update(tmp_path, caplog) -> None:
    path = tmp_path / "odi.db"
    repo = SQLiteRepository(path)
    outcome = repo.add_outcome(Outcome(...valid...))
    repo.store.append("OUTCOME_UPDATED", {"id": outcome.id, "updates": {"importance": 999.0, "statement": "secrets-MAYBE-LEAK"}}, workspace_id="local", device_id="local")

    with caplog.at_level(logging.WARNING, logger="agentic_odi_core.sqlite_repository"):
        reopened = SQLiteRepository(path)

    assert reopened.get_outcome(outcome.id).importance == outcome.importance  # dropped
    assert "999" not in caplog.text and "secrets-MAYBE-LEAK" not in caplog.text
    assert outcome.id in caplog.text and "Outcome" in caplog.text
```

Plus: a valid update appended after the corrupt one still applies on
replay (loop continuation pin). Match the file's existing fixture style
for building repos/outcomes (read the top of the test file first).

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest packages/core/tests/test_sqlite_repository.py -q`
Expected: FAIL — no warning is emitted today (silent drop reproduced live).

- [ ] **Step 3: Implement**

Add `import logging` + `log = logging.getLogger(__name__)` beside the
module imports; in `_merge_updates`:

```python
        except ValidationError as exc:
            failures = ", ".join(
                f"{'.'.join(str(part) for part in err['loc'])}: {err['type']}"
                for err in exc.errors()
            )
            log.warning(
                "dropping unappliable %s update for %s (%s)",
                model.__name__,
                p.get("id"),
                failures or "validation failed",
            )
```

Values are never interpolated. Semantics otherwise identical.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest packages/core/tests/test_sqlite_repository.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/agentic_odi_core/sqlite_repository.py packages/core/tests/test_sqlite_repository.py
git commit -m "fix(core): log replay updates that cannot be applied instead of dropping them silently"
```

### Task 2: Verify and PR

**Files:**
- Modify: none planned. No user-facing docs claim replay behaviour beyond the store's existence (grep `docs/` for replay/merge mentions first; update only if a claim becomes false — it does not).

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`
Expected: PASS; then `uv run python scripts/verify.py --default`
(clear `.mypy_cache` first if spurious errors appear) and report actual
outcomes.

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main --head-ref origin/opencode/2026-12-11-round-019`; check `body-truth`; update the draft PR from the plan commit; name the ps1 deferral with its reason.
