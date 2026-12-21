import { apiUrl } from "../../bridge/desktopBridge";
import type { OutboxEntity, OutboxRecord } from "../store/types";
import { SyncConflictError, type SyncTarget } from "./types";

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface SidecarSyncTargetOptions {
  /** Fetch implementation; defaults to the global `fetch`. */
  fetch?: FetchLike;
  /** Route resolver; defaults to the same-origin `/api` prefix. */
  url?: (path: string) => string;
  /** Reachability probe; defaults to a read of the sidecar-only diagnostics. */
  probe?: () => Promise<boolean>;
}

interface SidecarRequest {
  method: "POST" | "PATCH" | "DELETE";
  url: string;
  body?: unknown;
}

/**
 * A `SyncTarget` that replays outbox records to the desktop sidecar's REST
 * routes. The record id rides along as `Idempotency-Key`, so a replayed record
 * cannot create a second copy — that is what makes draining on every poll safe.
 */
export function sidecarSyncTarget(options: SidecarSyncTargetOptions = {}): SyncTarget {
  const doFetch: FetchLike = options.fetch ?? ((input, init) => fetch(input, init));
  const url = options.url ?? apiUrl;
  const probe = options.probe ?? (() => defaultProbe(doFetch, url));

  return {
    id: "sidecar",
    isReady: () => probe(),
    async send(record) {
      const request = requestFor(record, url);
      const response = await doFetch(request.url, {
        method: request.method,
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "Idempotency-Key": record.id,
        },
        body: request.body === undefined ? undefined : JSON.stringify(request.body),
      });
      if (response.status === 409) {
        throw new SyncConflictError(
          `sidecar reported a conflict for ${record.entity} ${record.local_id ?? record.id}`,
        );
      }
      if (!response.ok) {
        throw new Error(
          `sidecar rejected ${request.method} ${request.url} (${response.status})`,
        );
      }
    },
  };
}

function requestFor(record: OutboxRecord, url: (path: string) => string): SidecarRequest {
  const { entity, kind } = record;
  if (kind === "create") {
    return { method: "POST", url: url(collectionPath(entity)), body: record.payload };
  }
  const id = record.local_id;
  if (!id) {
    throw new Error(`outbox ${kind} for ${entity} has no local_id to address`);
  }
  if (kind === "update") {
    return { method: "PATCH", url: url(`${collectionPath(entity)}/${encodeURIComponent(id)}`), body: record.payload };
  }
  if (kind === "delete") {
    return { method: "DELETE", url: url(`${collectionPath(entity)}/${encodeURIComponent(id)}`) };
  }
  throw new Error(`outbox record ${record.id} has an unknown kind: ${String(kind)}`);
}

function collectionPath(entity: OutboxEntity): string {
  switch (entity) {
    case "job":
      return "/api/jobs";
    case "step":
      return "/api/steps";
    case "outcome":
      return "/api/outcomes";
    case "evidence":
      return "/api/evidence";
    default:
      throw new Error(`outbox record has an unknown entity: ${String(entity)}`);
  }
}

async function defaultProbe(doFetch: FetchLike, url: (path: string) => string): Promise<boolean> {
  try {
    const response = await doFetch(url("/api/diagnostics"), {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    return response.ok;
  } catch {
    return false;
  }
}
