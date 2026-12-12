# Round 86 (loopback canonicalization) Implementation Plan

**Goal:** `is_loopback_base` classifies every loopback spelling as loopback.

**Spec:** `docs/superpowers/specs/2026-12-11-round-086-loopback-canonicalization-design.md`

## Global Constraints
- Screened rounds 1–85 by diff (round 37 share deletion distinct site; round 74 consumes this predicate).
- TDD: RED pins first (localhost./127.1/foo.localhost → False today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `apps/studio-api/tests/test_studio_sharing.py`: loopback spellings (trailing dot, 127.1, 127.0.0.2, foo.localhost, [::1]) → True; remote (example.com, 192.168.1.5, localhost.evil.com, notlocalhost) → False.
- [ ] Run RED: `uv run pytest apps/studio-api/tests/test_studio_sharing.py -q -k loopback`.
- [ ] GREEN in `sharing.py`: canonicalize (strip trailing dot, localhost/*.localhost, ipaddress + inet_aton shorthand fallback).
- [ ] Run GREEN (sharing suite); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
