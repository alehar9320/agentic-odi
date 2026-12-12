# Round 123 — transcript cue timing: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-123-transcript-cue-timing-design.md`

Reuses: the existing line-naming `TranscriptFormatError` signal and shared
cue parser. No new error type, no new dependency.

## Steps

1. Branch `opencode/2026-12-11-round-123` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `packages/core/tests/test_transcript.py` —
   - Two-field VTT `01:02.500 --> 01:05.000` with `<v Ana>` → speaker Ana,
     start 62500, end 65000.
   - Two-field SRT `01:02,500 --> 01:05,000` → start 62500, end 65000.
   - Three-field impossible clock `00:99:99.999` → `TranscriptFormatError`
     naming the cue line.
   - Bad seconds `00:01:75,000` (SRT) → `TranscriptFormatError`.
   - Two-field `90:00.000 --> 90:01.500` accepted (5400000 / 5401500).
   - `detect_format` on a two-field comma cue → `"srt"`.
   Run the new pins; confirm valid two-field cues are refused and impossible
   clocks accepted first.
3. GREEN in `transcript.py`: make hours optional in `_CUE_TIME` and in
   `detect_format`'s SRT pattern; teach `_time_to_ms` the 2-component form;
   add the clock-range check (seconds < 60 always; minutes < 60 when hours
   present) to `_check_cue_timing`, reusing the existing error/line signal.
4. QA: transcript suite; `ruff check` + `ruff format --check`; then
   `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
