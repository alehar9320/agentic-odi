# Round 18 design: updater downloads must stream to disk under a hard bound

**Status:** approved by the round directive (next implementable candidate;
`install.ps1` parity remains deferred — no PowerShell runtime here to
validate it). Fresh branch from `origin/main`; PRs #1448–#1468 screened.

## Screening

Round 7 (PR #1458, unmerged) fixed updater *authenticity* (`update.py`
signature verification + manifest-digest threading). Round 18 touches the
adjacent *resource* flaw in the same file's download path — distinct
mechanism, distinct tests; on rebase whichever lands second keeps both
(the threading in `maybe_auto_update`/`cli.py` is round 7's to change,
not this round's).

## The flaw

`update.py` (on `main`):

- `_default_fetch` (`:174-177`) and `_default_fetch_bytes` (`:180-183`)
  call `response.read()` with no bound and decode/hold the whole payload
  in memory. Used for the GitHub latest-release JSON (`latest_release`)
  and for `checksums.txt` + the release archive (`download`).
- `download()` (`:209-240`) then holds the entire archive in RAM
  (`payload = fetcher(...)`), `write_bytes` it, and only then hashes the
  file from disk (`verify_checksum` already streams). A hostile or
  compromised endpoint (or a MITM with a valid cert for a lookalike host
  the user configured via base URL) can stream unbounded bytes into the
  CLI's memory before any checksum runs — memory exhaustion on the
  auto-update path that runs by default every 24h.

Reproduced on `origin/main`: `_default_fetch_bytes` against a loopback
60 MB body returns all 60,000,000 bytes with no refusal possible.

Grounding for bounds (measured 2026-12-11 via the GitHub releases API):
CLI archives at 0.14.0 are 34–37 MB; `checksums.txt`/latest JSON are
kilobytes. Caps: text payloads 1 MB (≈1000× headroom), archive stream
256 MiB (≈7× the largest current CLI archive) — generous for legitimate
releases, finite for hostile ones. The archive bound is enforced
*during* transfer (counting chunks written to disk), so memory stays
O(chunk) regardless of cap.

Refutation checked: "TLS to GitHub bounds this" — round 7's threat model
already assumes release-asset compromise; a compromised release workflow
publishing a 2 GB asset would OOM every frozen install on auto-update
before signature/checksum logic (round 7) ever runs. Streaming+bounds is
the resource half of the same defence.

## Decision

1. **Bounded text reads.** `_read_bounded(response, limit, url)` helper;
   `_default_fetch` and `_default_fetch_bytes` read at most `limit + 1`
   and raise `UpdateError` naming the limit on overflow. `latest_release`
   already swallows fetch exceptions to `None`; `download`'s checksums
   fetch keeps its existing wrapping.
2. **Streaming archive download.** `download()` gains a `fetch_stream`
   seam (`Callable[[str], BinaryIO]`, default `_default_fetch_stream`
   returning the live `urlopen` response); the archive is copied to
   `dest` in 64 KiB chunks with a running total against
   `MAX_ARCHIVE_BYTES`. Overflow or fetch failure removes the partial
   dest and raises `UpdateError` (fetch failures keep today's
   `failed to fetch {asset}` wrapping). `verify_checksum(dest, expected)`
   still runs on the completed file; `download()` return shape (`Path`)
   and `perform_update` are unchanged.
3. `fetch_bytes` seam retained for the small checksums payload only
   (now internally bounded by `_default_fetch_bytes`' cap).

## Reuses

```text
Reuses: verify_checksum's chunked hashing (update.py:66-72), the existing fetch_bytes injection seam for checksums, the bounded-read pattern from rounds 5/12/14 (now in the CLI updater, stdlib-only)
Near-duplicates considered: none new — streaming copy loop is local to download()
New code and why: _read_bounded + _default_fetch_stream + streaming copy in download() — the resource bound no existing helper provides to sync urllib
Provenance: n/a — nothing copied
```

## Non-goals

- Round 7's authenticity work (signature verification, digest threading
  in `maybe_auto_update`/`cli.py`) — unmerged sibling; this round does
  not touch those call sites' hashing.
- Redirect policy for the updater fetches (urllib follows redirects to
  the same HTTPS GitHub hosts; scheme is pinned by `_require_https` on
  the initial URL — redirect hardening is a separate candidate).
- Disk-space exhaustion beyond the cap (256 MiB of junk is removable
  partial-file cleanup; quota policy is the OS's).

## Verification

Red-first tests (oversized text refused; oversized archive stream refused
with partial dest removed; happy-path streaming download verifies and
returns the archive; fetch-failure wrapping preserved), then CLI update
suites, `verify.py --changed`, and `--default` with honest reporting.
