import { apiUrl } from "../bridge/desktopBridge";
import { LocalAnonymousSession, STUDIO_TOKEN_KEY } from "../bff/auth/session";
import { getStudioBff } from "../bff/index";
import type { OutboxRecord } from "../bff/store/types";
import {
  endpointReachability,
  isEndpointConfigured,
  isPrivateHost,
} from "../lib/modelEndpoint";
import type {
  AddConnectorPayload,
  ScoreSnapshot,
  OutcomeInterval,
  OutcomeInputs,
  OutcomeAlternativeLink,
  OutcomeAlternative,
  AlternativeLink,
  Alternative,
  AddOutcomePayload,
  AddStepPayload,
  Briefing,
  CanvasData,
  ChangelogData,
  ChatStreamRequest,
  ConnectorHealth,
  ConnectorListItem,
  ConnectorOperationResponse,
  ConnectorPreset,
  Conversation,
  ConversationSummary,
  ConversationTree,
  CreateJobPayload,
  ExistingSolution,
  Evidence,
  ImportInterviewPayload,
  ImportInterviewResult,
  Job,
  LatestConversation,
  LlmHealth,
  MarketplaceSearch,
  McpHealth,
  ModelList,
  Observation,
  ObservationCategory,
  ObservationStatus,
  ObservationSubjectType,
  Outcome,
  ResolveScorePlanPayload,
  ScoreBatchResponse,
  ScoreOutcomePayload,
  ScorePlan,
  Segment,
  SettingsSummary,
  Signal,
  Step,
  StoredBrief,
  Strategy,
  StudioBrief,
  StudioConfig,
  SharedArtifactPayload,
  ShareLink,
  StudioError,
  Thesis,
  V2MOM,
  Study,
  FeedbackSummary,
  MessageFeedback,
  StudyUsageReport,
  Theme,
} from "../types";
import { createSseParser, type RawSseEvent } from "./sse";
import { recordStudioError } from "../diagnostics/bundle";
import { BffError } from "../bff/errors";
import { applyPendingWrites } from "../bff/pending";
import { compareIsoTimestamps } from "../bff/store/types";
import { currentDataPort, hasSyncTarget, recordWriteDestination, type DataPort } from "./dataPort";

/** A failure the sidecar reported, kept whole so the UI can show it. */
export class StudioApiError extends Error {
  readonly error: StudioError;
  readonly status: number;
  /** True when the body came from the sidecar itself (structured `error` field). False for proxy/detail failures. */
  readonly fromSidecar: boolean;

  constructor(error: StudioError, status = 0, fromSidecar = false) {
    super(error.message);
    this.name = "StudioApiError";
    this.error = error;
    this.status = status;
    this.fromSidecar = fromSidecar;
  }
}

let workerHasNoSidecar = false;
const signalOrigins = new Map<string, DataPort>();

export function resetSidecarPresenceForTests(): void {
  workerHasNoSidecar = false;
  signalOrigins.clear();
  sidecarFeedbackEpochs.clear();
  deletedConversationFeedbackEpochs.clear();
  clearFeedbackEpoch = 0;
}

/** Network or sidecar-proxy failures are transport failures; application errors are not. */
export function isTransportFailure(error: unknown): boolean {
  if (error instanceof StudioApiError) {
    // A Worker-generated failure says so with `origin: "proxy"`; a sidecar's
    // own structured 502 keeps `fromSidecar` and stays an application error.
    if (error.error.origin === "proxy") {
      if (error.error.retryable === false) {
        workerHasNoSidecar = true;
      }
      return true;
    }
    return (
      (error.status === 502 || error.status === 503 || error.status === 504) &&
      !error.fromSidecar
    );
  }
  if (error instanceof TypeError) {
    return true;
  }
  if (error && typeof error === "object") {
    const named = error as { name?: string; message?: string };
    if (
      named.name === "NetworkError" ||
      named.name === "TimeoutError" ||
      named.name === "AbortError"
    ) {
      return true;
    }
    if (typeof named.message === "string" && /timed out/i.test(named.message)) {
      return true;
    }
  }
  return false;
}

/** How long the boot config request may hang before boot stops waiting on it. */
const CONFIG_TIMEOUT_MS = 1_200;

/** Map an HTTP status the sidecar/worker returned (with no body) to a code. */
function codeForStatus(status: number): string {
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status === 422 || status === 400) return "validation";
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 429) return "rate_limit";
  if (status === 502 || status === 503) return "mcp_unreachable";
  if (status >= 500) return "internal";
  return "internal";
}

const MESSAGE_FOR_CODE: Partial<Record<string, string>> = {
  mcp_unreachable: "The local Studio service isn't responding.",
  not_found: "That resource wasn't found.",
  validation: "The request was invalid.",
  conflict: "That conflicts with the current state.",
  rate_limit: "You're moving too fast.",
  unauthorized: "You're not authorized.",
};

const SUGGESTION_FOR_CODE: Partial<Record<string, string>> = {
  mcp_unreachable:
    "Start it with  uv run python scripts/dev.py  and try again.",
  not_found: "Check the identifier and try again.",
  validation: "Fix the input and try again.",
  conflict: "Reload and try again.",
  rate_limit: "Wait a moment, then retry.",
  unauthorized: "Check your credentials and try again.",
};

const RETRYABLE_FOR_CODE: Partial<Record<string, boolean>> = {
  mcp_unreachable: true,
  rate_limit: true,
};

function retryableForCode(code: string): boolean {
  return RETRYABLE_FOR_CODE[code] ?? false;
}

/** Describe a non-ok response the sidecar/worker returned. */
function describeStatus(status: number): StudioError {
  const code = codeForStatus(status);
  return {
    code,
    message: MESSAGE_FOR_CODE[code] ?? `Request failed (${status})`,
    suggestion: SUGGESTION_FOR_CODE[code],
    retryable: retryableForCode(code),
  };
}

/** Turn anything thrown into the shared error shape. */
export function asStudioError(error: unknown): StudioError {
  if (error instanceof StudioApiError) {
    return error.error;
  }
  // A local BFF failure already carries a code the UI can branch on — most
  // importantly `storage_full`, which must not be flattened into "internal".
  if (error instanceof BffError) {
    return error.studioError;
  }
  // A network-level failure means the sidecar (or the Worker that fronts it)
  // never answered: frame it as a sidecar problem with a path back, not a
  // generic "something went wrong".
  if (error instanceof TypeError || (error instanceof Error && /fetch failed|network error/i.test(error.message))) {
    return {
      code: "mcp_unreachable",
      message: MESSAGE_FOR_CODE.mcp_unreachable ?? "The local Studio service isn't responding.",
      suggestion: SUGGESTION_FOR_CODE.mcp_unreachable,
      retryable: RETRYABLE_FOR_CODE.mcp_unreachable ?? true,
    };
  }
  if (error instanceof Error) {
    return {
      code: "internal",
      message: error.message || "Something went wrong.",
      retryable: false,
    };
  }
  return {
    code: "internal",
    message: "Something went wrong.",
    retryable: false,
  };
}

export function getStudioToken(): string | null {
  if (typeof localStorage === "undefined") {
    return null;
  }
  return localStorage.getItem(STUDIO_TOKEN_KEY);
}

/**
 * The session decides which credential a call carries, so adding accounts later
 * changes one implementation instead of every call site (#1294).
 */
const sidecarSession = new LocalAnonymousSession();

/** Headers attaching the sidecar credential to every sidecar call. */
export function authHeaders(): HeadersInit {
  return sidecarSession.headers("sidecar");
}

async function studioError(response: Response): Promise<StudioApiError> {
  let body: { error?: StudioError; detail?: string };
  try {
    body = (await response.json()) as { error?: StudioError; detail?: string };
  } catch {
    body = {};
  }

  if (body.error && typeof body.error === "object" && typeof body.error.code === "string") {
    return new StudioApiError(
      {
        ...body.error,
        retryable: body.error.retryable ?? false,
        message: body.error.message || `Request failed (${response.status})`,
      },
      response.status,
      true,
    );
  }
  if (typeof body.detail === "string" && body.detail) {
    const code = codeForStatus(response.status);
    return new StudioApiError(
      {
        code,
        message: body.detail,
        suggestion: SUGGESTION_FOR_CODE[code],
        retryable: retryableForCode(code),
      },
      response.status,
      false,
    );
  }
  const described = describeStatus(response.status);
  return new StudioApiError(described, response.status, false);
}

/**
 * A static host answers an unknown `/api` route with the SPA shell and status
 * 200, so `response.ok` alone cannot tell a payload from an HTML document.
 * Anything that came back as HTML is transport, not an answer: throwing a
 * `TypeError` sends it down the same fallback path as a dropped connection.
 * A missing content type is accepted, because only an explicit HTML header
 * proves the response was not the API's.
 */
function ensureApiPayload(response: Response): void {
  const contentType = response.headers.get("Content-Type");
  if (contentType && contentType.toLowerCase().includes("text/html")) {
    throw new TypeError(`Expected an API payload, got ${contentType}`);
  }
}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(apiUrl(path), {
    headers: { Accept: "application/json", ...authHeaders() },
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    const error = await studioError(response);
    recordStudioError(error.error, path);
    throw error;
  }
  ensureApiPayload(response);
  return (await response.json()) as T;
}

async function sendJson<T>(
  method: "POST" | "PATCH" | "PUT",
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(apiUrl(path), {
    method,
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      ...headers,
      ...authHeaders(),
    },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) {
    const error = await studioError(response);
    recordStudioError(error.error, path);
    throw error;
  }
  ensureApiPayload(response);
  return (await response.json()) as T;
}

