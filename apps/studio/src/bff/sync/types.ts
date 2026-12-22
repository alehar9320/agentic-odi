import type { OutboxRecord } from "../store/types";

/**
 * Where a queued write is delivered once a remote store is reachable.
 *
 * The outbox records intent locally; a `SyncTarget` is the seam that replays
 * that intent to whatever can accept it. The desktop sidecar is the first
 * implementation; a hosted, authenticated API plugs into the same interface
 * later, so the drain never learns which one it is talking to.
 */
export interface SyncSendResult {
  serverId?: string | null;
}

export interface SyncTarget {
  readonly id: "sidecar" | "remote";
  /** True when the target can accept records right now. */
  isReady(): Promise<boolean>;
  /**
   * Deliver one record. Resolves when the target accepted it (optionally
   * returning the server-assigned id for a `create`); throws on a retryable
   * failure so the drain keeps the record pending for a later run.
   */
  send(record: OutboxRecord): Promise<void | SyncSendResult>;
}

/**
 * An error that carries the state the outbox should record instead of the
 * default retry. `drainPending` reads `outboxState` without importing the
 * target, so the conflict rule stays in the target that detected it.
 */
export class SyncConflictError extends Error {
  readonly outboxState = "conflict" as const;

  constructor(message: string) {
    super(message);
    this.name = "SyncConflictError";
  }
}
