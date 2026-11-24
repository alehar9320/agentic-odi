import type { CanvasData, Evidence, Job, Outcome, Step } from "../types";
import { UNSCORED_LABEL } from "./odi";

/**
 * The kinds the canvas actually carries. Thesis, Segment and Strategy are not
 * in `CanvasData`, so they are not listed here: a table cannot show what the
 * sidecar never sent.
 */
export type RecordKind = "job" | "step" | "outcome" | "evidence";

/** One stored record, flattened into the cells a table can render. */
export interface RecordRow {
  kind: RecordKind;
  /** Stable within one canvas; a record without an id still gets a row. */
  rowKey: string;
  id: string | null;
  /** The record this one belongs to, when it belongs to one. */
  parentId: string | null;
  /** Screen cells: a parent id is replaced by its label, and there is no id column. */
  cells: string[];
  /** Title for each screen cell, aligned with `cells`: the dangling parent id, or null. */
  cellTitles: (string | null)[];
  /** Every column including `Id`, for CSV export. */
  exportCells: string[];
  /** The record itself, so opening a row never re-derives it from cells. */
  record: Job | Step | Outcome | Evidence;
}

export interface RecordSection {
  kind: RecordKind;
  label: string;
  /** Screen columns: no `Id` column. */
  columns: string[];
  /** Every column including `Id`, for CSV export. */
  exportColumns: string[];
}

/** Past this many rows in one section the table says so instead of growing. */
export const MAX_ROWS = 200;

/** What the table prints. A raw record id is never visible text. */
export const SCREEN_COLUMNS: Record<RecordKind, string[]> = {
  job: ["Name", "Description"],
  step: ["Order", "Name", "Job"],
  outcome: ["Statement", "Importance", "Satisfaction", "Score", "Job"],
  evidence: ["Source", "Kind", "Type", "Name", "Outcome"],
};

/** What the CSV carries. Machine data keeps every id, byte-for-byte stable. */
export const EXPORT_COLUMNS: Record<RecordKind, string[]> = {
  job: ["Name", "Description", "Id"],
  step: ["Order", "Name", "Job", "Id"],
  outcome: ["Statement", "Importance", "Satisfaction", "Score", "Job", "Id"],
  evidence: ["Source", "Kind", "Type", "Name", "Outcome", "Id"],
};

export const RECORD_SECTIONS: RecordSection[] = [
  {
    kind: "job",
    label: "Jobs",
    columns: SCREEN_COLUMNS.job,
    exportColumns: EXPORT_COLUMNS.job,
  },
  {
    kind: "step",
    label: "Steps",
    columns: SCREEN_COLUMNS.step,
    exportColumns: EXPORT_COLUMNS.step,
  },
  {
    kind: "outcome",
    label: "Desired outcomes",
    columns: SCREEN_COLUMNS.outcome,
    exportColumns: EXPORT_COLUMNS.outcome,
  },
  {
    kind: "evidence",
    label: "Evidence",
    columns: SCREEN_COLUMNS.evidence,
    exportColumns: EXPORT_COLUMNS.evidence,
  },
];

/** A missing field says so; it never renders as `undefined`. */
export function text(value: string | number | null | undefined): string {
  if (value === null || value === undefined) {
    return "—";
  }
  const rendered = String(value).trim();
  return rendered.length > 0 ? rendered : "—";
}

/** A score is the number the sidecar returned, or the word for having none. */
export function score(value: number | null | undefined): string {
  return value === null || value === undefined ? UNSCORED_LABEL : String(value);
}

/**
 * The human title for a record of `kind` with `id`, or null when the canvas does
 * not hold it. Used to label a foreign-key cell and a drill-through chip without
 * leaking a raw id into visible text.
 */
export function recordLabel(
  canvas: CanvasData | null | undefined,
  kind: RecordKind,
  id: string,
): string | null {
  if (!canvas) {
    return null;
  }
  if (kind === "job") {
    const job = canvas.jobs.find((entry) => entry.id === id);
    return job ? job.name ?? job.id ?? null : null;
  }
  if (kind === "step") {
    const step = canvas.steps.find((entry) => entry.id === id);
    return step ? step.name ?? step.id ?? null : null;
  }
  if (kind === "outcome") {
    const outcome = canvas.outcomes.find((entry) => entry.id === id);
    return outcome ? outcome.statement ?? outcome.id ?? null : null;
  }
  return null;
}

/**
 * id → the words the store already uses for that record. A record without an id is
 * not indexed: there is nothing to look it up by.
 */
function labelIndex<T extends { id?: string }>(
  items: T[],
  name: (item: T) => string | undefined,
): Map<string, string> {
  const index = new Map<string, string>();
  for (const item of items) {
    if (item.id) {
      index.set(item.id, name(item) ?? item.id);
    }
  }
  return index;
}

/**
 * Every record the canvas holds, in section order.
 *
 * Pure, and deliberately so: the numbers on this table are the numbers the
 * store returned. The one thing this never does is recompute an opportunity
 * score from importance and satisfaction, because a table the user reads as
 * "what is stored" must not quietly disagree with the store.
 */