async function postJson<T>(
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<T> {
  return sendJson<T>("POST", path, body, headers, signal);
}

async function putJson<T>(path: string, body: unknown): Promise<T> {
  return sendJson<T>("PUT", path, body);
}

async function deleteJson<T>(path: string): Promise<T> {
  const response = await fetch(apiUrl(path), {
    method: "DELETE",
    headers: { Accept: "application/json", ...authHeaders() },
  });
  if (!response.ok) {
    const error = await studioError(response);
    recordStudioError(error.error, path);
    throw error;
  }
  ensureApiPayload(response);
  return (await response.json()) as T;
}

async function withLocal<T>(
  sidecar: () => Promise<T>,
  local: (bff: Awaited<ReturnType<typeof getStudioBff>>) => Promise<T>,
): Promise<T> {
  // The port is chosen once per runtime, so a hosted page with no sidecar never
  // pays for a doomed `/api` call before falling back.
  if (currentDataPort() === "local") {
    return local(await getStudioBff());
  }
  try {
    return await sidecar();
  } catch (error) {
    // Application failures from the sidecar are real failures; only transport
    // failures fall through to the local BFF.
    if (!isTransportFailure(error)) {
      throw error;
    }
    const bff = await getStudioBff();
    return local(bff);
  }
}

/**
 * A write that goes to the sidecar when it answers and to the local store, plus
 * the outbox, when it does not.
 *
 * The returned record carries `pending: true` when the write was queued rather
 * than acknowledged, so the caller can show a receipt that says where the change
 * lives. When the selected port is `local` there is nothing to sync to, so the
 * write is stored directly and returns `pending: false`. A sidecar that answers
 * with an application error (400/401/409) is a real failure and is rethrown
 * untouched — the fallback is for a sidecar that is not there, not for one that
 * refused.
 */
async function queuedWrite<T>(
  sidecar: () => Promise<T>,
  local: (bff: Awaited<ReturnType<typeof getStudioBff>>) => Promise<T>,
  options: { queueable?: boolean } = {},
): Promise<T> {
  const queueable = options.queueable ?? true;
  // Nothing will sync when the browser is primary, so the write is not queued
  // and the receipt must not promise a sync that can never happen.
  if (currentDataPort() === "local") {
    const record = await local(await getStudioBff());
    return recordWriteDestination({ ...record, pending: false } as T, "local");
  }
  try {
    return recordWriteDestination(await sidecar(), "sidecar");
  } catch (error) {
    if (!isTransportFailure(error)) {
      throw error;
    }
    const bff = await getStudioBff();
    const record = await local(bff);
    // `pending` rides along on the record so the caller's receipt can say where
    // the change lives; it is not part of the entity the sidecar returns.
    // Writes with no outbox entity (`queueable: false`, such as local signal
    // read/dismiss) stay local-only and must never report `pending: true`.
    const destination: DataPort = queueable && hasSyncTarget() ? "sidecar" : "local";
    return recordWriteDestination(
      { ...record, pending: destination === "sidecar" } as T,
      destination,
    );
  }
}

/** Overlay the writes still queued on this device onto a canvas read. */
async function overlayPending(canvas: CanvasData): Promise<CanvasData> {
  // When there is no sync target, the local store already holds the
  // authoritative canvas; overlaying retained outbox rows from an earlier
  // sidecar session would resurrect locally deleted records.
  if (!hasSyncTarget()) {
    return canvas;
  }
  const bff = await getStudioBff();
  return applyPendingWrites(canvas, await bff.listOutbox());
}

export async function fetchConfig(): Promise<StudioConfig> {
  // Configuration is a convenience, not a gate: a proxy that accepts the
  // connection and never answers must not hold the first screen. Bound it and
  // let the caller fall back to the defaults it already has.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONFIG_TIMEOUT_MS);
  try {
    const body = await getJson<{ defaults: StudioConfig }>("/api/config", controller.signal);
    return body.defaults;
  } finally {
    clearTimeout(timer);
  }
}

/** Whether the sidecar holds a model key, and when it was set. Never the value. */
export interface ModelKeyStatus {
  configured: boolean;
  set_at: string | null;
}

export function fetchModelKeyStatus(): Promise<ModelKeyStatus> {
  return getJson<ModelKeyStatus>("/api/settings/model-key");
}

/** Store a model key once. The response reports its state, not its value. */
export async function saveModelKey(value: string): Promise<ModelKeyStatus> {
  const response = await fetch(apiUrl("/api/settings/model-key"), {
    method: "PUT",
    headers: { "Content-Type": "application/json", Accept: "application/json", ...authHeaders() },
    body: JSON.stringify({ value }),
  });
  if (!response.ok) {
    const error = await studioError(response);
    recordStudioError(error.error, "/api/settings/model-key");
    throw error;
  }
  ensureApiPayload(response);
  return (await response.json()) as ModelKeyStatus;
}

export interface SidecarDiagnostics {
  version: string;
  python: string;
  db: {
    name: string;
    size_bytes: number;
    integrity: string;
    counts: { jobs: number; outcomes: number; evidence: number; observations: number };
  };
  migrations: Record<string, string>;
  capabilities: unknown[];
}

export function fetchDiagnostics(): Promise<SidecarDiagnostics> {
  return getJson<SidecarDiagnostics>("/api/diagnostics");
}

export function fetchChangelog(): Promise<ChangelogData> {
  return withLocal(
    () => getJson<ChangelogData>("/api/changelog"),
    (bff) => bff.fetchChangelog(),
  );
}

export async function fetchCanvas(mcpUrl: string): Promise<CanvasData> {
  const canvas = await withLocal(
    () => getJson<CanvasData>(`/api/canvas?mcp_url=${encodeURIComponent(mcpUrl)}`),
    (bff) => bff.data.fetchCanvas(),
  );
  // A queued write has not reached the sidecar, so a read that answered from it
  // would erase the optimistic edit. Overlay the outbox on every read path.
  return overlayPending(canvas);
}

/** True while a full origin has paused every local write. */
export async function isStorageFull(): Promise<boolean> {
  const bff = await getStudioBff();
  return bff.storageFull;
}

/** Notify when the store pauses or resumes writes. Returns the unsubscribe. */
export async function subscribeStorageFull(listener: () => void): Promise<() => void> {
  const bff = await getStudioBff();
  return bff.subscribeStorageFull(listener);
}

export function healthMcp(mcpUrl: string): Promise<McpHealth> {
  return postJson<McpHealth>("/api/health/mcp", { mcp_url: mcpUrl });
}

async function directModelsRequest(config: {
  base_url: string;
  api_key: string;
}): Promise<Response> {
  const base = config.base_url.trim().replace(/\/+$/, "");
  const headers: Record<string, string> = { Accept: "application/json" };
  if (config.api_key.trim()) {
    headers.Authorization = `Bearer ${config.api_key.trim()}`;
  }
  return fetch(`${base}/models`, {
    method: "GET",
    headers,
    signal: AbortSignal.timeout(5000),
  });
}

function browserOriginClass(): "device" | "hosted" {
  return typeof window !== "undefined" && isPrivateHost(window.location.hostname)
    ? "device"
    : "hosted";
}

function isMissingSidecarError(error: unknown): boolean {
  if (error instanceof StudioApiError) {
    // A Cloudflare Worker with no SIDECAR_URL returns 502 with origin: "proxy"
    // and retryable: false; a dead/unreachable proxy (502/503/504 or
    // retryable: true) is a transport failure that must surface to the probe
    // circuit breaker instead of falling through.
    return error.error.origin === "proxy" && error.error.retryable === false;
  }
  return isTransportFailure(error);
}

export async function healthLlm(config: {
  base_url: string;
  api_key: string;
  model: string;
}): Promise<LlmHealth> {
  try {
    return await postJson<LlmHealth>("/api/health/llm", config);
  } catch (error) {
    if (!isMissingSidecarError(error)) {
      throw error;
    }
    const reachability = endpointReachability(config, { originClass: browserOriginClass() });
    if (reachability === "device-only") {
      return {
        healthy: false,
        message: "This endpoint is on your machine and cannot be reached from a hosted page.",
      };
    }
    // The shipped sidecar placeholder is not an endpoint the browser may call
    // directly: it names the local proxy, and a public URL with no key is not
    // configured either. Say so instead of probing localhost or sending an
    // unauthenticated request (#1698).
    if (
      !isEndpointConfigured({
        base_url: config.base_url,
        api_key: config.api_key,
        model: config.model || "probe",
      })
    ) {
      return { healthy: false, message: "No model endpoint configured." };
    }
    const res = await directModelsRequest(config);
    if (res.ok) {
      return { healthy: true, message: "Reachable directly from this browser." };
    }
    return { healthy: false, message: `Model endpoint returned ${res.status}.` };
  }
}

/**
 * The model ids the configured backend serves.
 *
 * Uses the sidecar when available, and falls back to querying a
 * browser-reachable OpenAI-compatible `/models` endpoint directly.
 */
export function fetchModels(config: {
  base_url: string;
  api_key: string;
}): Promise<ModelList> {
  return withLocal(
    () => postJson<ModelList>("/api/models", config),
    async () => {
      const reachability = endpointReachability(
        { ...config, model: "probe" },
        { originClass: browserOriginClass() },
      );
      if (reachability === "device-only") {
        return { models: [], error: null };
      }
      // Same guard as the health probe: the sidecar placeholder and an
      // unconfigured public URL must not become a direct request (#1698).
      if (
        !isEndpointConfigured({
          base_url: config.base_url,
          api_key: config.api_key,
          model: "probe",
        })
      ) {
        return { models: [], error: null };
      }
      const res = await directModelsRequest(config);
      if (!res.ok) {
        return { models: [], error: `Model endpoint returned ${res.status}.` };
      }
      const body = (await res.json()) as { data?: Array<{ id?: unknown }> };
      const models = Array.isArray(body.data)
        ? body.data.map((item) => item?.id).filter((id): id is string => typeof id === "string")
        : [];
      return { models, error: null };
    },
  );
}

export function fetchModelCatalog(): Promise<import("../types").ModelCatalog> {
  return getJson<import("../types").ModelCatalog>("/api/models/catalog");
}

export function updateModelPreferences(patch: {
  selection?: string;
  provider_priority?: string[];
  custom_provider?: import("../types").CustomProviderConfig;
  custom_api_key?: string;
}): Promise<import("../types").ModelCatalog> {
  return putJson<import("../types").ModelCatalog>("/api/models/preferences", patch);
}

export function saveProviderKey(
  providerId: string,
  value: string,
): Promise<{ provider_id: string; configured: boolean; set_at: string | null }> {
  return putJson<{ provider_id: string; configured: boolean; set_at: string | null }>(
    `/api/providers/${encodeURIComponent(providerId)}/key`,
    { value },
  );
}

export function deleteProviderKey(
  providerId: string,
): Promise<{ provider_id: string; configured: boolean; set_at: string | null }> {
  return deleteJson<{ provider_id: string; configured: boolean; set_at: string | null }>(
    `/api/providers/${encodeURIComponent(providerId)}/key`,
  );
}

export function addStep(payload: AddStepPayload): Promise<Step> {
  return queuedWrite<Step>(
    () => postJson<Step>("/api/steps", payload),
    (bff) =>
      bff.addStep({ job_id: payload.job_id, name: payload.name, order: payload.order }),
  );
}

const CAPTURE_REQUEST_TIMEOUT_MS = 10_000;

function captureTimeoutSignal(): AbortSignal | undefined {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(CAPTURE_REQUEST_TIMEOUT_MS);
  }
  return undefined;
}

