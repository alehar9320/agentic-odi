import { opportunityScore } from "../lib/odi";
import type { LocalStore, OutboxRecord, StoredOutcome } from "./store/types";

/**
 * The capture view over the shared outbox.
 *
 * Offline captures are queued by the existing canvas write path
 * (`bff.addOutcome`) and replayed by the shared outbox sync; this module only
 * narrows that outbox to `outcome` create records so the capture form can show
 * what is waiting and what the sidecar refused.
 */

/** What the person typed, before a job or an id is attached. */
export interface CaptureIntent {
  job_id: string;
  statement: string;
  importance: number | null;
  satisfaction: number | null;
  step_id?: string | null;
}

function isOutcomeCreate(record: OutboxRecord): boolean {
  return record.entity === "outcome" && record.kind === "create";
}

/** Every capture still waiting to sync, oldest first. */
export async function listQueuedCaptures(store: LocalStore): Promise<OutboxRecord[]> {
  const records = await store.listOutbox();
  return records.filter((record) => isOutcomeCreate(record) && record.state === "pending");
}

/**
 * Every capture the sidecar refused. They are kept, not deleted: a refusal is
 * shown to the person rather than silently dropped, and the record is there if
 * the write is ever retried by hand.
 */
export async function listFailedCaptures(store: LocalStore): Promise<OutboxRecord[]> {
  const records = await store.listOutbox();
  return records.filter((record) => isOutcomeCreate(record) && record.state === "failed");
}

/** How many captures are waiting, which is what the badge shows. */
export async function countQueuedCaptures(store: LocalStore): Promise<number> {
  return (await listQueuedCaptures(store)).length;
}

/** A queued capture's outcome, so the canvas can show it before it syncs. */
export function outcomeFromCapture(record: OutboxRecord): StoredOutcome {
  const payload = record.payload as Partial<CaptureIntent>;
  const importance = payload.importance ?? null;
  const satisfaction = payload.satisfaction ?? null;
  return {
    id: record.id,
    job_id: payload.job_id ?? "",
    step_id: payload.step_id ?? null,
    statement: payload.statement ?? "",
    importance,
    satisfaction,
    // The score comes from `lib/odi`, the one owner of the arithmetic: a
    // queued capture cannot disagree with the score the canvas computes.
    opportunity_score:
      importance !== null && satisfaction !== null
        ? opportunityScore(importance, satisfaction)
        : null,
    seq: 0,
    created_at: record.created_at,
    updated_at: record.created_at,
  };
}
