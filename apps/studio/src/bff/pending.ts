import type { CanvasData, Evidence, Job, Outcome, Step } from "../types";
import type { CanvasProvenance } from "../types";
import { opportunityScore } from "../lib/odi";
import type { OutboxEntity, OutboxRecord } from "./store/types";

/**
 * Records a queued write that the sidecar has not acknowledged yet. `sending`
 * counts because a record is in flight, not landed; `conflict` counts because
 * a 409-rejected write is still held locally and must stay visible until the
 * person resolves it rather than vanishing on refresh.
 */
const PENDING_STATES: readonly OutboxRecord["state"][] = ["pending", "sending"];
const OVERLAY_STATES: readonly OutboxRecord["state"][] = ["pending", "sending", "conflict"];

function idsForRecord(
  record: OutboxRecord,
  serverIds: Map<string, string>,
): string[] {
  const ids: string[] = [];
  if (record.local_id) {
    ids.push(record.local_id);
    const mapped = serverIds.get(`${record.entity}:${record.local_id}`);
    if (mapped && mapped !== record.local_id) {
      ids.push(mapped);
    }
  }
  if (record.server_id && !ids.includes(record.server_id)) {
    ids.push(record.server_id);
  }
  return ids;
}

function pendingJob(id: string, payload: unknown, pending: boolean, conflict: boolean): Job {
  const body = (payload ?? {}) as { name?: string; description?: string };
  return {
    id,
    name: body.name ?? "",
    description: body.description ?? "",
    ...(pending ? { pending: true } : {}),
    ...(conflict ? { conflict: true } : {}),
  };
}

function pendingStep(id: string, payload: unknown, pending: boolean, conflict: boolean): Step {
  const body = (payload ?? {}) as { job_id?: string; name?: string; order?: number };
  return {
    id,
    job_id: body.job_id,
    name: body.name ?? "",
    order: body.order ?? 0,
    ...(pending ? { pending: true } : {}),
    ...(conflict ? { conflict: true } : {}),
  };
}

function pendingOutcome(id: string, payload: unknown, pending: boolean, conflict: boolean): Outcome {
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
    ...(pending ? { pending: true } : {}),
    ...(conflict ? { conflict: true } : {}),
  };
}

function pendingEvidence(
  id: string,
  payload: unknown,
  pending: boolean,
  conflict: boolean,
): Evidence {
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
    ...(pending ? { pending: true } : {}),
    ...(conflict ? { conflict: true } : {}),
  };
}

function entitySets(): Record<OutboxEntity, Set<string>> {
  return {
    job: new Set(),
    step: new Set(),
    outcome: new Set(),
    evidence: new Set(),
  };
}

function applyRowFlags<T extends { pending?: boolean; conflict?: boolean }>(
  row: T,
  pending: boolean,
  conflict: boolean,
): T {
  if (!pending && !conflict) {
    return row;
  }
  return {
    ...row,
    ...(pending ? { pending: true } : {}),
    ...(conflict ? { conflict: true } : {}),
  };
}

/**
 * Overlay the writes that are still queued (or conflicted) on this device onto
 * a canvas read.
 *
 * A read answers with what the sidecar (or the local store) holds, which does
 * not yet include an unacknowledged write. Merging the outbox here keeps an
 * optimistic edit on the board across a refresh and a reload, and surfaces any
 * 409 conflict on creates, updates, and deletes rather than dropping them.
 */