export function addOutcome(
  payload: AddOutcomePayload,
  options: { idempotencyKey?: string; jobSnapshot?: Job } = {},
): Promise<Outcome> {
  const idempotencyKey = options.idempotencyKey ?? payload.idempotency_key;
  const { idempotency_key: _ignoredKey, ...body } = payload;
  void _ignoredKey;
  const headers: Record<string, string> = idempotencyKey
    ? { "Idempotency-Key": idempotencyKey }
    : {};
  return queuedWrite<Outcome>(
    () => postJson<Outcome>("/api/outcomes", body, headers),
    (bff) =>
      bff.addOutcome({
        job_id: payload.job_id,
        statement: payload.statement,
        importance: payload.importance,
        satisfaction: payload.satisfaction,
        // Keep the destination with the queued record: the background drain
        // sends the payload it stored, and the MCP backend refuses a capture
        // that names no server.
        ...(payload.mcp_url ? { mcp_url: payload.mcp_url } : {}),
        ...(payload.step_id !== undefined ? { step_id: payload.step_id } : {}),
        ...(idempotencyKey ? { idempotencyKey } : {}),
        ...(options.jobSnapshot ? { jobSnapshot: options.jobSnapshot } : {}),
      }),
  );
}

/**
 * Send one queued capture. The record's `id` is its idempotency key, minted at
 * capture time, so a replay after a lost response carries the same key and the
 * sidecar stores one record rather than two. The key travels in the standard
 * `Idempotency-Key` header; a sidecar that does not honour it yet still sees
 * the same body on a replay. The fetch is bounded so a stalled socket cannot
 * hold the shared outbox drain lock indefinitely.
 */
export function sendQueuedCapture(record: OutboxRecord, mcpUrl: string): Promise<Outcome> {
  const payload = record.payload as {
    job_id: string;
    statement: string;
    importance: number | null;
    satisfaction: number | null;
    step_id?: string | null;
    mcp_url?: string;
  };
  return postJson<Outcome>(
    "/api/outcomes",
    {
      mcp_url: payload.mcp_url ?? mcpUrl,
      job_id: payload.job_id,
      statement: payload.statement,
      importance: payload.importance ?? undefined,
      satisfaction: payload.satisfaction ?? undefined,
      step_id: payload.step_id ?? undefined,
    },
    { "Idempotency-Key": record.id },
    captureTimeoutSignal(),
  );
}

export function createJob(payload: CreateJobPayload): Promise<Job> {
  return queuedWrite<Job>(
    () => postJson<Job>("/api/jobs", payload),
    (bff) => bff.createJob({ name: payload.name, description: payload.description }),
  );
}

export function updateJob(
  jobId: string,
  payload: { name?: string; description?: string; mcp_url: string },
): Promise<Job> {
  return queuedWrite<Job>(
    () => sendJson<Job>("PATCH", `/api/jobs/${encodeURIComponent(jobId)}`, payload),
    (bff) => bff.updateJob(jobId, { name: payload.name, description: payload.description }),
  );
}

export function deleteJob(jobId: string, mcpUrl: string): Promise<{ deleted: string }> {
  return queuedWrite<{ deleted: string }>(
    () =>
      deleteJson<{ deleted: string }>(
        `/api/jobs/${encodeURIComponent(jobId)}?mcp_url=${encodeURIComponent(mcpUrl)}`,
      ),
    (bff) => bff.deleteJob(jobId),
  );
}

export function updateStep(
  stepId: string,
  payload: { name?: string; order?: number; mcp_url: string },
): Promise<Step> {
  return queuedWrite<Step>(
    () => sendJson<Step>("PATCH", `/api/steps/${encodeURIComponent(stepId)}`, payload),
    (bff) => bff.updateStep(stepId, { name: payload.name, order: payload.order }),
  );
}

export function deleteStep(stepId: string, mcpUrl: string): Promise<{ deleted: string }> {
  return queuedWrite<{ deleted: string }>(
    () =>
      deleteJson<{ deleted: string }>(
        `/api/steps/${encodeURIComponent(stepId)}?mcp_url=${encodeURIComponent(mcpUrl)}`,
      ),
    (bff) => bff.deleteStep(stepId),
  );
}

export function updateOutcome(
  outcomeId: string,
  payload: {
    statement?: string;
    importance?: number;
    satisfaction?: number;
    importance_n?: number | null;
    satisfaction_n?: number | null;
    score_method?: "estimate" | "survey" | "import";
    note?: string | null;
    mcp_url: string;
  },
): Promise<Outcome> {
  return queuedWrite<Outcome>(
    () =>
      sendJson<Outcome>(
        "PATCH",
        `/api/outcomes/${encodeURIComponent(outcomeId)}`,
        payload,
      ),
    (bff) =>
      bff.updateOutcome(outcomeId, {
        statement: payload.statement,
        importance: payload.importance,
        satisfaction: payload.satisfaction,
        note: payload.note,
        importance_n: payload.importance_n,
        satisfaction_n: payload.satisfaction_n,
        score_method: payload.score_method,
      }),
  );
}

export interface OutcomeSearchParams {
  text?: string;
  stage?: string;
  confidence?: string;
  minScore?: number;
  jobId?: string;
  limit?: number;
  offset?: number;
}

export interface OutcomeSearchResult {
  items: Outcome[];
  total: number;
  facets: {
    stage: Record<string, number>;
    stage_total?: number;
    theme: Record<string, number>;
    confidence: Record<string, number>;
  };
}

/** Narrow the outcome library at the store (#680), not the loaded page. */
export function searchOutcomes(
  params: OutcomeSearchParams,
  mcpUrl: string,
): Promise<OutcomeSearchResult> {
  const query = new URLSearchParams({ mcp_url: mcpUrl });
  if (params.text) query.set("text", params.text);
  if (params.stage) query.set("stage", params.stage);
  if (params.confidence) query.set("confidence", params.confidence);
  if (params.minScore !== undefined) query.set("min_score", String(params.minScore));
  if (params.jobId) query.set("job_id", params.jobId);
  if (params.limit !== undefined) query.set("limit", String(params.limit));
  if (params.offset) query.set("offset", String(params.offset));
  return getJson<OutcomeSearchResult>(`/api/outcomes/search?${query.toString()}`);
}

export function fetchOutcomeHistory(
  outcomeId: string,
  mcpUrl: string,
): Promise<ScoreSnapshot[]> {
  return withLocal(
    () =>
      getJson<{ result: ScoreSnapshot[] }>(
        `/api/outcomes/${encodeURIComponent(outcomeId)}/history?mcp_url=${encodeURIComponent(mcpUrl)}`,
      ).then((body) => body.result),
    (bff) => bff.data.listScoreHistory(outcomeId),
  );
}

/**
 * Fetch an outcome's stored band and its provenance. `band` is null when the
 * score carries no band at all — an estimate or an unscored outcome — which is
 * a distinct state from a zero-width band, so the caller must not treat null as
 * a tight band.
 *
 * A browser-only Studio records no survey band, so the local branch returns the
 * no-band value rather than fabricating an interval (#1288).
 */
export function fetchOutcomeInterval(
  outcomeId: string,
  mcpUrl: string,
): Promise<OutcomeInterval> {
  return withLocal(
    () =>
      getJson<{ result: OutcomeInterval }>(
        `/api/outcomes/${encodeURIComponent(outcomeId)}/interval?mcp_url=${encodeURIComponent(mcpUrl)}`,
      ).then((body) => body.result),
    () => Promise.resolve<OutcomeInterval>({ outcome_id: outcomeId, band: null }),
  );
}

/**
 * Fetch the paired survey inputs a stored band was reproduced from (B3.1).
 * `inputs` is null when no input set is retained — a legacy or aggregate-only
 * outcome — which is a distinct state from a retained set, so the caller must
 * not treat null as an empty response set.
 */
export function fetchOutcomeInputs(
  outcomeId: string,
  mcpUrl: string,
): Promise<OutcomeInputs> {
  return getJson<{ result: OutcomeInputs }>(
    `/api/outcomes/${encodeURIComponent(outcomeId)}/inputs?mcp_url=${encodeURIComponent(mcpUrl)}`,
  ).then((body) => body.result);
}

/** Fetch the alternatives recorded for a job (M2-07). */
export function fetchAlternatives(jobId: string, mcpUrl: string): Promise<Alternative[]> {
  return withLocal(
    () =>
      getJson<{ result: Alternative[] }>(
        `/api/alternatives?job_id=${encodeURIComponent(jobId)}&mcp_url=${encodeURIComponent(mcpUrl)}`,
      ).then((body) => body.result),
    (bff) => bff.alternatives.list(jobId),
  );
}

/** Record what a customer uses today for one job (M2-07). */
export function addAlternative(
  input: { job_id: string; name: string; kind: string; notes?: string; source_kind?: string },
  mcpUrl: string,
): Promise<Alternative> {
  return queuedWrite(
    () =>
      postJson<{ result: Alternative }>("/api/alternatives", {
        ...input,
        mcp_url: mcpUrl,
      }).then((body) => body.result),
    (bff) => bff.alternatives.add(input),
  );
}

