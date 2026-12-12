# Round 86 — Loopback-host misclassification: trailing-dot, shorthand-IP, and `*.localhost` names read as remote

## The flaw

`is_loopback_base` (`apps/studio-api/.../studio/sharing.py:117-121`)
exact-matches the hostname against `{"127.0.0.1", "localhost", "::1"}`:

```python
host = (urlparse(url).hostname or "").lower()
return host in {"127.0.0.1", "localhost", "::1"}
```

Hosts that resolvers and browsers treat as this-machine loopback fall
through as remote. Reproduced first-hand on `origin/main`:

```
http://localhost.:8000    -> False   (trailing-dot FQDN root)
http://127.1:8000        -> False   (inet_aton shorthand for 127.0.0.1)
http://foo.localhost:8000 -> False  (*.localhost is loopback per RFC 6761)
http://[::1]:8000        -> True
http://localhost:8000    -> True
```

Consumers: the shareable flag on minted share links (a loopback base
misread as remote marks the link shareable — minting a link that can only
ever reach the recipient's own loopback, presented as if it worked), and
the MCP token origin scope (Round 74 route reuses this predicate: a
`127.1` MCP URL would be denied the sidecar token and fail auth against
the local server it actually names).

## Root cause

String-set membership where host canonicalization was required. DNS and
IP-literal spellings have many equivalent forms; an exact-match allowlist
classifies spellings, not machines.

## Decision

Canonicalize before classifying:

- Lowercase and strip trailing dot(s) from the hostname
  (`localhost.` ≡ `localhost`).
- `localhost` and any `*.localhost` name are loopback (RFC 6761).
- IP literals: `ipaddress.ip_address(host).is_loopback` for canonical
  forms (covers `127.0.0.1`, `::1`, whole `127.0.0.0/8`).
- Resolver shorthand IPv4 (`127.1`, `2130706433`, hex/octal parts) via
  `socket.inet_aton` → 4 bytes → `ip_address(...).is_loopback`, so every
  spelling that connects to loopback classifies as loopback; anything
  unparseable is not loopback (safe direction for a security predicate).

## Non-goals

- No DNS resolution of arbitrary names (no lookups; classification is
  purely syntactic — remote names that happen to resolve locally in
  exotic resolver configs stay remote-classified, the safe side for
  shareability and the fail-closed side for token scope).
- No change to `public_base_url` env handling beyond the predicate.

## Reuse

- Stdlib `ipaddress` + `socket.inet_aton` (no new dependency).
- Round 74's MCP token loopback gate consumes this same predicate, so
  the fix aligns both consumers at merge.
- Screened rounds 1–85 by diff: sharing predicate untouched (Round 37
  touched share deletion on forget — distinct site).
