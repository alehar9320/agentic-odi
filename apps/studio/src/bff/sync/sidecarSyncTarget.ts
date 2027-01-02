import { authHeaders } from "../../api/studioApi";
import { apiUrl } from "../../bridge/desktopBridge";
import type { OutboxEntity, OutboxRecord } from "../store/types";
import { SyncConflictError, type SyncSendResult, type SyncTarget } from "./types";

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const DEFAULT_SIDECAR_TIMEOUT_MS = 10_000;

export interface SidecarSyncTargetOptions {
  /** Fetch implementation; defaults to the global `fetch`. */
  fetch?: FetchLike;
  /** Route resolver; defaults to the same-origin `/api` prefix. */
  url?: (path: string) => string;
  /** Authentication headers provider; defaults to `authHeaders`. */
  headers?: () => HeadersInit;
  /** Per-request deadline in milliseconds; defaults to `DEFAULT_SIDECAR_TIMEOUT_MS`. */
  timeoutMs?: number;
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
  const getHeaders = options.headers ?? authHeaders;
  const timeoutMs = options.timeoutMs ?? DEFAULT_SIDECAR_TIMEOUT_MS;
  const probe = options.probe ?? (() => defaultProbe(doFetch, url, getHeaders, timeoutMs));

  return {
    id: "sidecar",
    isReady: () => probe(),
    async send(record): Promise<void | SyncSendResult> {
      const request = requestFor(record, url);
      const signal = timeoutSignal(timeoutMs);
      let response: Response;
      try {
        response = await doFetch(request.url, {
          method: request.method,
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            ...getHeaders(),
            "Idempotency-Key": record.id,
          },
          body: request.body === undefined ? undefined : JSON.stringify(request.body),
          ...(signal ? { signal } : {}),
        });
      } catch (error) {
        if (error instanceof Error) {
          (error as Error & { outboxState?: string }).outboxState = "retryable";
        }
        throw error;
      }
      if (response.status === 409) {
        throw new SyncConflictError(
          `sidecar reported a conflict for ${record.entity} ${record.server_id ?? record.local_id ?? record.id}`,
        );
      }
      if (!response.ok) {
        const error = new Error(
          `sidecar rejected ${request.method} ${request.url} (${response.status})`,
        ) as Error & { outboxState?: string };
        if (
          response.status === 429 ||
          response.status === 502 ||
          response.status === 503 ||
          response.status === 504
        ) {
          error.outboxState = "retryable";
        }
        throw error;
      }
      if (record.kind === "create") {
        const serverId = await extractServerId(response);
        return serverId ? { serverId } : undefined;
      }
      return undefined;
    },
  };
}

function requestFor(record: OutboxRecord, url: (path: string) => string): SidecarRequest {
  const { entity, kind } = record;
  if (kind === "create") {
    return {
      method: "POST",
      url: url(collectionPath(entity)),
      body: createBodyFor(entity, record.payload),
    };
  }
  const id = record.server_id ?? record.local_id;
  if (!id) {
    throw new Error(`outbox ${kind} for ${entity} has no target id to address`);
  }
  if (kind === "update") {
    return {
      method: "PATCH",
      url: url(`${collectionPath(entity)}/${encodeURIComponent(id)}`),
      body: record.payload,
    };
  }
  if (kind === "delete") {
    return { method: "DELETE", url: url(`${collectionPath(entity)}/${encodeURIComponent(id)}`) };
  }
  throw new Error(`outbox record ${record.id} has an unknown kind: ${String(kind)}`);
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function nonBlankString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

/**
 * Shape local outbox create payloads to match the sidecar's Pydantic request
 * schemas (`CreateJobRequest`, `AddStepRequest`, `AddOutcomeRequest`,
 * `AddEvidenceRequest`).
 */
function createBodyFor(entity: OutboxEntity, rawPayload: unknown): Record<string, unknown> {
  const payload = asObject(rawPayload);
  const mcp_url = typeof payload.mcp_url === "string" ? payload.mcp_url : "";
  switch (entity) {
    case "job":
      return {
        ...payload,
        mcp_url,
      };
    case "step":
      return {
        ...payload,
        mcp_url,
      };
    case "outcome":
      return {
        ...payload,
        mcp_url,
      };
    case "evidence":
      return {
        ...payload,
        mcp_url,
        source_name: nonBlankString(payload.source_name) ?? "manual",
        source_kind: nonBlankString(payload.source_kind) ?? "manual",
        item_type: nonBlankString(payload.item_type) ?? "manual",
      };
    default:
      throw new Error(`outbox record has an unknown entity: ${String(entity)}`);
  }
}

async function extractServerId(response: Response): Promise<string | null> {
  try {
    const text = await response.text();
    if (!text.trim()) {
      return null;
    }
    const parsed = JSON.parse(text) as { id?: unknown; result?: unknown };
    if (typeof parsed.id === "string" && parsed.id) {
      return parsed.id;
    }
    if (parsed.result && typeof parsed.result === "object") {
      const id = (parsed.result as { id?: unknown }).id;
      if (typeof id === "string" && id) {
        return id;
      }
    }
    if (typeof parsed.result === "string" && parsed.result.trim().startsWith("{")) {
      const inner = JSON.parse(parsed.result) as { id?: unknown };
      if (typeof inner.id === "string" && inner.id) {
        return inner.id;
      }
    }
    return null;
  } catch {
    return null;
  }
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

function timeoutSignal(timeoutMs: number): AbortSignal | undefined {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(timeoutMs);
  }
  return undefined;
}

async function defaultProbe(
  doFetch: FetchLike,
  url: (path: string) => string,
  getHeaders: () => HeadersInit,
  timeoutMs: number,
): Promise<boolean> {
  try {
    const signal = timeoutSignal(timeoutMs);
    const response = await doFetch(url("/api/diagnostics"), {
      method: "GET",
      headers: { Accept: "application/json", ...getHeaders() },
      ...(signal ? { signal } : {}),
    });
    return response.ok;
  } catch {
    return false;
  }
}
