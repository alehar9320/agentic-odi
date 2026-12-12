# Round 120 — doctor crashes redacting a bare malformed-IPv6 URL instead of redacting it

## The flaw

`_redact_userinfo` (`apps/cli/src/agentic_odi_cli/doctor.py:111-121`) calls
`urllib.parse.urlsplit(text)` unguarded as its first step. `urlsplit` raises
`ValueError` ("Invalid IPv6 URL") for a bare string whose bracketed host is
malformed — exactly the shape a foreign listener's payload becomes when it
is stored as a check detail (`detail=str(payload)`). Verified first-hand on
`origin/main`:

```
_redact_userinfo('http://user:pass@[::1')   -> ValueError: Invalid IPv6 URL
_redact('http://user:pass@[::1')            -> ValueError propagates
Check(detail='http://user:pass@[::1').as_dict() -> ValueError propagates
_redact_userinfo('http://user:pass@[::1]/v1')  -> 'http://***@[::1]/v1'  (valid: fine)
_redact_userinfo('failed at http://user:pass@[::1 refused') -> redacted via regex (fine)
```

`_redact` runs on every summary/detail/remedy in `Check.as_dict` and on the
human render path, so one malformed detail aborts the whole doctor report —
the diagnostic tool crashing on the hostile input it exists to explain.
The sentence-embedded form survives only because `urlsplit` treats the
whole string as a path (no scheme/netloc) and falls through to the regex
redactor; the bare-URL form parses far enough to raise.

Screening: prior `doctor.py` rounds 017 (probe auth), 079 (query-secret
scrubbing — its branch adds a `urlsplit` in `_redact` that will need the
same guard at merge), 098 (`_url_port`/`_url_host` guards — different
helpers, unmerged sibling), 099 (`_get`/`_post` status gate). None guards
the `urlsplit` call inside `_redact_userinfo` (diffs checked).

## Root cause

The bare-URL fast path assumes `urlsplit` is total. It is not: malformed
bracketed hosts (and unsafe netloc characters) raise `ValueError` during
parsing, before the scheme/netloc inspection that decides between the
structured rebuild and the regex fallback. The fallback that would handle
this string correctly already exists — it is simply unreachable because the
exception fires first.

## Decision

Treat an unparseable URL as "not a bare URL" and fall through to the
existing regex redactor:

- Wrap the `urlsplit` call in `_redact_userinfo` in `try/except ValueError`,
  falling through with no structured parts when parsing fails.
- The regex `(https?://)[^/@\s]+@` then redacts the bare malformed form to
  `http://***@[::1` — credentials removed, report survives.
- Valid bare URLs, embedded URLs, and all other inputs take identical paths
  to today.

Scope note: `_url_port`/`_url_host` are likewise unguarded on main but are
Round 98's claimed seam (unmerged); Round 79's query scrubber adds its own
`urlsplit` in `_redact` and needs the same guard when it lands. This round
fixes the redaction crash only.

## Atomic steps

1. RED pins in `apps/cli/tests/test_doctor.py`: bare malformed IPv6 through
   `_redact_userinfo`, `_redact`, and `Check.as_dict` — no raise, userinfo
   redacted to `***@`; regressions for valid bare IPv6 and embedded forms.
2. Guard the `urlsplit` call in `_redact_userinfo` as above.
3. Run doctor suite + `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.
   Record the Round 79/98 merge notes in the body.

## Reuses

The function's own regex fallback — no new code path, no new dependency.