export function deleteAlternative(
  alternativeId: string,
  mcpUrl: string,
): Promise<{ ok: boolean }> {
  return queuedWrite(
    () =>
      deleteJson<{ ok: boolean }>(
        `/api/alternatives/${encodeURIComponent(alternativeId)}?mcp_url=${encodeURIComponent(mcpUrl)}`,
      ),
    async (bff) => {
      await bff.alternatives.remove(alternativeId);
      return { ok: true };
    },
  );
}

/** Rate one alternative against one outcome with the customer's adequacy (M2-07). */
export function linkAlternative(
  outcomeId: string,
  input: { alternative_id: string; adequacy: number; usage_n?: number; note?: string },
  mcpUrl: string,
): Promise<AlternativeLink> {
  return queuedWrite(
    () =>
      postJson<{ result: AlternativeLink }>(
        `/api/outcomes/${encodeURIComponent(outcomeId)}/alternatives`,
        { ...input, mcp_url: mcpUrl },
      ).then((body) => body.result),
    (bff) => bff.alternatives.link(outcomeId, input),
  );
}

export function unlinkAlternative(
  outcomeId: string,
  alternativeId: string,
  mcpUrl: string,
): Promise<{ ok: boolean }> {
  return queuedWrite(
    () =>
      deleteJson<{ ok: boolean }>(
        `/api/outcomes/${encodeURIComponent(outcomeId)}/alternatives/${encodeURIComponent(alternativeId)}?mcp_url=${encodeURIComponent(mcpUrl)}`,
      ),
    async (bff) => {
      await bff.alternatives.unlink(outcomeId, alternativeId);
      return { ok: true };
    },
  );
}

/** The alternatives recorded for one outcome, each with its adequacy link (M2-07). */
export function fetchOutcomeAlternatives(
  outcomeId: string,
  mcpUrl: string,
): Promise<OutcomeAlternative[]> {
  return withLocal(
    () =>
      getJson<{ result: OutcomeAlternative[] }>(
        `/api/outcomes/${encodeURIComponent(outcomeId)}/alternatives?mcp_url=${encodeURIComponent(mcpUrl)}`,
      ).then((body) => body.result),
    (bff) => bff.alternatives.outcomeAlternatives(outcomeId),
  );
}

/** Whether an existing solution is recorded for an outcome (M2-07). */
export function fetchExistingSolution(
  outcomeId: string,
  mcpUrl: string,
): Promise<ExistingSolution> {
  return withLocal(
    () =>
      getJson<{ result: { outcome_id: string; existing_solution: ExistingSolution } }>(
        `/api/outcomes/${encodeURIComponent(outcomeId)}/existing-solution?mcp_url=${encodeURIComponent(mcpUrl)}`,
      ).then((body) => body.result.existing_solution),
    (bff) => bff.alternatives.existingSolution(outcomeId),
  );
}

/** Every recorded alternative for one job, with its outcome and link (M2-07.2). */
export function fetchAlternativeLinks(
  jobId: string,
  mcpUrl: string,
): Promise<OutcomeAlternativeLink[]> {
  return withLocal(
    () =>
      getJson<{ result: OutcomeAlternativeLink[] }>(
        `/api/alternative-links?job_id=${encodeURIComponent(jobId)}&mcp_url=${encodeURIComponent(mcpUrl)}`,
      ).then((body) => body.result),
    (bff) => bff.alternatives.links(jobId),
  );
}

export function deleteOutcome(outcomeId: string, mcpUrl: string): Promise<{ deleted: string }> {
  return queuedWrite<{ deleted: string }>(
    () =>
      deleteJson<{ deleted: string }>(
        `/api/outcomes/${encodeURIComponent(outcomeId)}?mcp_url=${encodeURIComponent(mcpUrl)}`,
      ),
    (bff) => bff.deleteOutcome(outcomeId),
  );
}

/**
 * Score one or more outcomes in a single call, one result per item.
 *
 * This is the same route `odi score` drives, so a click and a keypress reach
 * the same store. The Studio sends one item at a time to keep the pass
 * sequential — the endpoint accepts a list, but a client-side queue would need
 * its own per-item error handling and undo and would then disagree with the
 * CLI. A refusal lands in that item's result and never throws away the batch.
 */
export function scoreOutcomes(
  items: ScoreOutcomePayload[],
  mcpUrl: string,
): Promise<ScoreBatchResponse> {
  const query = mcpUrl ? `?mcp_url=${encodeURIComponent(mcpUrl)}` : "";
  return postJson<ScoreBatchResponse>(`/api/outcomes/score-batch${query}`, items);
}

/**
 * Import a transcript the composer attached, through the shared importer.
 *
 * The browser sends the extracted text plus the attachment's filename and
 * format, never a file: the same importer `odi interviews import` calls does
 * the parsing and the refusal, so a `.vtt` and an extensionless paste both land
 * as the same interview the CLI would produce.
 */
export function importInterview(
  payload: ImportInterviewPayload,
  mcpUrl?: string,
): Promise<ImportInterviewResult> {
  const query = mcpUrl ? `?mcp_url=${encodeURIComponent(mcpUrl)}` : "";
  return postJson<ImportInterviewResult>(
    `/api/interviews/import${query}`,
    mcpUrl ? { ...payload, mcp_url: mcpUrl } : payload,
  );
}

/**
 * The verbatim evidence behind one outcome. The count a surface shows is this
 * list's length, never a stored counter, so it cannot drift from the records.
 */
export function fetchOutcomeEvidence(
  outcomeId: string,
  mcpUrl?: string,
): Promise<{ ok: boolean; result: Evidence[] }> {
  const query = mcpUrl ? `?mcp_url=${encodeURIComponent(mcpUrl)}` : "";
  return withLocal(
    () =>
      getJson<{ ok: boolean; result: Evidence[] }>(
        `/api/outcomes/${encodeURIComponent(outcomeId)}/evidence${query}`,
      ),
    async (bff) => ({
      ok: true,
      result: await bff.data.listOutcomeEvidence(outcomeId),
    }),
  );
}

export function fetchConnectorCatalog(): Promise<ConnectorPreset[]> {
  return getJson<ConnectorPreset[]>("/api/connectors/catalog");
}

export function fetchConnectors(): Promise<ConnectorListItem[]> {
  return getJson<ConnectorListItem[]>("/api/connectors");
}

/**
 * Search the marketplace. `area` and `q` are server-side filters so a narrow
 * query does not depend on the page having fetched everything first.
 */
export async function fetchMarketplace(params: {
  q?: string;
  area?: string;
  limit?: number;
} = {}): Promise<MarketplaceSearch> {
  const search = new URLSearchParams();
  if (params.q) search.set("q", params.q);
  if (params.area) search.set("area", params.area);
  if (params.limit) search.set("limit", String(params.limit));
  const suffix = search.toString();
  return normalizeMarketplace(
    await getJson<Partial<MarketplaceSearch>>(
      `/api/marketplace/servers${suffix ? `?${suffix}` : ""}`,
    ),
  );
}

/** Editor's picks: the curated presets, recommended first. */
export async function fetchFeatured(limit = 6): Promise<MarketplaceSearch> {
  return normalizeMarketplace(
    await getJson<Partial<MarketplaceSearch>>(`/api/marketplace/featured?limit=${limit}`),
  );
}

/**
 * The local BFF fallback may answer with a subset of the search shape, so a
 * missing list becomes an empty one here rather than an undefined that callers
 * would have to guard at every read.
 */
function normalizeMarketplace(body: Partial<MarketplaceSearch>): MarketplaceSearch {
  return {
    listings: body.listings ?? [],
    areas: body.areas ?? {},
    cached: body.cached ?? false,
    types: body.types ?? [],
  };
}

export function addConnector(payload: AddConnectorPayload): Promise<ConnectorOperationResponse> {
  return postJson<ConnectorOperationResponse>("/api/connectors", payload);
}

export async function deleteConnector(name: string): Promise<ConnectorOperationResponse> {
  const response = await fetch(apiUrl(`/api/connectors/${encodeURIComponent(name)}`), {
    method: "DELETE",
    headers: { Accept: "application/json", ...authHeaders() },
  });
  if (!response.ok) {
    const error = await studioError(response);
    recordStudioError(error.error, `/api/connectors/${encodeURIComponent(name)}`);
    throw error;
  }
  return (await response.json()) as ConnectorOperationResponse;
}

export function checkConnectorHealth(name: string): Promise<ConnectorHealth> {
  return postJson<ConnectorHealth>(`/api/connectors/${encodeURIComponent(name)}/health`, {});
}
export type ChatEventHandler = (event: RawSseEvent) => void;

