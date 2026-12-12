# Round 91 — Connector preset validation crashes on wrong-typed fields instead of reporting bad keys

## The flaw

`validate_connector_config` (`packages/connectors/src/agentic_odi_connectors/__init__.py:63-85`)
assumes dict-shaped values throughout. Verified first-hand on
`origin/main`:

```
{'kind': ['rest'], 'health_url': 'https://x', 'ingest_endpoint': 'y'}
  -> TypeError: cannot use 'list' as a set element (unhashable type: 'list')
{'kind': 'rest', 'health_url': 123, 'ingest_endpoint': 'y'}
  -> AttributeError: 'int' object has no attribute 'startswith'
{'kind': 'rest', 'health_url': 'HTTP://x', 'ingest_endpoint': 'y'}
  -> ConfigurationError: health_url   (valid uppercase scheme rejected)
```

The validator runs at import time (`_load_and_validate_presets`, line 122)
over user-edited `connectors.json`. Its contract — collect bad keys, raise
`ConfigurationError`, exit 1 with a warning — is bypassed by raw
`TypeError`/`AttributeError` tracebacks for exactly the malformed-config
inputs it exists to explain. A preset that isn't a dict crashes the
reporting loop itself (`preset.get("name", …)` at line 116) after being
rejected. And case-sensitive scheme checking rejects valid `HTTP://`
URLs.

## Root cause

Validation was written against the happy-path types (dict of strings):
membership tests (`in KNOWN_KINDS` set) require hashable values,
`startswith` requires `str`, and `preset.get` requires a dict — none
guarded. The error taxonomy (`ConfigurationError` with bad-key list)
exists precisely for these inputs but is only reached when types happen
to cooperate.

## Decision

Type-guard every check in `validate_connector_config`, preserving the
bad-key contract:

- Non-dict config → `ConfigurationError` listing all required keys.
- `kind` must be a `str` present in `KNOWN_KINDS`; wrong types count as
  bad `kind` (no set-membership on unhashables).
- `health_url` must be a `str` whose lowercased form starts with
  `http://`/`https://` (schemes are case-insensitive); wrong types count
  as bad `health_url`.
- `_load_and_validate_presets` reporting uses `preset.get` only for dict
  presets (`"unnamed"` otherwise), so a rejected non-dict preset still
  exits 1 with a warning instead of crashing the reporter.

Dict-of-strings behavior (valid presets pass; missing/empty/unknown
values list the same bad keys) is unchanged.

## Non-goals

- No new validation rules (URL reachability, endpoint shape) beyond
  types/scheme already intended.
- No change to import-time exit behavior for invalid configs (still
  exit 1, now always via the warning path).

## Reuse

- Existing `ConfigurationError(bad_keys)` contract and import-time loader.
- Existing preset-validation tests extended with wrong-type pins.
- Screened rounds 1–90 by diff: preset/env validation rounds (41) touched
  expansion, not config shape validation.
