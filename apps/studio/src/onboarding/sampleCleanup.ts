import type { CanvasData } from "../types";
import {
  SAMPLE_EVIDENCE_IDS,
  SAMPLE_JOB_ID,
  SAMPLE_OUTCOME_IDS,
  SAMPLE_STEP_ID,
} from "../lib/sampleLoop";

/**
 * Removing the sample brief and starter references.
 *
 * The plan is built from the fixed sample/starter ids only, so a record a person made
 * can never be matched. Children are removed before parents.
 */

export type SampleRecordKind = "evidence" | "outcome" | "step" | "job";

export interface SampleRecord {
  kind: SampleRecordKind;
  id: string;
}

export interface SampleCleanupActions {
  deleteEvidence: (evidenceId: string) => Promise<void>;
  deleteOutcome: (outcomeId: string) => Promise<void>;
  deleteStep: (stepId: string) => Promise<void>;
  deleteJob: (jobId: string) => Promise<void>;
}

const SAMPLE_IDS: Record<SampleRecordKind, Set<string>> = {
  evidence: new Set<string>(SAMPLE_EVIDENCE_IDS),
  outcome: new Set<string>(SAMPLE_OUTCOME_IDS),
  step: new Set<string>([SAMPLE_STEP_ID]),
  job: new Set<string>([SAMPLE_JOB_ID]),
};

const KIND_ORDER: SampleRecordKind[] = ["evidence", "outcome", "step", "job"];

/** True when an id belongs to the tour's sample brief, never to a person's. */
export function isSampleId(kind: SampleRecordKind, id: string): boolean {
  return SAMPLE_IDS[kind].has(id);
}

/** True when an id names a starter record — either the tour's `SAMPLE-*`
 * records or a starter reference's `REF-<slug>-*` records. A record a person
 * made (e.g. `JOB-1`, `O-1`) can never match. */
export function isStarterRecordId(id: string): boolean {
  return id.startsWith("SAMPLE-") || id.startsWith("REF-");
}

/**
 * Starter jobs/steps holding any non-starter child in the canvas. Deleting
 * a parent cascades server-side onto its children, so any starter job/step
 * with foreign records under it (directly or through a starter step) must
 * stay standing while starter leaf records are removed.
 */
function blockedStarterParents(canvas: CanvasData): {
  jobs: Set<string>;
  steps: Set<string>;
} {
  const jobs = new Set<string>();
  const steps = new Set<string>();
  for (const step of canvas.steps ?? []) {
    if (!step.id || !isStarterRecordId(step.id)) {
      if (step.job_id) {
        jobs.add(step.job_id);
      }
    }
  }
  const blockLeafParents = (
    items:
      | Array<{ id?: string; job_id?: string | null; step_id?: string | null }>
      | undefined,
  ) => {
    for (const item of items ?? []) {
      if (item.id && isStarterRecordId(item.id)) {
        continue;
      }
      if (item.job_id) {
        jobs.add(item.job_id);
      }
      if (item.step_id) {
        steps.add(item.step_id);
      }
    }
  };
  blockLeafParents(canvas.outcomes);
  blockLeafParents(canvas.evidence);
  for (const step of canvas.steps ?? []) {
    if (step.id && steps.has(step.id) && step.job_id) {
      jobs.add(step.job_id);
    }
  }
  return { jobs, steps };
}

/** The starter records a canvas holds — both `SAMPLE-*` tour records and
 * `REF-<slug>-*` starter-reference records. Anything else is left alone,
 * including any starter job or step holding a foreign child. */
export function starterRecordsIn(canvas: CanvasData | null | undefined): SampleRecord[] {
  if (!canvas) {
    return [];
  }
  const records: SampleRecord[] = [];
  const collect = (
    kind: SampleRecordKind,
    items: Array<{ id?: string }> | undefined,
  ) => {
    for (const item of items ?? []) {
      if (item.id && isStarterRecordId(item.id)) {
        records.push({ kind, id: item.id });
      }
    }
  };
  collect("evidence", canvas.evidence);
  collect("outcome", canvas.outcomes);
  const blocked = blockedStarterParents(canvas);
  collect("step", canvas.steps);
  collect("job", canvas.jobs);
  return records.filter(
    (record) =>
      (record.kind !== "step" || !blocked.steps.has(record.id)) &&
      (record.kind !== "job" || !blocked.jobs.has(record.id)),
  );
}

/**
 * A canvas record that is not one of the sample's own. A record with no id
 * yet cannot be a sample one, so it counts as foreign: the safe answer.
 */