export async function streamChat(
  request: ChatStreamRequest,
  onEvent: ChatEventHandler,
  signal?: AbortSignal,
): Promise<void> {
  if (currentDataPort() === "local" || (workerHasNoSidecar && !request.base_url.trim())) {
    const bff = await getStudioBff();
    await bff.chat.stream(request, onEvent, signal);
    return;
  }

  // One parser per HTTP attempt: `resumeLoop` creates a fresh parser before
  // every GET so a partial frame from a dropped connection is never merged into
  // the next replay, and `drain` uses a fresh TextDecoder per HTTP response so
  // partial UTF-8 bytes from a dropped socket never corrupt the next stream (#344).
  let parser = createSseParser();
  let sawTerminal = false;
  const emit = (event: RawSseEvent) => {
    if (event.event === "message" || event.event === "error") {
      sawTerminal = true;
    }
    onEvent(event);
  };
  const resumable = () =>
    Boolean(request.assistant_id) && (parser.lastEventId !== null || parser.retryMs !== null);
  const flushEnd = () => {
    for (const event of parser.end()) {
      emit(event);
    }
  };
  const drain = async (body: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    const reader = body.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      for (const event of parser.push(decoder.decode(value, { stream: true }))) {
        emit(event);
      }
    }
    // Flush a split multi-byte character still held by the decoder; the
    // parser itself stays open in case this stream must be resumed.
    for (const event of parser.push(decoder.decode())) {
      emit(event);
    }
  };
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    });
  const abortedError = () => {
    const error = new Error("Aborted");
    error.name = "AbortError";
    return error;
  };
  const resumeLoop = async (): Promise<void> => {
    const resumeId = request.assistant_id ?? "";
    let resumeFrom = parser.lastEventId;
    const retryDelay = parser.retryMs ?? 1500;
    let failures = 0;
    for (;;) {
      if (signal?.aborted) {
        throw abortedError();
      }
      await sleep(retryDelay);
      if (signal?.aborted) {
        throw abortedError();
      }
      parser = createSseParser();
      try {
        const response = await fetch(apiUrl(`/api/chat/streams/${encodeURIComponent(resumeId)}`), {
          headers: {
            Accept: "text/event-stream",
            ...(resumeFrom ? { "Last-Event-ID": resumeFrom } : {}),
            ...authHeaders(),
          },
          signal,
        });
        if (!response.ok || !response.body) {
          throw await studioError(response);
        }
        ensureApiPayload(response);
        await drain(response.body);
        if (sawTerminal) {
          flushEnd();
          return;
        }
        // A resume GET that closes before a terminal frame was still cut short;
        // advance the cursor to the last complete frame and keep retrying.
        resumeFrom = parser.lastEventId ?? resumeFrom;
        failures += 1;
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          throw error;
        }
        resumeFrom = parser.lastEventId ?? resumeFrom;
        failures += 1;
      }
      if (failures >= 3) {
        emit({
          event: "error",
          data: {
            transport_exhausted: true,
            error: {
              code: "internal",
              message: "That reply could not be resumed.",
              suggestion: "Ask again — your question is still here.",
              retryable: true,
              request_id: null,
            },
            request_id: "",
          },
        });
        return;
      }
    }
  };

  try {
    const response = await fetch(apiUrl("/api/chat"), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        ...authHeaders(),
      },
      body: JSON.stringify({
        ...request,
        messages: request.messages.reduce<{
          id: string;
          role: "user" | "assistant";
          content: string;
          parent_id: string | null;
        }[]>((history, message) => {
          if (message.role === "notice") {
            return history;
          }
          const parent_id = history.at(-1)?.id ?? null;
          history.push({
            id: message.id,
            role: message.role,
            content: message.content,
            parent_id,
          });
          return history;
        }, []),
        attachments: request.attachments?.map((attachment) => ({
          name: attachment.name,
          content_type: attachment.contentType,
          size: attachment.size,
          ...(attachment.text ? { text: attachment.text } : {}),
          ...(attachment.dataUrl ? { data_url: attachment.dataUrl } : {}),
        })),
      }),
      signal,
    });

    if (!response.ok || !response.body) {
      throw await studioError(response);
    }

    ensureApiPayload(response);

    await drain(response.body);
    if (!sawTerminal && resumable()) {
      // The socket closed cleanly but no terminal frame arrived: resume
      // rather than report a turn that may still be running (#344).
      await resumeLoop();
      return;
    }
    flushEnd();
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw error;
    }
    if (!isTransportFailure(error)) {
      throw error;
    }
    if (sawTerminal) {
      flushEnd();
      return;
    }
    if (resumable()) {
      // The sidecar turn is resumable; starting a second answer in the
      // browser BFF would give the person two replies to one question.
      await resumeLoop();
      return;
    }
    const bff = await getStudioBff();
    await bff.chat.stream(request, onEvent, signal);
  }
}

/**
 * Rejoin a turn from the last event the client received (#424). It is a GET,
 * never a second POST: the sidecar replays only the frames after `lastEventId`,
 * so the accumulated answer continues instead of starting over.
 */
export async function resumeChatStream(
  assistantId: string,
  lastEventId: string,
  onEvent: ChatEventHandler,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch(apiUrl(`/api/chat/streams/${encodeURIComponent(assistantId)}`), {
    headers: {
      Accept: "text/event-stream",
      "Last-Event-ID": lastEventId,
      ...authHeaders(),
    },
    signal,
  });
  if (!response.ok || !response.body) {
    throw await studioError(response);
  }
  ensureApiPayload(response);
  const parser = createSseParser();
  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  let sawTerminal = false;
  const emit = (event: RawSseEvent) => {
    if (event.event === "message" || event.event === "error") {
      sawTerminal = true;
    }
    onEvent(event);
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      for (const event of parser.push(decoder.decode(value, { stream: true }))) {
        emit(event);
      }
    }
    for (const event of parser.push(decoder.decode())) {
      emit(event);
    }
    for (const event of parser.end()) {
      emit(event);
    }
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw error;
    }
    if (!isTransportFailure(error) || !sawTerminal) {
      throw error;
    }
    for (const event of parser.end()) {
      emit(event);
    }
  }
}

/**
 * Tell the sidecar to cancel a running resumable turn after an explicit user Stop.
 * Never called on passive socket drops so stream resumption stays intact (#344).
 */
export async function cancelChatStream(assistantId: string): Promise<void> {
  if (!assistantId || workerHasNoSidecar) {
    return;
  }
  try {
    await fetch(apiUrl(`/api/chat/streams/${encodeURIComponent(assistantId)}/cancel`), {
      method: "POST",
      headers: { ...authHeaders() },
      keepalive: true,
    });
  } catch {
    // Client reader was already aborted; best-effort stop avoids surfacing a
    // secondary error when the sidecar itself is unreachable.
  }
}
/**
 * The signal inbox. Signals live in the shared store, so the CLI and the Studio
 * read the same feed; a browser-only Studio records the same kinds locally
 * instead, so the bell still fills (#1290).
 */
function buildSignalParams(
  mcpUrl: string,
  options: {
    unreadOnly?: boolean;
    limit?: number;
    subjectKind?: string;
    subjectIds?: string[];
  } = {},
): URLSearchParams {
  const params = new URLSearchParams({ mcp_url: mcpUrl });
  if (options.unreadOnly) {
    params.set("unread_only", "true");
  }
  if (options.limit !== undefined) {
    params.set("limit", String(options.limit));
  }
  if (options.subjectKind) {
    params.set("subject_kind", options.subjectKind);
  }
  for (const id of options.subjectIds ?? []) {
    params.append("subject_ids", id);
  }
  return params;
}

export async function fetchSignals(
  mcpUrl: string,
  options: {
    unreadOnly?: boolean;
    limit?: number;
    /** Narrow to one kind of subject, so a page reads one history. */
    subjectKind?: string;
    /** Read only these subjects; the filter applies before the page. */
    subjectIds?: string[];
  } = {},
): Promise<Signal[]> {
  if (options.subjectIds !== undefined && options.subjectIds.length === 0) {
    return [];
  }
  return withLocal(
    async () => {
      const params = buildSignalParams(mcpUrl, options);
      const rows = await getJson<Signal[]>(`/api/signals?${params.toString()}`);
      for (const row of rows) {
        signalOrigins.set(row.id, "sidecar");
      }
      return rows;
    },
    async (bff) => {
      const rows = await bff.signals.list(options);
      for (const row of rows) {
        signalOrigins.set(row.id, "local");
      }
      return rows;
    },
  );
}

/**
 * The latest finished run's briefing, or null when no run has ever finished.
 *
 * The route answers 204 for "none yet", which is not an error, so this reads
 * the response directly rather than going through `getJson`.
 */
export async function fetchLatestBriefing(): Promise<Briefing | null> {
  const response = await fetch(apiUrl("/api/briefings/latest"), {
    headers: { Accept: "application/json", ...authHeaders() },
  });
  if (response.status === 204) {
    return null;
  }
  if (!response.ok) {
    const error = await studioError(response);
    recordStudioError(error.error, "/api/briefings/latest");
    throw error;
  }
  return (await response.json()) as Briefing;
}

export async function fetchUnreadSignalCount(mcpUrl: string): Promise<number> {
  return withLocal(
    async () => {
      const body = await getJson<{ count: number }>(
        `/api/signals/unread-count?mcp_url=${encodeURIComponent(mcpUrl)}`,
      );
      return body.count;
    },
    (bff) => bff.signals.unreadCount(),
  );
}

/**
 * Fetch the catch-up feed and its full unread count from one chosen store,
 * so a partial transport failure never pairs sidecar rows with a local count.
 */
export async function fetchSignalInbox(
  mcpUrl: string,
  options: { unreadOnly?: boolean; limit?: number } = {},
): Promise<{ signals: Signal[]; unreadCount: number }> {
  return withLocal(
    async () => {
      const params = buildSignalParams(mcpUrl, options);
      const [rows, countBody] = await Promise.all([
        getJson<Signal[]>(`/api/signals?${params.toString()}`),
        getJson<{ count: number }>(
          `/api/signals/unread-count?mcp_url=${encodeURIComponent(mcpUrl)}`,
        ),
      ]);
      for (const row of rows) {
        signalOrigins.set(row.id, "sidecar");
      }
      return { signals: rows, unreadCount: countBody.count };
    },
    async (bff) => {
      const [rows, unreadCount] = await Promise.all([
        bff.signals.list(options),
        bff.signals.unreadCount(),
      ]);
      for (const row of rows) {
        signalOrigins.set(row.id, "local");
      }
      return { signals: rows, unreadCount };
    },
  );
}

async function writeSignalState(
  signalId: string,
  sidecar: () => Promise<Signal>,
  local: (bff: Awaited<ReturnType<typeof getStudioBff>>) => Promise<Signal>,
): Promise<Signal> {
  if (signalOrigins.get(signalId) === "local") {
    const bff = await getStudioBff();
    const record = await local(bff);
    return recordWriteDestination({ ...record, pending: false }, "local");
  }
  return queuedWrite(sidecar, local, { queueable: false });
}

export async function markSignalRead(signalId: string, mcpUrl: string): Promise<Signal> {
  return writeSignalState(
    signalId,
    () =>
      sendJson<Signal>("POST", `/api/signals/${encodeURIComponent(signalId)}/read`, {
        mcp_url: mcpUrl,
      }),
    (bff) => bff.signals.markRead(signalId),
  );
}

export async function dismissSignal(signalId: string, mcpUrl: string): Promise<Signal> {
  return writeSignalState(
    signalId,
    () =>
      sendJson<Signal>("POST", `/api/signals/${encodeURIComponent(signalId)}/dismiss`, {
        mcp_url: mcpUrl,
      }),
    (bff) => bff.signals.dismiss(signalId),
  );
}