export function buildRecords(canvas: CanvasData | null | undefined): RecordRow[] {
  if (!canvas) {
    return [];
  }

  const rows: RecordRow[] = [];

  const jobLabels = labelIndex(canvas.jobs, (job) => job.name);
  const outcomeLabels = labelIndex(canvas.outcomes, (outcome) => outcome.statement);

  canvas.jobs.forEach((job, index) => {
    const id = job.id || null;
    const screenCells = [text(job.name), text(job.description)];
    rows.push({
      kind: "job",
      rowKey: `job:${job.id || index}`,
      id,
      parentId: null,
      cells: screenCells,
      cellTitles: [null, null],
      exportCells: [...screenCells, text(id)],
      record: job,
    });
  });

  canvas.steps.forEach((step, index) => {
    const id = step.id ?? null;
    const jobLabel = step.job_id ? jobLabels.get(step.job_id) : undefined;
    const screenCells = [text(step.order), text(step.name), jobLabel ?? "—"];
    rows.push({
      kind: "step",
      rowKey: `step:${step.id || index}`,
      id,
      parentId: step.job_id ?? null,
      cells: screenCells,
      cellTitles: [null, null, step.job_id ?? null],
      exportCells: [text(step.order), text(step.name), text(step.job_id), text(id)],
      record: step,
    });
  });

  canvas.outcomes.forEach((outcome, index) => {
    const id = outcome.id ?? null;
    const jobLabel = outcome.job_id ? jobLabels.get(outcome.job_id) : undefined;
    const screenCells = [
      text(outcome.statement),
      text(outcome.importance),
      text(outcome.satisfaction),
      score(outcome.opportunity_score),
      jobLabel ?? "—",
    ];
    rows.push({
      kind: "outcome",
      rowKey: `outcome:${outcome.id || index}`,
      id,
      parentId: outcome.job_id ?? null,
      cells: screenCells,
      cellTitles: [null, null, null, null, outcome.job_id ?? null],
      exportCells: [
        text(outcome.statement),
        text(outcome.importance),
        text(outcome.satisfaction),
        score(outcome.opportunity_score),
        text(outcome.job_id),
        text(id),
      ],
      record: outcome,
    });
  });

  (canvas.evidence ?? []).forEach((evidence, index) => {
    const id = evidence.id || null;
    const parentId = evidence.outcome_id ?? evidence.step_id ?? evidence.job_id ?? null;
    const outcomeLabel = evidence.outcome_id ? outcomeLabels.get(evidence.outcome_id) : undefined;
    const screenCells = [
      text(evidence.source_name),
      text(evidence.source_kind),
      text(evidence.item_type),
      text(evidence.name),
      outcomeLabel ?? "—",
    ];
    rows.push({
      kind: "evidence",
      rowKey: `evidence:${evidence.id || index}`,
      id,
      parentId,
      cells: screenCells,
      cellTitles: [null, null, null, null, parentId],
      exportCells: [
        text(evidence.source_name),
        text(evidence.source_kind),
        text(evidence.item_type),
        text(evidence.name),
        text(evidence.outcome_id),
        text(id),
      ],
      record: evidence,
    });
  });

  return rows;
}

/**
 * RFC 4180: a value holding a quote, a comma or a line break is wrapped in quotes, and a
 * quote inside it is doubled.
 */
function csvField(value: string | undefined): string {
  const cell = value ?? "";
  return /[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
}

/**
 * The lens, as a file the person can take to a spreadsheet.
 *
 * One header line, then every section the screen would show, each introduced by the same
 * label, in the same order — the shape of the table is the shape of the file. Cells are the
 * stored strings, so an outcome with no score exports the same label the lens prints
 * (`Not scored`), never a number.
 *
 * The screen hides ids; this file does not. It writes `exportCells`, so every id column is
 * kept byte-for-byte stable for the same input.
 *
 * Rows are exported whole rather than at the screen's `MAX_ROWS`, because the cap exists to
 * keep one render cheap and a spreadsheet is exactly where the remainder belongs.
 */
export function toCsv(rows: RecordRow[]): string {
  if (rows.length === 0) {
    return "";
  }

  const lines: string[] = [RECORD_SECTIONS[0].exportColumns.map(csvField).join(",")];
  for (const section of RECORD_SECTIONS) {
    const sectionRows = rows.filter((row) => row.kind === section.kind);
    if (sectionRows.length === 0) {
      continue;
    }
    lines.push(csvField(section.label));
    for (const row of sectionRows) {
      lines.push(
        Array.from({ length: section.exportColumns.length }, (_, index) =>
          csvField(row.exportCells[index]),
        ).join(","),
      );
    }
  }

  return lines.join("\r\n");
}

/** The field that names each kind, read from `types.ts` rather than invented here. */
const TITLE_FIELD: Record<RecordKind, "name" | "statement"> = {
  job: "name",
  step: "name",
  outcome: "statement",
  evidence: "name",
};

/**
 * What the store calls this record.
 *
 * The only words a chip may repeat: a name the browser made up would let the
 * composer claim the person is looking at something the record never said.
 */
export function recordTitle(row: RecordRow): string {
  const named = row.record as { name?: string; statement?: string };
  return text(named[TITLE_FIELD[row.kind]]);
}