export function applyPendingWrites(
  canvas: CanvasData,
  records: OutboxRecord[],
): CanvasData {
  const serverIds = new Map<string, string>();
  for (const record of records) {
    if (record.local_id && record.server_id) {
      serverIds.set(`${record.entity}:${record.local_id}`, record.server_id);
    }
  }

  const overlaid = records.filter((record) => OVERLAY_STATES.includes(record.state));
  if (overlaid.length === 0) {
    return canvas;
  }

  let hasPending = false;
  let conflictCount = 0;

  // Fold creates/deletes in queue order: the last operation on an id wins.
  // Pending deletes hide rows optimistically; conflicted deletes keep the
  // server row visible and mark it conflicted instead of hiding it.
  const pendingCreated = entitySets();
  const conflictCreated = entitySets();
  const pendingDeleted = entitySets();
  const conflictDeleted = entitySets();
  const pendingUpdated = entitySets();
  const conflictUpdated = entitySets();

  for (const record of overlaid) {
    const isConflict = record.state === "conflict";
    if (isConflict) {
      conflictCount += 1;
    } else if (PENDING_STATES.includes(record.state)) {
      hasPending = true;
    }
    const ids = idsForRecord(record, serverIds);
    if (ids.length === 0) {
      continue;
    }
    if (record.kind === "create") {
      for (const id of ids) {
        pendingDeleted[record.entity].delete(id);
        conflictDeleted[record.entity].delete(id);
        if (isConflict) {
          conflictCreated[record.entity].add(id);
          pendingCreated[record.entity].delete(id);
        } else {
          pendingCreated[record.entity].add(id);
          conflictCreated[record.entity].delete(id);
        }
      }
    } else if (record.kind === "delete") {
      for (const id of ids) {
        if (isConflict) {
          conflictDeleted[record.entity].add(id);
          pendingDeleted[record.entity].delete(id);
        } else {
          pendingDeleted[record.entity].add(id);
          conflictDeleted[record.entity].delete(id);
          pendingCreated[record.entity].delete(id);
          conflictCreated[record.entity].delete(id);
        }
      }
    } else if (record.kind === "update") {
      for (const id of ids) {
        if (isConflict) {
          conflictUpdated[record.entity].add(id);
        } else {
          pendingUpdated[record.entity].add(id);
        }
      }
    }
  }

  const jobs = canvas.jobs
    .filter((job) => !pendingDeleted.job.has(job.id))
    .map((job) =>
      applyRowFlags(
        job,
        pendingUpdated.job.has(job.id) || pendingCreated.job.has(job.id),
        conflictUpdated.job.has(job.id) ||
          conflictCreated.job.has(job.id) ||
          conflictDeleted.job.has(job.id),
      ),
    );
  const steps = canvas.steps
    .filter((step) => !(step.id && pendingDeleted.step.has(step.id)))
    .map((step) =>
      step.id
        ? applyRowFlags(
            step,
            pendingUpdated.step.has(step.id) || pendingCreated.step.has(step.id),
            conflictUpdated.step.has(step.id) ||
              conflictCreated.step.has(step.id) ||
              conflictDeleted.step.has(step.id),
          )
        : step,
    );
  const outcomes = canvas.outcomes
    .filter((outcome) => !(outcome.id && pendingDeleted.outcome.has(outcome.id)))
    .map((outcome) =>
      outcome.id
        ? applyRowFlags(
            outcome,
            pendingUpdated.outcome.has(outcome.id) || pendingCreated.outcome.has(outcome.id),
            conflictUpdated.outcome.has(outcome.id) ||
              conflictCreated.outcome.has(outcome.id) ||
              conflictDeleted.outcome.has(outcome.id),
          )
        : outcome,
    );
  const evidence = (canvas.evidence ?? [])
    .filter((record) => !pendingDeleted.evidence.has(record.id))
    .map((record) =>
      applyRowFlags(
        record,
        pendingUpdated.evidence.has(record.id) || pendingCreated.evidence.has(record.id),
        conflictUpdated.evidence.has(record.id) ||
          conflictCreated.evidence.has(record.id) ||
          conflictDeleted.evidence.has(record.id),
      ),
    );

  for (const record of overlaid) {
    if (record.kind !== "create" || !record.local_id) {
      continue;
    }
    const id = record.local_id;
    const isPending = pendingCreated[record.entity].has(id);
    const isConflict = conflictCreated[record.entity].has(id);
    if (!isPending && !isConflict) {
      continue;
    }
    const hasConflict = isConflict || conflictUpdated[record.entity].has(id);
    if (record.entity === "job" && !jobs.some((job) => job.id === id)) {
      jobs.push(pendingJob(id, record.payload, isPending, hasConflict));
    } else if (record.entity === "step" && !steps.some((step) => step.id === id)) {
      steps.push(pendingStep(id, record.payload, isPending, hasConflict));
    } else if (record.entity === "outcome" && !outcomes.some((outcome) => outcome.id === id)) {
      outcomes.push(pendingOutcome(id, record.payload, isPending, hasConflict));
    } else if (record.entity === "evidence" && !evidence.some((item) => item.id === id)) {
      evidence.push(pendingEvidence(id, record.payload, isPending, hasConflict));
    }
  }

  return {
    ...canvas,
    jobs,
    steps,
    outcomes,
    evidence,
    provenance: withKeptByBrowser(canvas, hasPending, conflictCount),
  };
}

/**
 * Whether this device is holding an unacknowledged or conflicted write, so the
 * board can say the record lives here rather than claiming the server has it.
 */
function withKeptByBrowser(
  canvas: CanvasData,
  hasPending: boolean,
  conflictCount: number,
): CanvasProvenance | undefined {
  const active = canvas.provenance;
  if (!active) {
    return undefined;
  }
  return {
    ...active,
    kept_by_browser: hasPending || conflictCount > 0,
    ...(conflictCount > 0 ? { sync_conflicts: conflictCount } : {}),
  };
}
