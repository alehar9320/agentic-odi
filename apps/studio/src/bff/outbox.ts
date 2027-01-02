import { newId, nowIso } from "./id";
import type { LocalStore, OutboxEntity, OutboxRecord } from "./store/types";

/**
 * The outbox is shared by every tab in the origin, so two tabs that both drain
 * it would send each record twice. A drain takes a mutual-exclusion guard for
 * the duration of the run: `navigator.locks` where the browser has it, and a
 * lease row in `meta` where it does not (Safari has gaps). Only one of the two
 * is used per run — never both.
 */

/** Lock name shared by every tab in the origin. */
export const DRAIN_LOCK_NAME = "outbox-drain";
/** How long a lease is valid before another drain may reclaim it. */
export const DEFAULT_LEASE_TTL_MS = 15_000;
/**
 * Sends attempted per record before it dead-letters to `failed`. A poison
 * record (permanent server rejection) must not wedge the queue behind it
 * forever: after this many attempts it is retained, marked failed, and the
 * records behind it flow again.
 */
export const DEFAULT_MAX_ATTEMPTS = 5;

export interface DrainSendResult {
  serverId?: string | null;
}

export type DrainSend = (
  record: OutboxRecord,
) => Promise<void | DrainSendResult> | void | DrainSendResult;

export interface DrainOptions {
  store: LocalStore;
  send: DrainSend;
  /**
   * Identifies this drain to the lease. Defaults to a fresh id per run, so two
   * runs — in one tab or across tabs — never share a holder.
   */
  holder?: string;
  leaseTtlMs?: number;
  now?: () => number;
  /**
   * The lock manager to use. `undefined` reads `navigator.locks`; `null` forces
   * the lease path, which is how the tests exercise it.
   */
  locks?: LockManager | null;
  /**
   * Attempts per record before it dead-letters to `failed`. Defaults to
   * `DEFAULT_MAX_ATTEMPTS`.
   */
  maxAttempts?: number;
  /**
   * Restrict the drain to the records this predicate accepts. Omitted, every
   * pending record is sent; a caller that owns one kind of record passes its
   * own test so a drain never sends a record another path queued.
   */
  select?: (record: OutboxRecord) => boolean;
}

export type DrainSkipReason = "locked" | "lease-held";

export interface DrainOutcome {
  /** False when another tab already held the guard. */
  ran: boolean;
  /** How many records this run sent. */
  sent: number;
  /** How many records this run dead-lettered to `failed`. */
  failed: number;
  reason?: DrainSkipReason;
}

type OutboxChangeListener = () => void;
const outboxChangeListeners = new Set<OutboxChangeListener>();
const OUTBOX_BROADCAST_CHANNEL = "agentic-odi-outbox";

function notifyLocalOutboxListeners(): void {
  for (const listener of [...outboxChangeListeners]) {
    try {
      listener();
    } catch {
      /* listener errors must not break drain completion */
    }
  }
}

/** Subscribe to outbox state transitions in this tab and sibling tabs in the origin. */
export function subscribeOutboxChanged(listener: OutboxChangeListener): () => void {
  outboxChangeListeners.add(listener);
  let channel: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== "undefined") {
    try {
      channel = new BroadcastChannel(OUTBOX_BROADCAST_CHANNEL);
      channel.onmessage = () => {
        try {
          listener();
        } catch {
          /* listener errors must not break channel delivery */
        }
      };
    } catch {
      channel = null;
    }
  }
  return () => {
    outboxChangeListeners.delete(listener);
    channel?.close();
  };
}

function notifyOutboxChanged(): void {
  notifyLocalOutboxListeners();
  if (typeof BroadcastChannel !== "undefined") {
    try {
      const channel = new BroadcastChannel(OUTBOX_BROADCAST_CHANNEL);
      channel.postMessage({ type: "outbox-changed" });
      channel.close();
    } catch {
      /* ignore BroadcastChannel unavailability */
    }
  }
}

/**
 * Drain the outbox at most once across the tabs that share it. Returns without
 * sending when another tab holds the guard; the records stay `pending` for that
 * tab, or for this one on the next trigger.
 */
export async function drainOutbox(options: DrainOptions): Promise<DrainOutcome> {
  const locks = resolveLocks(options.locks);
  const outcome = await (locks ? runWithLock(locks, options) : runWithLease(options));
  if (outcome.sent > 0 || outcome.failed > 0) {
    notifyOutboxChanged();
  }
  return outcome;
}

