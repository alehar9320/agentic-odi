import type { CanvasData, Evidence, Job, Outcome, Step } from "../types";
import type { CanvasProvenance } from "../types";
import { opportunityScore } from "../lib/odi";
import type { OutboxRecord } from "./store/types";

/**
 * Records a queued write that the sidecar has not acknowledged yet. `sending`
 * counts because a record is in flight, not landed: the canvas must keep
 * showing it until it is `acknowledged`.
 */
const ACTIVE_STATES: readonly OutboxRecord["state"][] = ["pending", "sending"];

function idOf(record: OutboxRecord): string | null {
  return record.local_id ?? record.server_id;
}

function idsFor(
  records: OutboxRecord[],
  entity: OutboxRecord["entity"],
  kind: OutboxRecord["kind"],
): Set<string> {
  const ids = new Set<string>();
  for (const record of records) {
    if (record.entity !== entity || record.kind !== kind) {
      continue;
    }
    const id = idOf(record);
    if (id) {
      ids.add(id);
    }
  }
  return ids;
}

function pendingJob(id: string, payload: unknown): Job {
  const body = (payload ?? {}) as { name?: string; description?: string };
  return { id, name: body.name ?? "", description: body.description ?? "", pending: true };
}

function pendingStep(id: string, payload: unknown): Step {
  const body = (payload ?? {}) as { job_id?: string; name?: string; order?: number };
  return {
    id,
    job_id: body.job_id,
    name: body.name ?? "",
    order: body.order ?? 0,
    pending: true,
  };
}

function pendingOutcome(id: string, payload: unknown): Outcome {
  const body = (payload ?? {}) as {
    job_id?: string;
    statement?: string;
    importance?: number | null;
    satisfaction?: number | null;
  };
  const importance = body.importance ?? null;
  const satisfaction = body.satisfaction ?? null;
  return {
    id,
    job_id: body.job_id,
    statement: body.statement ?? "",
    importance,
    satisfaction,
    opportunity_score:
      importance !== null && satisfaction !== null
        ? opportunityScore(importance, satisfaction)
        : null,
    pending: true,
  };
}

function pendingEvidence(id: string, payload: unknown): Evidence {
  const body = (payload ?? {}) as {
    source_name?: string;
    source_kind?: string;
    item_type?: string;
    name?: string;
    content?: string;
    url?: string;
    job_id?: string | null;
    step_id?: string | null;
    outcome_id?: string | null;
  };
  return {
    id,
    source_name: body.source_name,
    source_kind: body.source_kind,
    item_type: body.item_type,
    name: body.name ?? "",
    content: body.content ?? "",
    url: body.url ?? null,
    job_id: body.job_id ?? null,
    step_id: body.step_id ?? null,
    outcome_id: body.outcome_id ?? null,
    pending: true,
  };
}

/**
 * Overlay the writes that are still queued on this device onto a canvas read.
 *
 * A read answers with what the sidecar (or the local store) holds, which does
 * not yet include an unacknowledged write. Merging the outbox here is what
 * keeps an optimistic edit on the board across a refresh and a reload: a
 * pending create is added when the canvas omits it, a pending edit marks the
 * row, and a pending delete hides it. Nothing is claimed about the sidecar —
 * every overlaid record is marked `pending`.
 */
