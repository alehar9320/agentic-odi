# Round 148 — package `__all__` is broken: star-import crashes, advertised names unimportable

## The flaw

`packages/core/src/agentic_odi_core/__init__.py`'s `__all__` (258 entries,
251 unique) lies about the public API in three ways, verified first-hand
on `origin/main`:

```
from agentic_odi_core import *          -> AttributeError: module 'agentic_odi_core' has no attribute 'Objective'
from agentic_odi_core import compute_traceability_report
                                        -> ImportError: cannot import name 'compute_traceability_report'
__all__ duplicates: CandidateStatus x3, CandidateNotFoundError x2,
  OutcomeCandidate x2, RelationshipType x2, Objective x2, OnDeviceLLMEngine x2
phantom (listed, not attributes): Objective, OnDeviceLLMEngine,
  compute_traceability_report, normalize_objective, objective_key,
  objectives_from_v2mom
```

`OnDeviceLLMEngine` is a deleted engine left behind as two phantom
`__all__` entries (the symbol exists nowhere in `packages/` or `apps/`);
the five traceability names are listed but were never imported into the
package namespace (they all exist in `traceability.py`:
`Objective:69`, `normalize_objective:46`, `objective_key:58`,
`objectives_from_v2mom:146`, `compute_traceability_report:168`), so the
documented public names are unimportable from the root package. Any
downstream `import *` or root-import of an advertised name crashes;
internal code survives only because it imports via submodules. Star-import
is a crash on *valid* input — the emptiest possible program using the
package as documented.

Screening: `__init__.py` appears in zero of 147 prior round branches'
diffs (diff-screened). No prior round touched the export list.

## Root cause

Merge artifacts in a hand-maintained export list: the on-device engine was
deleted leaving its `__all__` entries (twice), the traceability export
block was added to `__all__` without the corresponding imports, and
repeated merges appended duplicate entries nobody deduped. Nothing in the
test suite ever resolved `__all__` against the namespace, so the contract
drifted unchecked.

## Decision

Make `__all__` truthful and keep it that way:

- Import the five traceability names from `.traceability` into the package
  namespace (they are real, documented public API — R111's dedupe work
  lives there), in the same import style as neighboring submodule imports.
- Delete both phantom `OnDeviceLLMEngine` entries.
- Dedupe `__all__` preserving first occurrence (order is otherwise
  untouched; no name is added or removed beyond the phantom deletions and
  the now-imported traceability names resolving).
- Pin the contract with a test every future edit must pass: `__all__` has
  no duplicates and every listed name resolves as a package attribute
  (which also makes `from agentic_odi_core import *` succeed).

## Atomic steps

1. RED pin: `__all__` resolves uniquely — no duplicates, every name is a
   package attribute, star-import succeeds. Confirm `AttributeError` on
   `Objective` first.
2. GREEN in `__init__.py`: import the five traceability names, delete both
   `OnDeviceLLMEngine` entries, dedupe `__all__` keeping first occurrences.
3. Run the pin's suite + core import-adjacent suites +
   `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The existing submodule-import style in `__init__.py` and the traceability
module's already-public names. No new API surface — the names were always
advertised; they simply become importable as documented.
