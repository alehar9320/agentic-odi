# Round 154 — survey import encoding: BOM breaks the first column, CP1252 crashes

## Flaw

`odi survey import <csv>` reads the responses file in
`_read_rows` in `apps/cli/src/agentic_odi_cli/survey.py` with
`open(path, newline="", encoding="utf-8")` and catches only `OSError`.

Verified first-hand against `origin/main`:

- A UTF-8 BOM (the default for many spreadsheet CSV exports) leaves
  `\ufeff` attached to the first header name (`'\ufeffrespondent_id'`), so
  every row's first column is keyed under a name no consumer recognises and
  the import reports the rows invalid instead of landing them.
- A CP1252-encoded file (e.g. `café` as byte `0xe9`) raises an uncaught
  `UnicodeDecodeError` traceback instead of the CLI's user-facing
  `cannot read …` refusal.

## Root cause

The reader assumes strict, BOM-free UTF-8 — the one encoding spreadsheets
routinely do not produce — and its error handling covers I/O failures but not
decode failures, so both common spreadsheet encodings fail in the worst way:
silently (BOM) or with a traceback (CP1252).

## Fix

At the single read seam in `_read_rows`:

1. Open with `encoding="utf-8-sig"` so a leading BOM is consumed and a
   BOM-free UTF-8 file reads identically to today.
2. Catch `UnicodeDecodeError` alongside `OSError` and raise the same
   `typer.BadParameter` refusal, naming the expected encoding so the person
   can re-save the file as UTF-8.

`errors="replace"` is deliberately not used: survey rows carry respondent and
outcome references where a silently replaced byte would corrupt data instead
of refusing. No core parsing changes; the interview-transcript import has the
same shape and is handled as its own round.

## Verification

- Pins in `apps/cli/tests/test_trust_cli.py`: a BOM-prefixed responses CSV
  imports successfully; a CP1252-encoded file exits non-zero with a clean
  `cannot read` message and no traceback.
- `uv run python scripts/verify.py --changed`.

## Reuse

Reuse rung: existing pattern. The user-facing refusal shape mirrors
`evidence.py::_read_file_text` ("Never a traceback"); `utf-8-sig` is the
standard codec for this. No new helper or file.
