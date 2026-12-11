# Round 18 (updater download bounds) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Updater text fetches refuse bodies over 1 MB and the release archive streams to disk under a 256 MiB counting bound (partial file removed on overflow/failure) instead of being read whole into memory.

**Architecture:** `_read_bounded()` for the small fetches; `download()` gains a `fetch_stream` seam (default `_default_fetch_stream` returning the live response) and copies chunks to `dest` with a running total, then runs the existing chunked `verify_checksum`. `fetch_bytes` remains the checksums seam, now internally bounded.

**Tech Stack:** Python 3.10+ stdlib (`urllib`, `io`), pytest with fake fetchers/streams.

**Spec:** `docs/superpowers/specs/2026-12-11-round-018-updater-download-bounds-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–17 hunks. Overlap with PR #1458 (signature verification + digest threading in this same file): keep `download()`'s return shape (`Path`) and call sites untouched so the rebase stays mechanical.
- Reuse ladder: stdlib only; chunked hashing already exists (`verify_checksum`). Provenance: n/a.
- TDD: bound/stream tests watched failing first (oversized bodies return whole today — reproduced 60 MB).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

## Review Focus

- Archive stream exceeding `MAX_ARCHIVE_BYTES`: `UpdateError` naming the bound, partial dest removed, `current` untouched.
- Archive fetch raising mid-download (existing wrap): `failed to fetch {asset}` preserved, partial dest removed.
- Happy path: streaming download writes the archive, checksum verifies, returns dest (existing download pins stay green after fake conversion).
- Text fetch over `MAX_TEXT_BYTES` (latest-release JSON): `UpdateError` from `_default_fetch`; `latest_release` swallows to `None` as today.
- Checksums fetch over bound: wrapped as today's fetch failure or the bound message — never silently truncated into a parse.
- Non-HTTPS refusal unchanged for both fetchers.

---

### Task 1: Bounded streaming download

**Files:**
- Modify: `apps/cli/src/agentic_odi_cli/update.py` (`MAX_TEXT_BYTES`, `MAX_ARCHIVE_BYTES`, `_read_bounded`, `_default_fetch_stream`, `download()` streaming copy)
- Test: `apps/cli/tests/test_update_edges.py` (download fakes split into `fetch_bytes` checksums + `fetch_stream` archive; new bound tests), `apps/cli/tests/test_update_check.py` (`test_download_writes_and_verifies` conversion)

**Interfaces:**
- Consumes: `verify_checksum(path, expected)` (unchanged), existing `_parse_checksums`.
- Produces: `download(version, dest_dir, *, fetch_bytes=None, fetch_stream=None) -> Path` (return shape unchanged); `_default_fetch`/`_default_fetch_bytes` bounded.

- [ ] **Step 1: Write the failing tests**

```python
def test_default_fetch_refuses_an_oversized_text_body(monkeypatch) -> None:
    # fake urlopen response whose read(n) yields MAX_TEXT_BYTES + 1 bytes
    with pytest.raises(update.UpdateError, match="exceeds"):
        update._default_fetch("https://example.test/data")

def test_download_refuses_an_oversized_archive_stream(tmp_path, monkeypatch) -> None:
    # fetch_bytes serves checksums; fetch_stream yields > MAX_ARCHIVE_BYTES
    with pytest.raises(update.UpdateError, match="exceeds"):
        update.download("0.2.0", tmp_path, fetch_bytes=_checksums_only, fetch_stream=_huge_stream)
    assert not (tmp_path / _asset("0.2.0")).exists()

def test_download_streams_the_archive_and_verifies(tmp_path) -> None:
    # happy path via fetch_stream=io.BytesIO(payload): dest bytes == payload,
    # and a mid-stream failure leaves no partial dest behind
```

Convert existing download tests' fakes: checksums via `fetch_bytes`,
archive via `fetch_stream` returning `io.BytesIO(payload)`; the
archive-failure fake raises from `fetch_stream`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest apps/cli/tests/test_update_edges.py apps/cli/tests/test_update_check.py -q`
Expected: FAIL — oversized bodies return whole today (60 MB reproduced); `fetch_stream` seam does not exist.

- [ ] **Step 3: Implement**

Constants with grounding comments (text ≈ KB-scale payloads → 1 MB; CLI
archives ≈37 MB at 0.14.0 → 256 MiB). `_read_bounded(response, limit, url)`
reads `limit + 1`. `_default_fetch`/`_default_fetch_bytes` use it
(text/byte caps respectively — archive no longer goes through
`_default_fetch_bytes`). `_default_fetch_stream(url)` returns the live
`urlopen` response after `_require_https`. `download()`: after manifest
parse, stream-copy with running total; on overflow unlink partial and
raise; on fetch/copy errors unlink partial and wrap as today's
`failed to fetch {asset}` (keep the existing broad-except ordinal: this
replaces the old archive-fetch handler in place). Then
`verify_checksum` on the completed file as today.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest apps/cli/tests/test_update.py apps/cli/tests/test_update_edges.py apps/cli/tests/test_update_check.py apps/cli/tests/test_update_command.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/cli/src/agentic_odi_cli/update.py apps/cli/tests/test_update_edges.py apps/cli/tests/test_update_check.py
git commit -m "fix(cli): updater downloads stream to disk under hard bounds"
```

### Task 2: Verify and PR

**Files:**
- Modify: none planned. `docs/installation.md` updater paragraph describes verification, not download mechanics — no change needed unless it claims whole-archive reads (it does not).

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`
Expected: PASS; then `uv run python scripts/verify.py --default`
(clear `.mypy_cache` first if spurious errors appear) and report actual
outcomes.

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main --head-ref origin/opencode/2026-12-11-round-018`; check `body-truth`; update the draft PR from the plan commit; name the two caps and their grounding (measured asset sizes), and the PR #1458 sequencing note.
