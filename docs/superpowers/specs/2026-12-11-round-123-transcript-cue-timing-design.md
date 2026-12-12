# Round 123 — valid `MM:SS.mmm` cues rejected as malformed, impossible `99:99` clocks accepted

## The flaw

Cue timing in `packages/core/src/agentic_odi_core/transcript.py` is wrong in
both directions. `_CUE_TIME` (lines 24-26) hard-requires three components
(`HH:MM:SS.mmm`), and `_time_to_ms` (lines 57-60) destructures exactly three
colon-separated parts. `_check_cue_timing` (lines 204-209) only asks whether
the regex matches — it never range-checks the components. Verified
first-hand on `origin/main`:

```
parse_transcript('WEBVTT\n\n01:02.500 --> 01:05.000\n<v Ana>Hi</v>\n', 'vtt')
  -> TranscriptFormatError line 3: malformed cue timing      (valid WebVTT)
parse_transcript('01:02,500 --> 01:05,000\nHi\n', 'srt')
  -> TranscriptFormatError line 1: malformed cue timing      (valid SRT export shape)
parse_transcript('WEBVTT\n\n00:99:99.999 --> 00:99:99.999\nHi\n', 'vtt')
  -> accepted, start_ms=end_ms=6039999                       (impossible clock)
parse_transcript('00:01:75,000 --> 00:01:80,000\nHi\n', 'srt')
  -> accepted, start_ms=135000                               (75s/80s seconds)
```

`MM:SS.mmm` (hours omitted) is spec-valid WebVTT and a common SRT/VTT export
shape; interview import — a core evidence-ingestion path — refuses such
files outright with "malformed cue timing". In the other direction,
impossible times sail through the same check and corrupt quote offsets
downstream (persisted `start_ms`/`end_ms` that no real moment maps to).

Screening: `transcript.py` is touched by zero of 122 prior round branches
(diff-screened for `_CUE_TIME`/`_time_to_ms`/`_check_cue_timing` changes —
none). No prior round changed cue-timing semantics.

## Root cause

The grammar and the semantics were conflated into one regex. `_CUE_TIME`
encodes the *shape* of a timestamp as exactly three numeric fields, so the
two-field form is unrepresentable; and because `_check_cue_timing` delegates
entirely to that regex, there is no place where component *values* (minutes
and seconds of a clock) are validated. `_time_to_ms`'s rigid 3-way split is
the same assumption baked into the converter.

## Decision

Separate shape from clock semantics:

- **Shape** (`_CUE_TIME`): hours optional — `(?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3}`
  for both endpoints. Three-field timestamps match exactly as today;
  two-field `MM:SS.mmm` now matches too. `detect_format`'s SRT pattern gets
  the same optional-hours treatment so a two-field comma cue still routes
  to `srt`.
- **Conversion** (`_time_to_ms`): accept 2- or 3-component timestamps
  (missing hours = 0). Two-field `01:02.500` → 62 500 ms.
- **Clock range** (`_check_cue_timing`): after the shape match, validate
  values — seconds must be < 60 always; minutes must be < 60 when an hours
  component is present (with hours omitted, minutes ≥ 60 is the legitimate
  long-form spelling, e.g. `90:00.000`). Violations raise the existing
  `TranscriptFormatError("malformed cue timing", line=N)` — same signal,
  same line naming, now covering impossible clocks as well as bad shapes.

Existing behavior is otherwise unchanged: three-field files parse
identically, malformed lines still name their line, and prose/markdown
paths are untouched.

## Atomic steps

1. RED pins in `packages/core/tests/test_transcript.py`: two-field VTT and
   SRT cues parse with correct ms offsets and speaker; three-field
   `00:99:99.999` and bad-seconds `00:01:75,000` raise
   `TranscriptFormatError` naming the line; two-field `90:00.000` accepted;
   `detect_format` routes a two-field comma cue to `srt`. Existing pins
   (valid VTT/SRT, malformed-shape line naming, detection) stay green.
2. Make hours optional in `_CUE_TIME` and the `detect_format` SRT pattern;
   teach `_time_to_ms` the 2-component form; add the range check to
   `_check_cue_timing`.
3. Run transcript suite + `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The existing line-naming `TranscriptFormatError` signal and the shared cue
parser — no new error type, no new dependency.