export function applyPendingWrites(
  canvas: CanvasData,
  records: OutboxRecord[],
): CanvasData {
  const active = records.filter((record) => ACTIVE_STATES.includes(record.state));
  if (active.length === 0) {
    return canvas;
  }

  // Fold creates/deletes in queue order: the last operation on an id wins.
  // Applying the two sets in fixed phases would let an earlier create
  // resurrect a row a later delete hid (create-then-delete offline); the
  // folded sets are disjoint, so the create loop below can never re-add an
  // effectively deleted id, and delete-then-create shows the create.
  const createdByEntity: Record<OutboxRecord["entity"], Set<string>> = {
    job: new Set(),
    step: new Set(),
    outcome: new Set(),
    evidence: new Set(),
  };
  const deletedByEntity: Record<OutboxRecord["entity"], Set<string>> = {
    job: new Set(),
    step: new Set(),
    outcome: new Set(),
    evidence: new Set(),
  };
  for (const record of active) {
    if (record.kind !== "create" && record.kind !== "delete") {
      continue;
    }
    const id = idOf(record);
    if (!id) {
      continue;
    }
    if (record.kind === "create") {
      createdByEntity[record.entity].add(id);
      deletedByEntity[record.entity].delete(id);
    } else {
      deletedByEntity[record.entity].add(id);
      createdByEntity[record.entity].delete(id);
    }
  }
  const touchedJobs = createdByEntity.job;
  const touchedSteps = createdByEntity.step;
  const touchedOutcomes = createdByEntity.outcome;
  const touchedEvidence = createdByEntity.evidence;
  const updatedJobs = idsFor(active, "job", "update");
  const updatedSteps = idsFor(active, "step", "update");
  const updatedOutcomes = idsFor(active, "outcome", "update");
  const updatedEvidence = idsFor(active, "evidence", "update");
  const deletedJobs = deletedByEntity.job;
  const deletedSteps = deletedByEntity.step;
  const deletedOutcomes = deletedByEntity.outcome;
  const deletedEvidence = deletedByEntity.evidence;

  const jobs = canvas.jobs
    .filter((job) => !deletedJobs.has(job.id))
    .map((job) =>
      updatedJobs.has(job.id) || touchedJobs.has(job.id) ? { ...job, pending: true } : job,
    );
  const steps = canvas.steps
    .filter((step) => !(step.id && deletedSteps.has(step.id)))
    .map((step) =>
      step.id && (updatedSteps.has(step.id) || touchedSteps.has(step.id))
        ? { ...step, pending: true }
        : step,
    );
  const outcomes = canvas.outcomes
    .filter((outcome) => !(outcome.id && deletedOutcomes.has(outcome.id)))
    .map((outcome) =>
      outcome.id && (updatedOutcomes.has(outcome.id) || touchedOutcomes.has(outcome.id))
        ? { ...outcome, pending: true }
        : outcome,
    );
  const evidence = (canvas.evidence ?? [])
    .filter((record) => !deletedEvidence.has(record.id))
    .map((record) =>
      touchedEvidence.has(record.id) || updatedEvidence.has(record.id)
        ? { ...record, pending: true }
        : record,
    );

  for (const record of active) {
    if (record.kind !== "create" || !record.local_id) {
      continue;
    }
    if (
      record.entity === "job" &&
      touchedJobs.has(record.local_id) &&
      !jobs.some((job) => job.id === record.local_id)
    ) {
      jobs.push(pendingJob(record.local_id, record.payload));
    } else if (
      record.entity === "step" &&
      touchedSteps.has(record.local_id) &&
      !steps.some((step) => step.id === record.local_id)
    ) {
      steps.push(pendingStep(record.local_id, record.payload));
    } else if (
      record.entity === "outcome" &&
      touchedOutcomes.has(record.local_id) &&
      !outcomes.some((outcome) => outcome.id === record.local_id)
    ) {
      outcomes.push(pendingOutcome(record.local_id, record.payload));
    } else if (
      record.entity === "evidence" &&
      touchedEvidence.has(record.local_id) &&
      !evidence.some((item) => item.id === record.local_id)
    ) {
      evidence.push(pendingEvidence(record.local_id, record.payload));
    }
  }

  return { ...canvas, jobs, steps, outcomes, evidence, provenance: withKeptByBrowser(canvas) };
}

/**
 * Whether this device is holding an unacknowledged write, so the board can say
 * the record lives here rather than claiming the server has it. `active` is
 * already filtered to the records the overlay merged, so a write the sidecar
 * acknowledged does not set this.
 */
function withKeptByBrowser(canvas: CanvasData): CanvasProvenance | undefined {
  const active = canvas.provenance;
  if (!active) {
    return undefined;
  }
  return { ...active, kept_by_browser: true };
}