export async function fetchSegments(mcpUrl: string, jobId?: string): Promise<Segment[]> {
  return withLocal(
    () => {
      const params = new URLSearchParams({ mcp_url: mcpUrl });
      if (jobId) {
        params.set("job_id", jobId);
      }
      return getJson<Segment[]>(`/api/segments?${params.toString()}`);
    },
    (bff) => bff.data.listSegments(jobId),
  );
}

/** The opened studies, or an empty list before any study has been opened. */
export async function fetchStudies(mcpUrl: string, jobId?: string): Promise<Study[]> {
  const params = new URLSearchParams({ mcp_url: mcpUrl });
  if (jobId) {
    params.set("job_id", jobId);
  }
  return getJson<Study[]>(`/api/studies?${params.toString()}`);
}

/** The recorded model runs for one wave, or an empty report when none. */
export async function fetchStudyUsage(
  mcpUrl: string,
  studyId: string,
): Promise<StudyUsageReport> {
  const params = new URLSearchParams({ mcp_url: mcpUrl });
  return getJson<StudyUsageReport>(
    `/api/studies/${encodeURIComponent(studyId)}/usage?${params.toString()}`,
  );
}

export async function fetchThemes(mcpUrl: string, jobId?: string): Promise<Theme[]> {
  const params = new URLSearchParams({ mcp_url: mcpUrl });
  if (jobId) {
    params.set("job_id", jobId);
  }
  return getJson<Theme[]>(`/api/themes?${params.toString()}`);
}

/** The recorded Stage 6 path, or null when no strategy has been proposed yet. */
export async function fetchStrategy(mcpUrl: string): Promise<Strategy | null> {
  return withLocal(
    () => {
      const params = new URLSearchParams({ mcp_url: mcpUrl });
      return getJson<Strategy | null>(`/api/strategy?${params.toString()}`);
    },
    (bff) => bff.data.getStrategy(),
  );
}

export async function proposeStrategy(mcpUrl: string, jobId?: string): Promise<Strategy> {
  return withLocal(
    () =>
      sendJson<Strategy>("POST", "/api/strategy/propose", {
        mcp_url: mcpUrl,
        job_id: jobId ?? null,
      }),
    (bff) => bff.data.proposeStrategy(jobId),
  );
}


export async function fetchMemory(subject?: {
  subject_type?: string;
  subject_id?: string;
}): Promise<Observation[]> {
  const query = new URLSearchParams();
  if (subject?.subject_type) {
    query.set("subject_type", subject.subject_type);
  }
  if (subject?.subject_id) {
    query.set("subject_id", subject.subject_id);
  }
  const suffix = query.toString() ? `?${query.toString()}` : "";
  return withLocal(
    () =>
      getJson<{ observations: Observation[] }>(
        `/api/memory/observations${suffix}`,
      ).then((body) => body.observations),
    (bff) => bff.memory.listObservations(false, subject),
  );
}

export interface AddObservationPayload {
  category?: ObservationCategory;
  text: string;
  data?: Record<string, unknown>;
  confidence?: number;
  /** Only a person confirms; the agent proposing a fact never sets this. */
  confirmed?: boolean;
  conversation_id?: string | null;
  source_message_id?: string | null;
  subject_type?: ObservationSubjectType | null;
  subject_id?: string | null;
}

export async function addObservation(payload: AddObservationPayload): Promise<Observation> {
  return withLocal(
    () =>
      postJson<{ observation: Observation }>("/api/memory/observations", payload).then(
        (body) => body.observation,
      ),
    (bff) =>
      bff.memory.addObservation({
        kind: payload.category ?? "other",
        text: payload.text,
        data: payload.data,
        confidence: payload.confidence,
        confirmed: payload.confirmed,
      }),
  );
}

export interface UpdateObservationPayload {
  text?: string;
  status?: ObservationStatus;
  category?: ObservationCategory;
  data?: Record<string, unknown>;
  confidence?: number;
}

export async function updateObservation(
  observationId: string,
  payload: UpdateObservationPayload,
): Promise<Observation> {
  return withLocal(
    () =>
      sendJson<{ observation: Observation }>(
        "PATCH",
        `/api/memory/observations/${encodeURIComponent(observationId)}`,
        payload,
      ).then((body) => body.observation),
    (bff) => bff.memory.updateObservation(observationId, payload),
  );
}

export function deleteObservation(observationId: string): Promise<{ ok: boolean }> {
  return withLocal(
    () => deleteJson<{ ok: boolean }>(`/api/memory/observations/${encodeURIComponent(observationId)}`),
    async (bff) => bff.memory.deleteObservation(observationId),
  );
}

export async function clearMemory(): Promise<{ ok: boolean }> {
  let viaSidecar = false;
  const result = await withLocal(
    async () => {
      const body = await deleteJson<{ ok: boolean }>("/api/memory");
      viaSidecar = true;
      return body;
    },
    async (bff) => bff.memory.clearMemory(),
  );
  clearFeedbackEpoch += 1;
  if (viaSidecar) {
    await clearMirroredFeedback();
  }
  localBriefRevision += 1;
  try {
    globalThis.localStorage?.removeItem(LOCAL_BRIEF_KEY);
    globalThis.localStorage?.removeItem(LOCAL_BRIEF_PENDING_KEY);
  } catch {
    /* best-effort cleanup */
  }
  return result;
}

/** Every thread the PM can reopen, most recently touched first. */
export async function listConversations(): Promise<ConversationSummary[]> {
  return withLocal(
    () =>
      getJson<{ conversations: ConversationSummary[] }>("/api/conversations").then(
        (body) => body.conversations,
      ),
    (bff) => bff.memory.listConversations(),
  );
}

export function fetchSettings(): Promise<SettingsSummary> {
  return getJson<SettingsSummary>("/api/settings");
}

export function saveSettings(payload: {
  base_url: string;
  model: string;
  mcp_url: string;
  /** Omitted or null leaves the stored key alone; a value replaces it. */
  api_key?: string | null;
}): Promise<SettingsSummary> {
  return postJson<SettingsSummary & { settings?: SettingsSummary }>(
    "/api/settings",
    payload,
  ).then(
    // The sidecar answers with the summary itself; a proxy that wraps it in
    // `{ settings }` is the other shape the same call can take.
    (body) => body.settings ?? body,
  );
}

const LOCAL_BRIEF_KEY = "agentic_odi_studio_brief_v1";
const LOCAL_BRIEF_PENDING_KEY = "agentic_odi_studio_brief_pending_v1";
let localBriefRevision = 0;

function readLocalBrief(): StudioBrief | null {
  try {
    const raw = globalThis.localStorage?.getItem(LOCAL_BRIEF_KEY);
    return raw ? (JSON.parse(raw) as StudioBrief) : null;
  } catch {
    return null;
  }
}

/** The brief the CLI and MCP server also read; `localStorage` holds it in standalone web mode. */
export async function fetchBrief(): Promise<StudioBrief | null> {
  return withLocal(
    async () => {
      let pending: boolean;
      try {
        pending = globalThis.localStorage?.getItem(LOCAL_BRIEF_PENDING_KEY) === "1";
      } catch {
        pending = false;
      }
      if (pending) {
        let capturedRaw: string | null;
        try {
          capturedRaw = globalThis.localStorage?.getItem(LOCAL_BRIEF_KEY) ?? null;
        } catch {
          capturedRaw = null;
        }
        const capturedRevision = localBriefRevision;
        const localBrief = readLocalBrief();
        if (localBrief) {
          try {
            const synced = await putJson<{ brief: StoredBrief | null }>("/api/brief", localBrief);
            let currentRaw: string | null;
            try {
              currentRaw = globalThis.localStorage?.getItem(LOCAL_BRIEF_KEY) ?? null;
            } catch {
              currentRaw = null;
            }
            if (localBriefRevision === capturedRevision && currentRaw === capturedRaw) {
              try {
                globalThis.localStorage?.removeItem(LOCAL_BRIEF_PENDING_KEY);
              } catch {
                /* best-effort cleanup */
              }
              return synced.brief ? toBrief(synced.brief) : localBrief;
            }
            return readLocalBrief();
          } catch {
            return readLocalBrief() ?? localBrief;
          }
        }
      }
      const capturedRevision = localBriefRevision;
      const body = await getJson<{ brief: StoredBrief | null }>("/api/brief");
      const remote = body.brief ? toBrief(body.brief) : null;
      let pendingAfterGet: boolean;
      try {
        pendingAfterGet = globalThis.localStorage?.getItem(LOCAL_BRIEF_PENDING_KEY) === "1";
      } catch {
        pendingAfterGet = false;
      }
      if (localBriefRevision !== capturedRevision || pendingAfterGet) {
        return pendingAfterGet ? (readLocalBrief() ?? remote) : remote;
      }
      if (remote) {
        try {
          globalThis.localStorage?.setItem(LOCAL_BRIEF_KEY, JSON.stringify(remote));
        } catch {
          /* best-effort local cache */
        }
      }
      return remote;
    },
    async () => readLocalBrief(),
  );
}

export function saveBrief(brief: StudioBrief): Promise<StudioBrief | null> {
  const capturedRevision = localBriefRevision;
  return withLocal(
    () =>
      putJson<{ brief: StoredBrief | null }>("/api/brief", brief).then((body) => {
        if (localBriefRevision === capturedRevision) {
          try {
            globalThis.localStorage?.removeItem(LOCAL_BRIEF_PENDING_KEY);
          } catch {
            /* best-effort cleanup */
          }
        }
        return body.brief ? toBrief(body.brief) : null;
      }),
    async () => {
      localBriefRevision += 1;
      try {
        globalThis.localStorage?.setItem(LOCAL_BRIEF_KEY, JSON.stringify(brief));
        globalThis.localStorage?.setItem(LOCAL_BRIEF_PENDING_KEY, "1");
      } catch {
        /* best-effort local copy */
      }
      return brief;
    },
  );
}

/** Storage columns belong to the sidecar; the browser keeps only the brief. */
function toBrief(stored: StoredBrief): StudioBrief {
  const { product_name, target_user, job_statement, core_problem } = stored;
  const brief: StudioBrief = { product_name, target_user, job_statement, core_problem };
  if (stored.product_url !== undefined) {
    brief.product_url = stored.product_url;
  }
  if (stored.job_id !== undefined) {
    brief.job_id = stored.job_id;
  }
  if (stored.starter_reference !== undefined) {
    brief.starter_reference = stored.starter_reference;
  }
  return brief;
}