async function runWithLock(
  locks: LockManager,
  options: DrainOptions,
): Promise<DrainOutcome> {
  let outcome: DrainOutcome = { ran: false, sent: 0, failed: 0, reason: "locked" };
  let entered = false;
  try {
    await locks.request(DRAIN_LOCK_NAME, { ifAvailable: true }, async (lock) => {
      entered = true;
      if (!lock) {
        return;
      }
      outcome = { ran: true, ...(await drainPending(options)) };
    });
  } catch (error) {
    // A context that exposes `navigator.locks` but refuses to grant one is the
    // Safari gap the lease exists for. Fall back only when the callback never
    // ran, so a drain that did hold the lock is never re-run.
    if (!entered) {
      return runWithLease(options);
    }
    throw error;
  }
  return outcome;
}

async function runWithLease(options: DrainOptions): Promise<DrainOutcome> {
  const now = options.now ?? Date.now;
  const ttl = options.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS;
  const holder = options.holder ?? newId();

  const held = await options.store.claimDrainLease(holder, now(), ttl);
  if (held) {
    return { ran: false, sent: 0, failed: 0, reason: "lease-held" };
  }

  // Renew while the drain runs so a slow drain keeps its claim, and so a crash
  // frees the queue no later than one TTL after the last renewal.
  const timer = setInterval(() => {
    void options.store.renewDrainLease(holder, now(), ttl).catch(() => undefined);
  }, Math.max(1, Math.floor(ttl / 2)));

  try {
    return { ran: true, ...(await drainPending(options)) };
  } finally {
    clearInterval(timer);
    await options.store.releaseDrainLease(holder).catch(() => undefined);
  }
}

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return (text || "send failed").slice(0, 500);
}

function entityKey(entity: OutboxEntity, localId: string): string {
  return `${entity}:${localId}`;
}

function payloadObject(payload: unknown): Record<string, unknown> | null {
  return payload && typeof payload === "object" && !Array.isArray(payload)
    ? (payload as Record<string, unknown>)
    : null;
}

const PARENT_REFS: ReadonlyArray<readonly [key: string, entity: OutboxEntity]> = [
  ["job_id", "job"],
  ["step_id", "step"],
  ["outcome_id", "outcome"],
];

function hasUnackedTargetOrParent(
  record: OutboxRecord,
  unackedCreates: Map<string, string>,
  recordIndexById: Map<string, number>,
): boolean {
  const myIndex = recordIndexById.get(record.id) ?? 0;
  if (record.kind !== "create" && record.local_id) {
    const createId = unackedCreates.get(entityKey(record.entity, record.local_id));
    if (createId && (recordIndexById.get(createId) ?? Number.MAX_SAFE_INTEGER) < myIndex) {
      return true;
    }
  }
  const payload = payloadObject(record.payload);
  if (!payload) {
    return false;
  }
  for (const [field, entity] of PARENT_REFS) {
    const refId = payload[field];
    if (typeof refId !== "string" || !refId) {
      continue;
    }
    const createId = unackedCreates.get(entityKey(entity, refId));
    if (createId && (recordIndexById.get(createId) ?? Number.MAX_SAFE_INTEGER) < myIndex) {
      return true;
    }
  }
  return false;
}

function resolveRecordForSend(
  record: OutboxRecord,
  serverIds: Map<string, string>,
): OutboxRecord {
  const resolvedServerId =
    record.server_id ??
    (record.local_id ? (serverIds.get(entityKey(record.entity, record.local_id)) ?? null) : null);
  const payload = payloadObject(record.payload);
  if (!payload) {
    return resolvedServerId === record.server_id
      ? record
      : { ...record, server_id: resolvedServerId };
  }
  let nextPayload: Record<string, unknown> | null = null;
  for (const [field, entity] of PARENT_REFS) {
    const refId = payload[field];
    if (typeof refId !== "string" || !refId) {
      continue;
    }
    const mapped = serverIds.get(entityKey(entity, refId));
    if (mapped && mapped !== refId) {
      nextPayload ??= { ...payload };
      nextPayload[field] = mapped;
    }
  }
  if (resolvedServerId === record.server_id && !nextPayload) {
    return record;
  }
  return {
    ...record,
    server_id: resolvedServerId,
    payload: nextPayload ?? record.payload,
  };
}

