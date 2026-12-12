# Round 29 — canonical schema registry omits seven persisted entities

## The flaw

`odi_schema()` (`packages/core/src/agentic_odi_core/schema.py`) promises
"the JSON schema for each ODI entity" and "canonical JSON schemas for
**every** ODI entity", derived from the Pydantic models so there is exactly
one definition. The hand-maintained `_SCHEMA_MODELS` registry has drifted:
it lists 27 models, while `models.py` defines 34 `BaseModel` subclasses.
Missing from the registry:

- `Conversation`, `Message` — the chat thread entities (tools, CLI and
  Studio all create/read them);
- `Observation` — stored agent facts with their own service verbs;
- `Signal` — stored store-health signals (`add_signal`/`list_signals`);
- `Brief` — the standing workspace context block (`save_brief`/`get_brief`);
- `ClaimCheck`, `ClaimSkip` — the nested provenance types on `Outcome`
  (the registry already includes other nested types: `ValueMetric`,
  `CustomerValue`, `BusinessValue`, `OutcomeAlignment`).

Verified on `origin/main` (40aa5cdd9) by enumerating `BaseModel` subclasses
defined in `models.py` against `_SCHEMA_MODELS`: exactly those seven absent,
none extra. Screened: no round 1–28 branch touched `schema.py`.

## Root cause

The registry is a second, hand-kept list of model names — precisely the
duplication the module docstring claims to avoid ("derived from the Pydantic
models so there is exactly one definition"). The models mostly arrived after
the registry was written (conversations/observations/signals/brief/claim-check
are later product stages), and nothing fails when a new model lands without
a registry entry: the existing test asserts only that a ten-name subset is
present (`test_schema_exposes_every_odi_entity` uses `<=`), so drift is
invisible by construction.

## Why it matters

`odi_schema()` backs the `get_odi_schema` MCP tool and the CLI `schema`
command — the machine-readable contract agents and connectors use to
construct valid payloads. For seven persisted entities that contract simply
does not exist: an agent cannot discover the `Conversation`/`Message`/
`Observation`/`Signal`/`Brief` shapes from the canonical source, and must
guess or omit those entities entirely. A schema registry that silently
under-reports is worse than none, because consumers trust its completeness
(the docstring invites exactly that trust).

## Decision

1. Register the seven missing models in `_SCHEMA_MODELS` (imports + entries,
   keeping the registry's existing explicit style — the public contract
   surface stays curated and reviewable, as with `TOOL_SPECS` elsewhere).
2. Replace the subset assertion in `test_schema_exposes_every_odi_entity`
   with a completeness pin: the registry keys must equal the set of
   `BaseModel` subclasses **defined in** `models.py` (enumerated from the
   module, filtered by `__module__`), so the next model added there fails
   this test until it is registered. Also pin the seven names explicitly so
   the regression is legible without reading the enumeration.

Dynamic auto-derivation of the registry from the models module was
considered and rejected: an accidental helper model in `models.py` would
leak into the public schema unreviewed, and this codebase's established
pattern for contract surfaces (tool specs, consent derivation) is explicit
registry + lockstep contract test.

## Non-goals

- No schema content changes for the 27 registered models (their generated
  JSON schemas are untouched).
- Wire-only shapes in `spine.py` (`CandidateOutcome`, `ScoreSample`,
  `BriefFigure`, `BriefDocument`) remain unregistered — they are not
  `models.py` entities and existing pins forbid them.
- No MCP/CLI surface change: `get_odi_schema` already returns
  `odi_schema()` wholesale; completeness flows through.

## Reuse

- The existing explicit `_SCHEMA_MODELS` registry pattern in `schema.py`.
- Enumeration of `BaseModel` subclasses from `agentic_odi_core.models`
  (the same module already imported for the registry entries) for the
  drift-guard test.
- Existing schema-shape pins in `test_schema.py` (Job properties,
  CandidateSolution `$defs`) as the regression base.
- No new dependency; provenance n/a.