export function fetchLatestConversation(): Promise<LatestConversation> {
  return withLocal(
    () => getJson<LatestConversation>("/api/conversations/latest"),
    async (bff) => bff.memory.latestConversation(),
  );
}

/** Newest first, archived included: the switcher decides what to show. */
export async function fetchConversations(limit = 20): Promise<Conversation[]> {
  return withLocal(
    () =>
      getJson<{ conversations: Conversation[] }>(
        `/api/conversations?limit=${encodeURIComponent(String(limit))}`,
      ).then((body) => body.conversations ?? []),
    async (bff) => bff.memory.listConversations(),
  );
}

/** The transcript and the branch that was on screen. */
export async function fetchConversation(conversationId: string): Promise<ConversationTree> {
  return withLocal(
    () =>
      getJson<ConversationTree>(`/api/conversations/${encodeURIComponent(conversationId)}`),
    async (bff) => {
      const tree = await bff.memory.conversationTree(conversationId);
      return {
        conversation: tree.conversation,
        messages: tree.messages.map((turn) => ({
          id: turn.message_id ?? turn.id,
          parent_id: turn.parent_id ?? null,
          role: turn.role,
          content: turn.content,
          created_at: turn.created_at,
          ...(turn.parts ? { parts: turn.parts } : {}),
        })),
        head_id: tree.head_id,
      };
    },
  );
}

/** The active thread remembered by the sidecar, or this browser's IndexedDB BFF. */
export async function fetchActiveConversationId(): Promise<string | null> {
  const result = await withLocal(
    () => getJson<{ conversation_id: string | null }>("/api/session/conversation"),
    async (bff) => ({
      conversation_id: await bff.store.getPreference("active_conversation_id"),
    }),
  );
  return result.conversation_id;
}

/** Remember the active thread for all clients using this sidecar. */
export async function setActiveConversationId(conversationId: string | null): Promise<void> {
  await withLocal(
    () => sendJson<{ conversation_id: string | null }>("PUT", "/api/session/conversation", {
      conversation_id: conversationId,
    }),
    async (bff) => {
      await bff.store.setPreference("active_conversation_id", conversationId);
      return { conversation_id: conversationId };
    },
  );
}

/** The whole branch tree, so a reload reopens the branch that was visible. */
export async function fetchConversationTree(conversationId: string): Promise<ConversationTree> {
  return withLocal(
    () =>
      getJson<ConversationTree>(
        `/api/conversations/${encodeURIComponent(conversationId)}/tree`,
      ),
    async (bff) => {
      const tree = await bff.memory.conversationTree(conversationId);
      return {
        conversation: tree.conversation,
        messages: tree.messages.map((turn) => ({
          id: turn.message_id ?? turn.id,
          parent_id: turn.parent_id ?? null,
          role: turn.role,
          content: turn.content,
          created_at: turn.created_at,
          ...(turn.parts ? { parts: turn.parts } : {}),
        })),
        head_id: tree.head_id,
      };
    },
  );
}

/** Record which branch is visible. */
export async function setConversationHead(
  conversationId: string,
  headId: string | null,
): Promise<Conversation> {
  return withLocal(
    () =>
      sendJson<{ conversation: Conversation }>(
        "PATCH",
        `/api/conversations/${encodeURIComponent(conversationId)}`,
        { head_id: headId },
      ).then((body) => body.conversation),
    async (bff) => bff.memory.setConversationHead(conversationId, headId),
  );
}

/**
 * Give a thread a new name. Falls through to the local store, so a rename still
 * lands when the sidecar is down. The sidecar caps the title at 200 characters.
 */
export function renameConversation(
  conversationId: string,
  title: string,
): Promise<Conversation> {
  return withLocal(
    () =>
      sendJson<{ conversation: Conversation }>(
        "PATCH",
        `/api/conversations/${encodeURIComponent(conversationId)}`,
        { title },
      ).then((body) => body.conversation),
    (bff) => bff.memory.renameConversation(conversationId, title),
  );
}

/**
 * Remove one thread and its turns. Falls through to the local store, so a
 * delete still lands when the sidecar is down.
 */
export async function deleteConversation(conversationId: string): Promise<{ ok: boolean }> {
  let viaSidecar = false;
  const result = await withLocal(
    async () => {
      const body = await deleteJson<{ ok: boolean }>(
        `/api/conversations/${encodeURIComponent(conversationId)}`,
      );
      viaSidecar = true;
      return body;
    },
    (bff) => bff.memory.deleteConversation(conversationId),
  );
  deletedConversationFeedbackEpochs.set(
    conversationId,
    (deletedConversationFeedbackEpochs.get(conversationId) ?? 0) + 1,
  );
  if (viaSidecar) {
    await deleteMirroredFeedbackForConversation(conversationId);
  }
  return result;
}

/** Answer or skip a score plan; the next chat turn files the score with its basis. */
export function resolveScorePlan(
  planId: string,
  payload: ResolveScorePlanPayload,
): Promise<ScorePlan> {
  return postJson<{ plan: ScorePlan }>(
    `/api/score-plans/${encodeURIComponent(planId)}`,
    payload,
  ).then((body) => body.plan);
}

/** Answer one paused write. The turn resumes on the stream it came from. */
export async function resolveApproval(
  approvalId: string,
  approved: boolean,
  reason = "",
): Promise<{ ok: boolean; id: string }> {
  return withLocal(
    () =>
      postJson<{ ok: boolean; id: string }>(
        `/api/approvals/${encodeURIComponent(approvalId)}`,
        { approved, reason },
      ),
    async (bff) => bff.chat.resolveApproval(approvalId, approved, reason),
  );
}

const feedbackQueues = new Map<string, Promise<unknown>>();
const sidecarFeedbackEpochs = new Map<string, number>();
let clearFeedbackEpoch = 0;
const deletedConversationFeedbackEpochs = new Map<string, number>();

