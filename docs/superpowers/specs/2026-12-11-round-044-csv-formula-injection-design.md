# Round 44 — CSV export passes spreadsheet formulas through unescaped (formula injection)

## The flaw

The Studio records lens exports to `records.csv`
(`apps/studio/src/lib/records.ts`, downloaded via `RecordsPanel.tsx:50`).
Its sole serializer, `csvField` (lines 235–238), implements RFC 4180
quoting only:

```ts
function csvField(value: string | undefined): string {
  const cell = value ?? "";
  return /[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
}
```

Cells beginning with `=`, `+`, `-`, `@`, tab, or carriage return are
emitted verbatim. Spreadsheet applications interpret a leading `=` (and
the `+`/`-`/`@` spellings, plus DDE payloads like `=cmd|'/C calc'!A0`)
as a formula/command when the file is opened — classic CSV/formula
injection. The exported cells are stored strings from records whose text
is substantially uncontrolled: job names, outcome statements, evidence
`source_name`/`name`/content samples arriving via connectors and imports.
Verified by execution (scout esbuild bundle of the real module): cells
`=cmd|…`, `@SUM(…)`, `+evil`, `-2+3…` all pass through `toCsv` unescaped
into `records.csv`.

Screened: no round 1–43 branch touched `records.ts` (round 39/42 touched
the website builder, a different export path; rounds 34/37 touched BFF
store/memory, not CSV serialization).

## Root cause

RFC 4180 quoting answers "how do I embed this text in CSV syntax" — it
says nothing about "how do I stop a spreadsheet from executing this text
as a formula". The export serializer was written to the RFC contract
only, so a cell that is perfectly valid CSV is simultaneously a valid
spreadsheet formula. The two contracts (transport encoding vs downstream
interpretation) were conflated, and only one was implemented.

## Why it matters

The export's entire purpose is to be opened in a spreadsheet by the
person (or their finance/ops colleague) who clicked download. A crafted
or merely unlucky record name (`=cmd|…` from a connector-imported
evidence label) turns that routine open into command execution/DDE or
data exfiltration via formula (`=IMPORTXML(...)`-style exfil in cloud
sheets). The attacker needs no access to the victim beyond getting one
record title into their workspace — connector-imported text is exactly
that channel.

## Decision

Neutralize formula-leading cells in `csvField` (OWASP CSV-injection
guidance), at the single serializer every exported cell already flows
through:

- If the cell's first character is one of `=`, `+`, `-`, `@`, tab, or
  carriage return, prefix it with a single quote (`'`). Spreadsheets
  display the leading apostrophe as a text marker and do not evaluate
  the cell; the visible content is otherwise byte-identical.
- RFC 4180 quoting then applies as today (a guarded cell containing
  quotes/commas/newlines is still wrapped and quote-doubled, with the
  `'` inside the quotes).
- Plain values, ids, numbers-as-labels (`—,8,—,12.5,…` existing pins),
  and section labels are untouched. A legitimately negative numeric
  string (`-2`) becomes `'-2` (displayed as text) — the standard,
  accepted tradeoff of the OWASP rule; the lens's own numeric cells are
  non-negative labels/scores, so no current export content changes
  meaning.

One site, `csvField`, covers header, section labels, and every row cell
(all already routed through it in `toCsv`).

## Non-goals

- No change to CSV shape (columns, sections, CRLF joins, no trailing
  break) or to `buildRecords` lens logic.
- No sanitization of stored record text itself (the lens must keep
  showing the real strings; neutralization is an export-boundary concern).
- No defense for post-export spreadsheet-side settings (e.g. disabling
  DDE at the application level) — out of this codebase's control.

## Reuse

- `csvField` as the single serialization choke point `toCsv` already
  routes every cell through — one guard covers all current and future
  exported fields.
- OWASP CSV Injection cheat-sheet leading-character rule
  (`=`, `+`, `-`, `@`, tab, CR → `'` prefix) as the named standard,
  replacing ad-hoc per-character handling.
- Existing `toCsv` pins in `records.test.ts` (quoting, quote-doubling,
  newline-in-field, short rows) as the regression base.
- No new dependency; provenance: OWASP guidance, implemented in place.
