# Round 21 (live-update validation masking) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** Invalid updates to the nine mirrored entities raise the domain `ValidationError` (values-free field detail) on both backends; missing entities still return `None` → `*NotFoundError` exactly as today.

**Architecture:** One `_validate_update(current, model, what)` helper in `repository.py` converting pydantic `ValidationError` to domain `ValidationError` with `loc: type` detail; the nine InMemory methods call it directly and the nine SQLite methods import it, replacing their `except ValidationError: return None` blocks.

**Tech Stack:** Python 3.10+, pydantic v2, pytest (both repository suites + service seam).

**Spec:** `docs/superpowers/specs/2026-12-11-round-021-live-update-validation-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–20 hunks (round 19's `_merge_updates` logging stays byte-identical).
- Reuse ladder: one helper, two callers' worth of sites; no new dependency. Provenance: n/a.
- TDD: both-backend tests watched failing first (sqlite: NotFound; memory: raw pydantic error).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- Existing entity + invalid update (both backends): domain `ValidationError`, message names the field (`importance`), never the rejected value; entity unchanged.
- Missing entity: still `None` at repo, `*NotFoundError` at service (existing pins green).
- Valid update: applies unchanged on both backends (existing pins green).
- Sites beyond the nine (job/step/outcome/…): untouched this round — they fail loudly in both backends already; parity pass is a recorded follow-up.
- Replay (`_merge_updates`, round 19): untouched.

---

### Task 1: Shared `_validate_update` helper + SQLite sites

**Files:**
- Modify: `packages/core/src/agentic_odi_core/repository.py` (helper after imports; nine InMemory call sites)
- Modify: `packages/core/src/agentic_odi_core/sqlite_repository.py` (import helper; nine try/except-return-None sites → helper calls)
- Test: `packages/core/tests/test_sqlite_repository.py`, `packages/core/tests/test_repository.py`

**Interfaces:**
- Consumes: pydantic `model_validate`, domain `ValidationError` (already imported in both modules).
- Produces: repo update methods keep `-> T | None` signatures (`None` = missing only); invalid input raises domain `ValidationError`.

- [ ] **Step 1: Write the failing tests**

Service-seam (in `test_sqlite_repository.py`, parametrized over both repos or two tests):

```python
def test_invalid_customer_outcome_update_is_a_validation_error_not_not_found(tmp_path) -> None:
    for repo in (InMemoryRepository(), SQLiteRepository(str(tmp_path / "odi.db"))):
        svc = ODIService(repo)
        _seed_customer_outcome(svc.repo)  # _customer_outcome helper already in file
        with pytest.raises(ValidationError, match="importance"):
            svc.update_customer_outcome("co-1", {"customer_value": {..., "importance": 999.0}})
        # and the stored entity is unchanged; missing id still NotFound:
        with pytest.raises(CustomerOutcomeNotFoundError):
            svc.update_customer_outcome("missing", valid_updates)
```

Repo-level pins for evidence + segment on both backends (invalid update →
domain `ValidationError`, no `999`/value leakage in message).

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest packages/core/tests/test_sqlite_repository.py packages/core/tests/test_repository.py -q`
Expected: FAIL — sqlite raises `CustomerOutcomeNotFoundError`, memory raises raw pydantic `ValidationError` (reproduced live).

- [ ] **Step 3: Implement the helper and migrate the nine pairs**

`repository.py`: add `TypeVar` bound helper (pydantic `BaseModel` import +
`ValidationError as PydanticValidationError` alias to avoid clashing with
the domain import):

```python
_ModelT = TypeVar("_ModelT", bound=BaseModel)

def _validate_update(current: dict[str, Any], model: type[_ModelT], what: str) -> _ModelT:
    try:
        return model.model_validate(current)
    except PydanticValidationError as exc:
        failures = ", ".join(
            f"{'.'.join(str(part) for part in err['loc'])}: {err['type']}"
            for err in exc.errors()
        )
        raise ValidationError(f"invalid {what} update: {failures or 'validation failed'}") from exc
```

Replace in InMemory: `new_x = x.model_validate(current)` →
`new_x = _validate_update(current, XModel, "customer outcome")` etc. (keep
assignment targets/appends identical). In SQLite: delete each
try/except-return-None, call the imported helper the same way. Import
`_validate_update` in sqlite's existing `repository` import block.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest packages/core/tests/test_sqlite_repository.py packages/core/tests/test_repository.py packages/core/tests/test_services.py -q` (adjust last filename to the actual service suite)
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/agentic_odi_core/repository.py packages/core/src/agentic_odi_core/sqlite_repository.py packages/core/tests/test_sqlite_repository.py packages/core/tests/test_repository.py
git commit -m "fix(core): invalid live updates raise validation errors on both backends"
```

### Task 2: Verify and PR

**Files:**
- Modify: none planned. No docs describe the None-on-invalid behaviour (grep first; spec is the record).

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`
Expected: PASS; then `uv run python scripts/verify.py --default`
(clear `.mypy_cache` first if spurious errors appear) and report actual
outcomes.

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main --head-ref origin/opencode/2026-12-11-round-021`; check `body-truth`; update the draft PR from the plan commit; name the remaining raw-propagation sites as the recorded follow-up.