function enqueueFeedbackOp<T>(messageId: string, run: () => Promise<T>): Promise<T> {
  const previous = feedbackQueues.get(messageId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(run);
  feedbackQueues.set(messageId, next);
  void next.finally(() => {
    if (feedbackQueues.get(messageId) === next) {
      feedbackQueues.delete(messageId);
    }
  });
  return next;
}

function isFeedbackScopeCurrent(
  conversationId: string,
  startClearEpoch: number,
  startConversationEpoch: number,
): boolean {
  return (
    clearFeedbackEpoch === startClearEpoch &&
    (deletedConversationFeedbackEpochs.get(conversationId) ?? 0) === startConversationEpoch
  );
}

async function clearMirroredFeedback(): Promise<void> {
  try {
    const bff = await getStudioBff();
    const rows = (await bff.store.listFeedback()) ?? [];
    await Promise.all(rows.map((row) => bff.store.deleteFeedback(row.id)));
  } catch (error) {
    recordStudioError(asStudioError(error), "/api/memory");
  }
}

async function deleteMirroredFeedbackForConversation(conversationId: string): Promise<void> {
  try {
    const bff = await getStudioBff();
    const rows = (await bff.store.listFeedback()) ?? [];
    await Promise.all(
      rows
        .filter((row) => row.conversation_id === conversationId)
        .map((row) => bff.store.deleteFeedback(row.id)),
    );
  } catch (error) {
    recordStudioError(asStudioError(error), `/api/conversations/${conversationId}`);
  }
}

function isNewerFeedback(candidate: MessageFeedback, current: MessageFeedback): boolean {
  return compareIsoTimestamps(candidate.created_at, current.created_at) > 0;
}

/** Keep one browser mirror row per reply so an outage never loses a verdict. */
async function mirrorFeedbackLocally(feedback: MessageFeedback): Promise<void> {
  try {
    const bff = await getStudioBff();
    const allRows = (await bff.store.listFeedback()) ?? [];
    const rows = allRows.filter((row) => row.message_id === feedback.message_id);
    const id = rows[0]?.id ?? `feedback-${feedback.message_id}`;
    for (const duplicate of rows.slice(1)) {
      await bff.store.deleteFeedback(duplicate.id);
    }
    await bff.store.putFeedback({ ...feedback, id });
  } catch (error) {
    recordStudioError(asStudioError(error), "/api/feedback");
  }
}

function writeFeedbackToSidecar(feedback: MessageFeedback): Promise<MessageFeedback> {
  return postJson<{ feedback: MessageFeedback }>("/api/feedback", {
    conversation_id: feedback.conversation_id,
    message_id: feedback.message_id,
    type: feedback.type,
    comment: feedback.comment,
  }).then((body) => body.feedback);
}

/** Store one verdict on one reply. A later verdict on the same reply replaces it. */
export async function recordFeedback(payload: {
  conversation_id: string;
  message_id: string;
  type: "positive" | "negative";
  comment?: string | null;
}): Promise<MessageFeedback> {
  const startClear = clearFeedbackEpoch;
  const startConv = deletedConversationFeedbackEpochs.get(payload.conversation_id) ?? 0;
  return enqueueFeedbackOp(payload.message_id, () =>
    withLocal(
      () =>
        postJson<{ feedback: MessageFeedback }>("/api/feedback", payload).then(async (body) => {
          sidecarFeedbackEpochs.set(
            payload.message_id,
            (sidecarFeedbackEpochs.get(payload.message_id) ?? 0) + 1,
          );
          if (isFeedbackScopeCurrent(payload.conversation_id, startClear, startConv)) {
            await mirrorFeedbackLocally(body.feedback);
          }
          return body.feedback;
        }),
      async (bff) => bff.memory.recordFeedback(payload),
    ),
  );
}

/**
 * The stored verdicts for one conversation, newest first. A sidecar answer is
 * mirrored locally; a browser-only verdict is replayed to a returning sidecar.
 */
export async function listFeedback(conversationId: string): Promise<MessageFeedback[]> {
  if (currentDataPort() === "local") {
    const bff = await getStudioBff();
    return bff.memory.listFeedback(conversationId);
  }
  const startClear = clearFeedbackEpoch;
  const startConv = deletedConversationFeedbackEpochs.get(conversationId) ?? 0;
  const startSidecarEpochs = new Map(sidecarFeedbackEpochs);
  let sidecarRows: MessageFeedback[] | null = null;
  try {
    sidecarRows = await getJson<{ feedback: MessageFeedback[] }>(
      `/api/conversations/${encodeURIComponent(conversationId)}/feedback`,
    ).then((body) => body.feedback);
  } catch (error) {
    if (!isTransportFailure(error)) {
      throw error;
    }
  }
  let localRows: MessageFeedback[] = [];
  let localError: unknown;
  let bffRef: Awaited<ReturnType<typeof getStudioBff>> | null = null;
  try {
    bffRef = await getStudioBff();
    localRows = (await bffRef.memory.listFeedback(conversationId)) ?? [];
  } catch (error) {
    localError = error;
    recordStudioError(asStudioError(error), "/api/feedback");
  }
  if (sidecarRows === null) {
    if (localError) {
      throw localError;
    }
    return localRows;
  }
  const sidecarByMessage = new Map<string, MessageFeedback>();
  for (const row of sidecarRows) {
    sidecarByMessage.set(row.message_id, row);
  }
  const localByMessage = new Map<string, MessageFeedback>();
  for (const row of localRows) {
    const existing = localByMessage.get(row.message_id);
    if (!existing || isNewerFeedback(row, existing)) {
      localByMessage.set(row.message_id, row);
    }
  }
  const messageIds = new Set([...sidecarByMessage.keys(), ...localByMessage.keys()]);
  const resolved = await Promise.all(
    [...messageIds].map((messageId) =>
      enqueueFeedbackOp(messageId, async (): Promise<MessageFeedback | null> => {
        if (!isFeedbackScopeCurrent(conversationId, startClear, startConv)) {
          return null;
        }
        const sidecarRow = sidecarByMessage.get(messageId);
        let currentLocal = localByMessage.get(messageId);
        if (bffRef) {
          try {
            const refreshed = await bffRef.memory.listFeedback(conversationId);
            if (Array.isArray(refreshed)) {
              currentLocal = undefined;
              for (const row of refreshed) {
                if (
                  row.message_id === messageId &&
                  (!currentLocal || isNewerFeedback(row, currentLocal))
                ) {
                  currentLocal = row;
                }
              }
            }
          } catch {
            /* keep captured local snapshot if re-read fails */
          }
        }
        const sidecarUpdatedConcurrently =
          (sidecarFeedbackEpochs.get(messageId) ?? 0) !==
          (startSidecarEpochs.get(messageId) ?? 0);
        if (sidecarUpdatedConcurrently) {
          return currentLocal ?? sidecarRow ?? null;
        }
        if (currentLocal && (!sidecarRow || isNewerFeedback(currentLocal, sidecarRow))) {
          let chosen = currentLocal;
          try {
            chosen = await writeFeedbackToSidecar(currentLocal);
          } catch (error) {
            if (!isTransportFailure(error)) {
              throw error;
            }
          }
          if (isFeedbackScopeCurrent(conversationId, startClear, startConv)) {
            await mirrorFeedbackLocally(chosen);
          }
          return chosen;
        }
        if (sidecarRow) {
          if (isFeedbackScopeCurrent(conversationId, startClear, startConv)) {
            await mirrorFeedbackLocally(sidecarRow);
          }
          return sidecarRow;
        }
        return null;
      }),
    ),
  );
  const rows = resolved.filter((row): row is MessageFeedback => row !== null);
  return rows.sort((left, right) => compareIsoTimestamps(right.created_at, left.created_at));
}

/** Counts by verdict for the current month, computed from stored rows only. */
export async function fetchFeedbackSummary(): Promise<FeedbackSummary> {
  return withLocal(
    () => getJson<FeedbackSummary>("/api/feedback/summary"),
    async (bff) => bff.memory.feedbackSummary(),
  );
}

export async function createConversation(): Promise<Conversation> {
  return withLocal(
    () =>
      postJson<{ conversation: Conversation }>("/api/conversations", {}).then(
        (body) => body.conversation,
      ),
    async (bff) => bff.memory.createConversation(),
  );
}

export function scheduleWork(payload: {
  name: string;
  schedule_expression: string;
  agent_id?: string;
  trigger_type?: string;
  payload?: Record<string, unknown>;
  job_id?: string;
  mcp_url: string;
}): Promise<{ ok: boolean; result: unknown }> {
  return postJson("/api/schedule", payload);
}

export function triggerScheduledWork(
  workId: string,
  mcpUrl: string,
): Promise<{ ok: boolean; result: unknown }> {
  return postJson(`/api/schedule/${encodeURIComponent(workId)}/trigger?mcp_url=${encodeURIComponent(mcpUrl)}`, {});
}

export function cancelScheduledWork(
  workId: string,
  mcpUrl: string,
): Promise<{ ok: boolean; result: unknown }> {
  return postJson(`/api/schedule/${encodeURIComponent(workId)}/cancel?mcp_url=${encodeURIComponent(mcpUrl)}`, {});
}

export function addEvidence(payload: {
  source_name: string;
  source_kind?: string;
  name: string;
  content: string;
  url?: string;
  item_type?: string;
  job_id?: string;
  step_id?: string;
  outcome_id?: string;
  mcp_url: string;
}): Promise<{ ok: boolean }> {
  return queuedWrite<{ ok: boolean }>(
    () => postJson<{ ok: boolean }>("/api/evidence", payload),
    (bff) =>
      bff
        .addEvidence({
          source_name: payload.source_name,
          source_kind: payload.source_kind,
          item_type: payload.item_type,
          name: payload.name,
          content: payload.content,
          url: payload.url,
          job_id: payload.job_id,
          step_id: payload.step_id,
          outcome_id: payload.outcome_id,
        })
        .then(() => ({ ok: true })),
  );
}

export function deleteEvidence(evidenceId: string, mcpUrl: string): Promise<{ ok: boolean }> {
  return queuedWrite<{ ok: boolean }>(
    () =>
      deleteJson<{ ok: boolean }>(
        `/api/evidence/${encodeURIComponent(evidenceId)}?mcp_url=${encodeURIComponent(mcpUrl)}`,
      ),
    (bff) => bff.deleteEvidence(evidenceId).then(() => ({ ok: true })),
  );
}

export function promoteEvidence(
  evidenceId: string,
  payload: {
    target: "job" | "outcome";
    job_id?: string;
    statement?: string;
    name?: string;
    importance?: number;
    satisfaction?: number;
    force?: boolean;
    mcp_url: string;
  },
): Promise<{ ok: boolean; result: Job | Outcome }> {
  return queuedWrite(
    () =>
      postJson<{ ok: boolean; result: Job | Outcome }>(
        `/api/evidence/${encodeURIComponent(evidenceId)}/promote`,
        payload,
      ),
    (bff) => bff.promoteEvidence(evidenceId, payload),
  );
}

export function fetchVision(): Promise<V2MOM | null> {
  return getJson<{ ok: boolean; result: V2MOM | null }>("/api/vision").then(
    (body) => body.result
  );
}

export function saveVision(v2mom: V2MOM): Promise<V2MOM> {
  return putJson<V2MOM>("/api/vision", v2mom);
}

export function fetchTheses(): Promise<Thesis[]> {
  return getJson<{ ok: boolean; result: Thesis[] }>("/api/theses").then(
    (body) => body.result
  );
}

export function addThesis(
  payload: {
    outcome_id: string;
    job_id: string;
    statement: string;
    rationale?: string;
    importance?: number;
    satisfaction?: number;
  },
): Promise<Thesis> {
  return postJson<{ ok: boolean; result: Thesis }>("/api/theses", payload).then(
    (body) => body.result
  );
}

export function deleteThesis(thesisId: string): Promise<{ ok: boolean }> {
  return deleteJson<{ ok: boolean }>(
    `/api/theses/${encodeURIComponent(thesisId)}`,
  );
}


/**
 * The one artifact a share token names.
 *
 * Unlike every other read, this does not fall through to the browser BFF: a
 * shared payload exists only where the token was minted, and there is no local
 * copy to invent. A token the sidecar refuses is a real failure, not a reason to
 * serve something else.
 */
export function fetchSharedArtifact(token: string): Promise<SharedArtifactPayload> {
  return getJson<SharedArtifactPayload>(`/api/share/${encodeURIComponent(token)}`);
}

/**
 * Mint a read-only link for one artifact. The returned token is shown once;
 * the store keeps only its hash.
 */
export function createShareLink(payload: {
  kind: SharedArtifactPayload["kind"];
  expires_in_days?: number;
  mcp_url?: string;
}): Promise<ShareLink> {
  return postJson<ShareLink>("/api/share", payload);
}

export interface StorageFacts {
  kind: "sidecar" | "browser";
  path?: string;
  bytes?: number;
  lastWrittenAt?: string;
}

export async function getStorageFacts(): Promise<StorageFacts> {
  const bff = await getStudioBff();
  const facts = await bff.storageFacts();
  return {
    kind: facts.engine === "indexeddb" ? "sidecar" : "browser",
    path: facts.database ?? undefined,
    bytes: facts.bytes === "unknown" ? undefined : facts.bytes,
    lastWrittenAt: facts.lastWrite ?? undefined,
  };
}

export interface DataStoreStatus {
  id: "odi" | "studio";
  path: string;
  bytes: number | null;
  lastModified: string | null;
}

export interface DataStatus {
  stores: DataStoreStatus[];
}

/** Resolved paths and sizes for the sidecar's ODI and Studio SQLite stores. */
export async function getDataStatus(): Promise<DataStatus> {
  return getJson<DataStatus>("/api/data/status");
}

/**
 * The whole local workspace as one JSON document.
 *
 * This reads the browser store directly: it is the escape hatch that must work
 * when writes have paused, so it never routes through the sidecar.
 */
export async function exportWorkspace(): Promise<string> {
  const bff = await getStudioBff();
  return bff.exportWorkspace();
}

export async function importWorkspace(json: string): Promise<void> {
  const bff = await getStudioBff();
  await bff.importWorkspace(json);
}
