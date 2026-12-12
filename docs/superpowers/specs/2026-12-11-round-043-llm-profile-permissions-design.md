# Round 43 — `llm_profile.json` (holds the provider API key) written world-readable by both writers

## The flaw

`llm_profile.json` stores the LLM provider `api_key` in plaintext
(`profile.py` CLI `save_llm_profile`; `probes.py` Studio `save_profile`
write the same shared file). Both writers, verified first-hand on
`origin/main` (40aa5cdd9) under a temp `XDG_CONFIG_HOME`:

- create the config directory with default mode (`0o755`);
- write via a **predictable** sibling temp (`<name>.tmp`, shared by both
  writers — concurrent CLI/sidecar saves collide on one tmp path);
- never `chmod`, so the replaced file lands at default `0o644`.

Reproduction: `save_llm_profile(LLMProfile(api_key="sk-secret-123"))`
produces the profile at mode `0o644` inside a `0o755` directory, readable
by every local user/process on a multi-user machine (CWE-276). The
`probes.save_profile` writer produces the same `0o644` on the same file.

Screened: no round 1–42 branch touched either writer (round 9 fixed the
*response echo* of the key in `POST /api/config`, a distinct site; this is
at-rest permissions).

## Root cause

Both writers hand-roll "tempfile + os.replace" atomicity without the
permission half of the codebase's own secret-handling pattern. The secret
store (`studio/secrets.py`) already solves exactly this file class —
unique `mkstemp` temp in-dir, `0o600` pre-replace, `0o700` parent,
temp cleanup on failure — and settings.py mirrors the chmod discipline,
but the profile writers (written earlier / separately, in two packages)
never adopted it. Because the file is shared, fixing only one writer
regresses the moment the other saves.

## Why it matters

The profile file's entire purpose includes holding the provider API key
in plaintext (the env-var alternative is documented as not required).
At `0o644` in a `0o755` directory, any local account or compromised
low-privilege process can read the key — credential theft without ever
touching the running app. On single-user machines the exposure is lower,
but the file format's sensitivity doesn't change by machine size, and the
shared predictable temp name additionally lets concurrent writers
clobber each other mid-save.

## Decision

One shared private atomic-write helper in core, used by both writers:

1. **`agentic_odi_core.settings.write_private_json(path, payload)`**:
   create parent dir (`0o700` best-effort chmod on the directory,
   including tightening a pre-existing looser one), write JSON to a
   unique `mkstemp` temp in the same directory, flush+fsync, `chmod 0o600`
   the temp, `os.replace` over the destination, and unlink the temp on
   any failure (secret-store pattern, including its failure-cleanup
   discipline). Core `settings` is the existing home of `config_dir()`
   and is already a dependency of both writers (CLI profile delegates to
   core path resolution; probes imports `agentic_odi_core.settings`).
2. **CLI `save_llm_profile`** delegates its write to the helper (keeping
   its `created_at`/`updated_at` stamping); **Studio `save_profile`**
   delegates likewise (keeping its merge/skip-empty semantics). Both
   keep returning exactly what they return today.
3. Existing loose files are tightened on next save (replace installs the
   `0o600` temp; directory chmod applies to the existing dir too), so no
   migration step is needed.

Serialization stays `json.dump(payload)` with no trailing newline change
beyond what the helper's single implementation does uniformly for both
callers (previously profile wrote `json.dumps` text, probes `json.dump`
— byte-identical for these payloads).

## Non-goals

- No change to profile schema, merge semantics, `created_at`/`updated_at`
  behavior, or any reader (loaders already handle the file as-is).
- No encryption of the key at rest (out of scope; owner-only permissions
  are the established codebase posture for the secret store too).
- No change to other CLI baseline-file writes in `profile.py` (no
  credentials in `baseline.json`; separate concern if ever needed).

## Reuse

- `studio/secrets.py`'s `_write` pattern (unique mkstemp, pre-replace
  chmod, failure cleanup, `0o700` parent) — adopted once in core instead
  of copied twice, since both writers already depend on core settings.
- `agentic_odi_core.settings.config_dir()` as the helper's neighboring
  home (same module both writers already resolve paths through).
- Existing writer tests (`test_profile.py` round-trip, probe-cache
  config-save) as regression base; mode assertions added alongside.
- No new dependency; provenance: pattern from sibling module in this repo.
