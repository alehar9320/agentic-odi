# Round 149 — evidence fingerprint `|`-join collision silently dedupes distinct records

## The flaw

`compute_evidence_fingerprint`
(`packages/core/src/agentic_odi_core/repository.py:146-170`) hashes its
content-defining fields by joining them with `"|"`:

```python
payload = "|".join(
    [
        source_kind,
        source_name,
        name,
        content,
        url or "",
        json.dumps(raw or {}, sort_keys=True),
    ]
)
return hashlib.sha256(payload.encode("utf-8")).hexdigest()
```

Delimiter-joining variable-length fields without escaping or length
prefixes makes field boundaries unrecoverable: shifting a `|` across a
boundary yields the identical payload for two different records. Verified
first-hand on `origin/main`:

```
compute_evidence_fingerprint('manual','src','name','content|https://x','https://y',None)
== compute_evidence_fingerprint('manual','src','name','content','https://x|https://y',None)
  -> True (identical fingerprint for distinct records)
```

The consumer is the evidence dedupe in `ODIService.add_evidence`
(`services.py:1497-1506`): on a fingerprint hit it returns the existing
record without appending. A second, distinct evidence record whose fields
align across a `|` boundary is therefore silently dropped and the first
record returned as if stored. Connector-supplied names/content routinely
contain `|` (markdown tables, log lines), and a hostile connector can
pre-poison dedupe for a later legitimate record by crafting the colliding
partner first. Data loss on ingest, with no error anywhere.

Screening: token `compute_evidence_fingerprint` appears in no round-branch
diff touching `repository.py` (the two broad-grep hits, R021/R024, carry the
token only in files outside this function; precise per-file grep is clean).
No prior round changed this encoding. The sibling
`compute_promotion_fingerprint` (line 191) already joins with `\x1f` —
this function was simply missed.

## Root cause

Ambiguous encoding: joining variable-length fields with a separator that
can itself occur inside the fields makes the encoding non-injective.
`a|b` as (content=`a|b`) and (content=`a`, url=`b`) are the same payload
string, so any hash of the joined string collides by construction — no
hash strength downstream can recover the lost boundaries.

## Decision

Encode the tuple unambiguously before hashing, mirroring the promotion
fingerprint's intent with a self-delimiting serialization:

```python
payload = json.dumps(
    [source_kind, source_name, name, content, url or "", raw or {}],
    sort_keys=True,
    separators=(",", ":"),
)
return hashlib.sha256(payload.encode("utf-8")).hexdigest()
```

- JSON array encoding preserves every boundary: distinct field tuples
  cannot collide short of a SHA-256 collision.
- Existing equivalences are preserved: `url=None` ≡ `url=""` and
  `raw=None` ≡ `raw={}` (the `or ""` / `or {}` normalizations stay), and
  `raw` key order remains irrelevant via `sort_keys`.
- **No migration is needed:** evidence fingerprints are recomputed from
  record fields on both sides — `get_evidence_by_fingerprint` in both
  repositories computes `compute_evidence_fingerprint(...)` per stored
  record at lookup time, and no fingerprint column is persisted on
  `Evidence`. Changing the encoding changes every fingerprint value but
  keeps insert-time and lookup-time computations identical to each other.
- Out of scope, deliberately: the *signal* fingerprint in
  `services.py:527` also uses `"|".join(fact)`, but signal fingerprints
  are **stored** on persisted `Signal` records (its docstring at :522
  pins stability precisely so stored signals keep deduping), so changing
  that encoding would need a migration story. It is a separate flaw for a
  separate round, not a silent rider here.

## Atomic steps

1. RED pins: the boundary-shifted pair above hashes distinctly; identical
   records still dedupe (existing `test_add_evidence_deduplicates_by_fingerprint`
   and proposals dedupe pins stay green); `url=None`/`""` and
   `raw=None`/`{}` equivalences hold. Confirm collision first.
2. GREEN in `repository.py` `compute_evidence_fingerprint`: JSON-tuple
   payload per the decision above. No consumer changes.
3. Run repository/service/proposals suites + `ruff check`/`ruff format`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The promotion fingerprint's boundary-safe-join intent, upgraded to a
self-delimiting JSON encoding, and the existing `or ""`/`or {}` field
normalizations. No new dependency (`json`/`hashlib` already imported).