function isForeign(kind: "evidence" | "outcome", item: { id?: string }): boolean {
  return item.id === undefined || !isSampleId(kind, item.id);
}

/**
 * Whether deleting the sample job/step would cascade onto foreign records.
 * Job deletion removes every step/outcome under the job (and, through the
 * sample step, outcomes linked to it); step deletion removes outcomes
 * under the step. A parent with any non-sample child in the canvas must
 * therefore be left standing — its sample leaf records are still removed.
 */
function blockedParents(canvas: CanvasData): { job: boolean; step: boolean } {
  const foreignStep =
    (canvas.steps ?? []).some(
      (step) => step.job_id === SAMPLE_JOB_ID && step.id !== SAMPLE_STEP_ID,
    ) ||
    (canvas.outcomes ?? []).some(
      (outcome) =>
        isForeign("outcome", outcome) &&
        (outcome.job_id === SAMPLE_JOB_ID || outcome.step_id === SAMPLE_STEP_ID),
    ) ||
    (canvas.evidence ?? []).some(
      (evidence) =>
        isForeign("evidence", evidence) &&
        (evidence.job_id === SAMPLE_JOB_ID || evidence.step_id === SAMPLE_STEP_ID),
    );
  const stepBlocked =
    (canvas.outcomes ?? []).some(
      (outcome) => outcome.step_id === SAMPLE_STEP_ID && isForeign("outcome", outcome),
    ) ||
    (canvas.evidence ?? []).some(
      (evidence) => evidence.step_id === SAMPLE_STEP_ID && isForeign("evidence", evidence),
    );
  return { job: foreignStep, step: stepBlocked };
}

/** The sample records a canvas holds. Anything else is left alone. */
export function sampleRecordsIn(canvas: CanvasData | null | undefined): SampleRecord[] {
  if (!canvas) {
    return [];
  }
  const records: SampleRecord[] = [];
  const collect = (
    kind: SampleRecordKind,
    items: Array<{ id?: string }> | undefined,
  ) => {
    for (const item of items ?? []) {
      if (item.id && isSampleId(kind, item.id)) {
        records.push({ kind, id: item.id });
      }
    }
  };
  collect("evidence", canvas.evidence);
  collect("outcome", canvas.outcomes);
  const blocked = blockedParents(canvas);
  collect("step", canvas.steps);
  collect("job", canvas.jobs);
  return records.filter(
    (record) =>
      (record.kind !== "step" || !blocked.step) && (record.kind !== "job" || !blocked.job),
  );
}

/** Merge record lists into a de-duplicated, child-first removal plan. */
export function planSampleRemoval(...lists: SampleRecord[][]): SampleRecord[] {
  const seen = new Set<string>();
  const planned: SampleRecord[] = [];
  for (const kind of KIND_ORDER) {
    for (const list of lists) {
      for (const record of list) {
        if (record.kind !== kind) {
          continue;
        }
        const key = `${record.kind}:${record.id}`;
        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        planned.push(record);
      }
    }
  }
  return planned;
}

/**
 * Plan a removal against the live canvas: same merge as
 * {@link planSampleRemoval}, but a sample job/step holding any non-sample
 * child in the canvas is dropped from the plan, so its cascade deletion
 * can never reach records a person made. This is the planner the wizard
 * must use — the unconditional tour list alone would re-add a blocked
 * parent even when `sampleRecordsIn` correctly withheld it.
 */
export function planSampleRemovalForCanvas(
  canvas: CanvasData | null | undefined,
  ...lists: SampleRecord[][]
): SampleRecord[] {
  const planned = planSampleRemoval(...lists);
  if (!canvas) {
    return planned;
  }
  const blocked = blockedParents(canvas);
  return planned.filter(
    (record) =>
      (record.kind !== "step" || !blocked.step) && (record.kind !== "job" || !blocked.job),
  );
}

/**
 * Delete the planned sample records, children first. Returns the ids removed.
 * A record a person made is never in the plan, so it survives untouched.
 */
export async function removeSampleRecords(
  records: SampleRecord[],
  actions: SampleCleanupActions,
): Promise<string[]> {
  const removed: string[] = [];
  for (const record of planSampleRemoval(records)) {
    if (record.kind === "evidence") {
      await actions.deleteEvidence(record.id);
    } else if (record.kind === "outcome") {
      await actions.deleteOutcome(record.id);
    } else if (record.kind === "step") {
      await actions.deleteStep(record.id);
    } else {
      await actions.deleteJob(record.id);
    }
    removed.push(record.id);
  }
  return removed;
}