async function drainPending(options: DrainOptions): Promise<{ sent: number; failed: number }> {
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const records = await options.store.listOutbox();
  const select = options.select ?? (() => true);
  const byId = new Map(records.map((record) => [record.id, record]));
  const recordIndexById = new Map(records.map((record, index) => [record.id, index]));
  const serverIds = new Map<string, string>();
  const unackedCreates = new Map<string, string>();

  for (const record of records) {
    if (record.local_id && record.server_id) {
      serverIds.set(entityKey(record.entity, record.local_id), record.server_id);
    }
    if (record.kind === "create" && record.local_id && record.state !== "acknowledged") {
      unackedCreates.set(entityKey(record.entity, record.local_id), record.id);
    }
  }

  let sent = 0;
  let failed = 0;
  for (const record of records) {
    if (record.state !== "pending" || !select(record)) {
      continue;
    }
    // A dependent whose dependency is in this drain but not yet acknowledged
    // waits: sending it now could orphan it on the server. It burns no
    // attempt and stays pending for a later drain.
    const blockedByDependsOn = record.depends_on.some((dependencyId) => {
      const dependency = byId.get(dependencyId);
      return dependency !== undefined && dependency.state !== "acknowledged";
    });
    if (blockedByDependsOn || hasUnackedTargetOrParent(record, unackedCreates, recordIndexById)) {
      continue;
    }
    const dispatched = resolveRecordForSend(record, serverIds);
    try {
      const sendResult = await options.send(dispatched);
      const returnedServerId =
        sendResult && typeof sendResult === "object" ? sendResult.serverId : undefined;
      const serverId = returnedServerId ?? dispatched.server_id ?? null;
      const updated = await options.store.writeTransaction(async (tx) => {
        // `send` may have moved the record on (marked failed on refusal), or
        // the user may have discarded it while `send` was in flight. Commit
        // only when the record still exists and is still pending, atomically.
        const current = await tx.getOutbox(record.id);
        if (!current || current.state !== "pending") {
          return null;
        }
        const next: OutboxRecord = {
          ...current,
          server_id: serverId,
          state: "acknowledged",
          attempts: current.attempts + 1,
          last_error: null,
          acknowledged_at: nowIso(),
        };
        await tx.putOutbox(next);
        return next;
      });
      if (!updated) {
        continue;
      }
      if (record.kind === "create" && record.local_id) {
        unackedCreates.delete(entityKey(record.entity, record.local_id));
        if (serverId) {
          serverIds.set(entityKey(record.entity, record.local_id), serverId);
        }
      }
      byId.set(updated.id, updated);
      sent += 1;
    } catch (error) {
      // Failure is per-record, never terminal for the run: persist the
      // attempt, keep the record pending for a later drain, and move on.
      // At the attempt ceiling it dead-letters to `failed` so the records
      // behind it are no longer wedged behind a poison head. A target that
      // reports a conflict names that state instead, and a retryable transport
      // failure stays pending rather than exhausting attempts while offline.
      const outboxState = (error as { outboxState?: string } | null)?.outboxState;
      const conflict = outboxState === "conflict";
      const retryable = outboxState === "retryable";
      const message = errorText(error);
      const updated = await options.store.writeTransaction(async (tx) => {
        const current = await tx.getOutbox(record.id);
        if (!current || current.state !== "pending") {
          return null;
        }
        const attempts = current.attempts + 1;
        const dead = !conflict && !retryable && attempts >= maxAttempts;
        const next: OutboxRecord = {
          ...current,
          attempts,
          last_error: message,
          state: conflict ? "conflict" : dead ? "failed" : "pending",
        };
        await tx.putOutbox(next);
        return next;
      });
      if (!updated) {
        continue;
      }
      if (updated.state === "failed") {
        failed += 1;
      }
      byId.set(updated.id, updated);
    }
  }
  return { sent, failed };
}

function resolveLocks(explicit?: LockManager | null): LockManager | null {
  if (explicit !== undefined) {
    return explicit;
  }
  const candidate = (globalThis.navigator as Navigator | undefined)?.locks;
  return candidate && typeof candidate.request === "function" ? candidate : null;
}
