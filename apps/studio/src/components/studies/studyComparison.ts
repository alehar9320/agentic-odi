import type { Outcome } from "../../types";

/**
 * Pure pairing logic for the two-wave study comparison (#1150).
 *
 * Two waves of the same study (same `job_id` and `name`) are placed side by
 * side. An outcome pairs across the waves only when its `statement` text is
 * exactly equal and appears exactly once in each wave; a statement that appears
 * more than once in either wave is shown as unmatched rather than guessed into
 * a pair. Every score is the value the record already holds — a missing score
 * is an explicit `null`, never a zero — and nothing here recomputes a score,
 * ranks an improvement, or picks a baseline.
 */

/** One outcome reduced to the fields a comparison shows. A missing score is an
 * explicit `null`, never a zero. */
export interface WaveOutcome {
  statement: string;
  importance: number | null;
  satisfaction: number | null;
  opportunity: number | null;
}

export interface MatchedRow {
  statement: string;
  left: WaveOutcome;
  right: WaveOutcome;
}

export interface DuplicateRow {
  statement: string;
  left: WaveOutcome[];
  right: WaveOutcome[];
}

export interface WaveComparison {
  /** Statements that appear exactly once in each wave: a real, exact pair. */
  matched: MatchedRow[];
  /** Rows present only in the first wave. */
  leftOnly: WaveOutcome[];
  /** Rows present only in the second wave. */
  rightOnly: WaveOutcome[];
  /** Statements that appear more than once in either wave; never paired. */
  duplicates: DuplicateRow[];
}

/** Reduce a stored outcome to the comparison's row shape. A row with no
 * statement text cannot be paired and keeps an empty statement. */
function toWaveOutcome(outcome: Outcome): WaveOutcome {
  return {
    statement: outcome.statement ?? "",
    importance: outcome.importance ?? null,
    satisfaction: outcome.satisfaction ?? null,
    opportunity: outcome.opportunity_score ?? null,
  };
}

function groupByStatement(rows: WaveOutcome[]): Map<string, WaveOutcome[]> {
  const groups = new Map<string, WaveOutcome[]>();
  for (const row of rows) {
    const existing = groups.get(row.statement);
    if (existing) {
      existing.push(row);
    } else {
      groups.set(row.statement, [row]);
    }
  }
  return groups;
}

function byStatement(a: { statement: string }, b: { statement: string }): number {
  return a.statement.localeCompare(b.statement);
}

/**
 * Pair two waves' outcomes by exact, unique statement equality.
 *
 * - A statement that appears exactly once in each wave is a matched pair.
 * - A statement that appears more than once in either wave is a duplicate and
 *   is never paired.
 * - A statement present in only one wave is reported on that side.
 * - A row with no statement text is reported as unmatched on its own side.
 */
export function buildWaveComparison(leftOutcomes: Outcome[], rightOutcomes: Outcome[]): WaveComparison {
  const leftRows = leftOutcomes.map(toWaveOutcome);
  const rightRows = rightOutcomes.map(toWaveOutcome);

  const leftGroups = groupByStatement(leftRows.filter((row) => row.statement !== ""));
  const rightGroups = groupByStatement(rightRows.filter((row) => row.statement !== ""));

  const matched: MatchedRow[] = [];
  const leftOnly: WaveOutcome[] = leftRows.filter((row) => row.statement === "");
  const rightOnly: WaveOutcome[] = rightRows.filter((row) => row.statement === "");
  const duplicates: DuplicateRow[] = [];

  const statements = new Set<string>([...leftGroups.keys(), ...rightGroups.keys()]);
  for (const statement of statements) {
    const left = leftGroups.get(statement) ?? [];
    const right = rightGroups.get(statement) ?? [];
    if (left.length > 1 || right.length > 1) {
      duplicates.push({ statement, left, right });
    } else if (left.length === 1 && right.length === 1) {
      matched.push({ statement, left: left[0], right: right[0] });
    } else if (left.length === 1) {
      leftOnly.push(left[0]);
    } else if (right.length === 1) {
      rightOnly.push(right[0]);
    }
  }

  matched.sort(byStatement);
  leftOnly.sort(byStatement);
  rightOnly.sort(byStatement);
  duplicates.sort(byStatement);
  return { matched, leftOnly, rightOnly, duplicates };
}