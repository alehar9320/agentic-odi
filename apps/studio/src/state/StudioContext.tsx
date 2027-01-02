/* eslint-disable react-refresh/only-export-components -- context module intentionally exports the hook and constants alongside the provider */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import type {
  AppendMessage,
  ExternalThreadQueueAdapter,
  MessageQueueController,
} from "@assistant-ui/react";

import { focusLabel, focusPointer } from "../lib/focus";
import { useCaptureQueue } from "../lib/useCaptureQueue";
import {
  applyDensity,
  loadUserProfile,
  saveUserProfile,
  type UserProfile,
} from "../lib/profile";
import { rememberSettingsSection } from "../components/settings/sections";
import { useRegionState, type Detail } from "./regions";
import {
  addConnector as apiAddConnector,
  addObservation as apiAddObservation,
  addOutcome as apiAddOutcome,
  addStep as apiAddStep,
  asStudioError,
  clearMemory as apiClearMemory,
  createConversation as apiCreateConversation,
  createJob as apiCreateJob,
  deleteConnector as apiDeleteConnector,
  deleteJob as apiDeleteJob,
  deleteObservation as apiDeleteObservation,
  deleteConversation as apiDeleteConversation,
  deleteEvidence as apiDeleteEvidence,
  deleteOutcome as apiDeleteOutcome,
  deleteStep as apiDeleteStep,
  dismissSignal as apiDismissSignal,
  exportWorkspace as apiExportWorkspace,
  fetchCanvas,
  fetchConfig,
  fetchConnectorCatalog,
  fetchConnectors,
  fetchActiveConversationId,
  fetchConversationTree,
  fetchFeatured,
  fetchLatestConversation,
  listFeedback as apiListFeedback,
  fetchMarketplace,
  fetchMemory,
  fetchModels,
  fetchSegments,
  fetchOutcomeEvidence as apiFetchOutcomeEvidence,
  fetchSignalInbox,
  fetchStrategy,
  healthLlm,
  healthMcp,
  isStorageFull,
  listConversations as apiListConversations,
  importInterview as apiImportInterview,
  markSignalRead as apiMarkSignalRead,
  promoteEvidence as apiPromoteEvidence,
  resolveApproval as apiResolveApproval,
  resolveScorePlan as apiResolveScorePlan,
  renameConversation as apiRenameConversation,
  scoreOutcomes as apiScoreOutcomes,
  setConversationHead as apiSetConversationHead,
  setActiveConversationId as apiSetActiveConversationId,
  saveModelKey as apiSaveModelKey,
  cancelChatStream,
  resumeChatStream,
  streamChat,
  subscribeStorageFull,
  updateJob as apiUpdateJob,
  updateObservation as apiUpdateObservation,
  updateOutcome as apiUpdateOutcome,
  updateStep as apiUpdateStep,
  type AddObservationPayload,
  type UpdateObservationPayload,
} from "../api/studioApi";
import type { RawSseEvent } from "../api/sse";
import { getStudioBff } from "../bff";
import type { OutboxEntity } from "../bff/store/types";
import { announce } from "../lib/announce";
import { receiptAnnouncement, type ReceiptState } from "../lib/receipts";
import { preparedAttachments } from "../assistant/attachments";
import { textOf } from "../assistant/convert";
import { createTurnQueue, queuedUserMessage } from "../assistant/queue";
import { textWithQuote, type ComposerQuote } from "../assistant/quote";
import { capabilityRegistry, type Capability } from "../bff/capabilities/registry";
import { currentDataPort, latchDataPort, writeDestination } from "../api/dataPort";
import { runtimeFacts } from "../bridge/runtime";
import { newId } from "../bff/id";
import { hostPolicyBlockedReason, type BlockedReason } from "../lib/blockedReason";
import { deriveDeviceStatus, type DeviceStatus } from "./deviceStatus";
import { LOCAL_BOARD_NOTE, isBrowserCanvas } from "../lib/canvasProvenance";
import { isOnline } from "../lib/onlineStatus";
import {
  PROBE_SETTINGS_DEBOUNCE_MS,
  createProbeScheduler,
  type ProbeScheduler,
} from "./scheduleProbe";
import {
  classifyProbeError,
  createProbeBreaker,
  type BreakerState,
  type ProbeBreaker,
  type ProbeOutcome,
} from "./probeBreaker";
import {
  clearSession,
  loadConversationId,
  loadSession,
  saveConversationId,
  saveSession,
  SESSION_SCHEMA_VERSION,
  type StudioSession,
} from "../lib/session";
import { currentPath, parseRoute, routeToPath, type Route, withSearch } from "../lib/routes";
import { downloadJson, workspaceExportFilename } from "../lib/export";
import {
  addStarterOutcome,
  addStarterStep,
  canLoadStarterCanvas,
  isStarterCanvas,
  isStarterCanvasFor,
  promoteStarterEvidence,
  removeStarterRecord,
  resolveStarterCanvas,
  starterCanvasFor,
  updateStarterJob,
  updateStarterOutcome,
  updateStarterStep,
} from "../lib/starterCanvases";
import { isStarterRecordId } from "../onboarding/sampleCleanup";
import type {
  AddConnectorPayload,
  AddOutcomePayload,
  ScoreBatchItemResult,
  ScoreOutcomePayload,
  AddStepPayload,
  CanvasData,
  CanvasState,
  ChatAttachment,
  ChatMessage,
  ChatPart,
  Claim,
  ClaimCitation,
  ClaimStatus,
  ConnectorListItem,
  ConnectorPreset,
  ConnectorSuggestion,
  ConversationSummary,
  CustomizeTarget,
  FocusSubject,
  Evidence,
  ImportInterviewPayload,
  ImportInterviewResult,
  MarketplaceListing,
  MarketplaceSearch,
  Observation,
  Outcome,
  PeekTarget,
  ResolveScorePlanPayload,
  ScorePlan,
  Segment,
  Signal,
  SignalSubjectKind,
  Strategy,
  StudioBrief,
  StudioConfig,
  StudioError,
  Thesis,
  ToolStatus,
  TurnNode,
  WorkspacePanelId,
} from "../types";
import { catalogManifest } from "../ui/catalog";
import { parseUiSpec } from "../ui/protocol";
import { recordStream, recordStudioError } from "../diagnostics/bundle";
import {
  SettingsProvider,
  useSettings,
  SETTINGS_KEY,
  readLegacyApiKey,
  clearLegacyApiKey,
} from "./settings/SettingsContext";
import {
  NoticesProvider,
  useNoticesActions,
  type ToastKind,
} from "./notices/NoticesContext";
import {
  CanvasActionsContext,
  CanvasProvider,
  CanvasStateContext,
  type CanvasActionsValue,
  type CanvasStateValue,
} from "./canvas/CanvasContext";

/**
 * The visible path of a persisted conversation: from the head back to the root.
 * Rows are ordered by insertion, so a legacy conversation with no head simply
 * resolves to its last turn.
 */
export function pathToHead(nodes: TurnNode[], headId: string | null): TurnNode[] {
  if (nodes.length === 0) {
    return [];
  }
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const leafId = headId && byId.has(headId) ? headId : nodes[nodes.length - 1].id;
  const path: TurnNode[] = [];
  const seen = new Set<string>();
  let current: string | null = leafId;
  while (current && byId.has(current) && !seen.has(current)) {
    seen.add(current);
    const node = byId.get(current) as TurnNode;
    path.push(node);
    current = node.parent_id;
  }
  return path.reverse();
}

/**
 * Persisted turns as the thread renders them.
 *
 * `ratings` carries the local verdict per message id, so a reload restores the
 * rating the person left instead of showing every reply as unrated.
 */
export function turnsToMessages(
  nodes: TurnNode[],
  headId: string | null,
  ratings: Map<string, "positive" | "negative"> = new Map(),
): ChatMessage[] {
  return pathToHead(nodes, headId).flatMap((node) => {
    if (node.role !== "user" && node.role !== "assistant") {
      return [];
    }
    const content = node.content ?? "";
    const claims = node.claims ?? [];
    const rating = ratings.get(node.id);
    return [
      {
        id: node.id,
        parentId: node.parent_id,
        role: node.role,
        content,
        // A restored turn carries the moment it was written, so the transcript
        // dates a record rather than guessing one. Absent when the stored turn
        // has no time, and the transcript then shows no clock at all (#737).
        ...(node.created_at ? { createdAt: node.created_at } : {}),
        parts: claims.length
          ? [{ kind: "claims" as const, content, claims }]
          : content
            ? [{ kind: "text" as const, text: content }]
            : [],
        ...(rating ? { rating } : {}),
      },
    ];
  });
}

/** The stored verdict per message id for one conversation, so a reload restores it. */
async function ratingsFor(conversationId: string): Promise<Map<string, "positive" | "negative">> {
  const map = new Map<string, "positive" | "negative">();
  try {
    for (const row of await apiListFeedback(conversationId)) {
      map.set(row.message_id, row.type);
    }
  } catch {
    // A missing feedback store must never block opening a thread.
  }
  return map;
}

const CLAIM_STATUSES = new Set<ClaimStatus>([
  "cited",
  "hypothesis",
  "uncited",
  "unavailable",
]);

/** The claims a terminal frame carries, read defensively. */
function readClaims(raw: unknown): Claim[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const claims: Claim[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") {
      continue;
    }
    const candidate = item as Partial<Claim>;
    if (typeof candidate.index !== "number" || typeof candidate.text !== "string") {
      continue;
    }
    const evidence: ClaimCitation[] = [];
    for (const rawCitation of Array.isArray(candidate.evidence) ? candidate.evidence : []) {
      if (!rawCitation || typeof rawCitation !== "object") {
        continue;
      }
      const citation = rawCitation as Partial<ClaimCitation>;
      if (typeof citation.id !== "string" || !citation.id) {
        continue;
      }
      evidence.push({
        id: citation.id,
        name: typeof citation.name === "string" ? citation.name : citation.id,
        source_name: typeof citation.source_name === "string" ? citation.source_name : "",
      });
    }
    const status =
      typeof candidate.status === "string" && CLAIM_STATUSES.has(candidate.status as ClaimStatus)
        ? (candidate.status as ClaimStatus)
        : "uncited";
    claims.push({
      index: candidate.index,
      text: candidate.text,
      status,
      evidence,
      reason: typeof candidate.reason === "string" ? candidate.reason : null,
    });
  }
  return claims;
}

/** Read the score plan a `score_plan` frame carries, defensively. */
function readScorePlan(raw: unknown): ScorePlan | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const value = raw as Record<string, unknown>;
  if (typeof value.id !== "string" || !value.id || typeof value.statement !== "string") {
    return null;
  }
  const strings = (candidate: unknown): string[] =>
    Array.isArray(candidate)
      ? candidate.filter((item): item is string => typeof item === "string")
      : [];
  const skips = Array.isArray(value.skips)
    ? value.skips.flatMap((entry) => {
        if (!entry || typeof entry !== "object") {
          return [];
        }
        const record = entry as Record<string, unknown>;
        return typeof record.question === "string" && typeof record.reason === "string"
          ? [{ question: record.question, reason: record.reason }]
          : [];
      })
    : [];
  const status =
    value.status === "answered" || value.status === "skipped" ? value.status : "open";
  return {
    id: value.id,
    conversation_id: typeof value.conversation_id === "string" ? value.conversation_id : "",
    statement: value.statement,
    job_id: typeof value.job_id === "string" ? value.job_id : null,
    importance:
      typeof value.importance === "number" && Number.isFinite(value.importance)
        ? value.importance
        : null,
    satisfaction:
      typeof value.satisfaction === "number" && Number.isFinite(value.satisfaction)
        ? value.satisfaction
        : null,
    questions: strings(value.questions),
    status,
    answers: strings(value.answers),
    skips,
    skip_reason: typeof value.skip_reason === "string" ? value.skip_reason : null,
    created_at: typeof value.created_at === "string" ? value.created_at : "",
    updated_at: typeof value.updated_at === "string" ? value.updated_at : "",
    expires_at: typeof value.expires_at === "string" ? value.expires_at : "",
  };
}

/**
 * Whether an SSE `approval` frame carried usable arguments. The gate shows
 * them as given; a malformed payload is dropped rather than rendered as
 * machine text, and the card falls back to the tool name alone.
 */
function isArguments(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

/** The sequence in an SSE frame id, `{assistant_id}:{seq}` (#344). */
function seqOfEventId(id: string): number {
  return Number(id.slice(id.lastIndexOf(":") + 1));
}

/** The `StudioError` envelope, normalized in one place. A turn-level `error`
 * frame and a `tool` frame carry the same shape, so both readers below share
 * this instead of keeping two copies that can drift apart. */
function toStudioError(raw: Partial<StudioError>): StudioError {
  return {
    code: String(raw.code ?? "internal"),
    message: String(raw.message ?? "The assistant could not finish this turn."),
    detail: raw.detail ?? null,
    suggestion: raw.suggestion ?? null,
    retryable: Boolean(raw.retryable),
    request_id: raw.request_id ?? null,
  };
}

/** Read the failure the sidecar reported on an SSE `error` event. */
function readStudioError(raw: unknown): StudioError {
  if (raw && typeof raw === "object" && "code" in raw) {
    const parsed = toStudioError(raw as Partial<StudioError>);
    recordStudioError(parsed, "/api/chat");
    return parsed;
  }
  const parsed: StudioError = {
    code: "internal",
    message: "The assistant could not finish this turn.",
    retryable: true,
  };
  recordStudioError(parsed, "/api/chat");
  return parsed;
}

/** The tool error a `tool` frame carries, or undefined when it carries none.
 * A frame without the tool's own words keeps the trace's preview rather than
 * rendering an empty block. */
function readToolError(raw: unknown): StudioError | undefined {
  if (!raw || typeof raw !== "object" || !("code" in raw) || !("message" in raw)) {
    return undefined;
  }
  return toStudioError(raw as Partial<StudioError>);
}

const CANVAS_KEY = "studio.canvas";
const DISPLAY_NAME_KEY = "studio.displayName";
const BRIEF_KEY = "studio.brief";
const THESES_KEY = "studio.theses";
const DISMISSED_CONNECTOR_SUGGESTIONS_KEY = "studio.connectorSuggestionsDismissed";

function loadDismissedConnectorSuggestions(): string[] {
  try {
    const raw = localStorage.getItem(DISMISSED_CONNECTOR_SUGGESTIONS_KEY);
    if (raw) {
      return JSON.parse(raw) as string[];
    }
  } catch {
    /* ignore malformed cache */
  }
  return [];
}


/** How often a focused window re-reads the signal inbox from the store. */
const SIGNAL_POLL_INTERVAL_MS = 60_000;

/** How long the studio waits before probing what it is connected to. */
const PROBE_IDLE_TIMEOUT_MS = 2_000;
/** A boot restore that never answers must not hold the hero forever (#695 D17). */
const RESTORE_TIMEOUT_MS = 5_000;

/** The lens that can show a signal's subject. Unwired kinds navigate nowhere. */
const PANEL_FOR_SUBJECT: Partial<Record<SignalSubjectKind, WorkspacePanelId>> = {
  job: "jobmap",
  step: "jobmap",
  outcome: "landscape",
  evidence: "evidence",
  segment: "segments",
  strategy: "segments",
};

export function writeReceipt(
  record: unknown,
  acknowledged: string,
  sessionOnly = false,
): string {
  const pending = (record as { pending?: boolean } | null | undefined)?.pending === true;
  const destination = writeDestination(record) ?? currentDataPort();
  const local = destination === "local";
  let base = pending && !local ? "Saved on this device · will sync" : acknowledged;
  if (local) {
    // The board's own note already names the browser; rewrite it once instead
    // of appending a second "on this device" clause. A pending record from an
    // earlier sidecar session also has no sync target now, so it must not
    // promise one.
    base = acknowledged.endsWith(LOCAL_BOARD_NOTE)
      ? `${acknowledged.slice(0, -LOCAL_BOARD_NOTE.length)}Saved on this device.`
      : `${acknowledged} · saved on this device`;
  }
  // A memory-backed store keeps the write for this tab only (#519); the
  // receipt is where a person is told, every time, while acting is the habit.
  return sessionOnly ? `${base} (This session only — export before closing.)` : base;
}

/**
 * What `startNewThread()` hands back: the snapshot lives in a ref, so the only
 * way to reach it is through the handle that took it.
 */
export interface NewThreadHandle {
  undo: () => void;
  commit: () => void;
}

interface ThreadSnapshot {
  messages: ChatMessage[];
  conversationId: string | null;
  toolActivity: ToolActivity[];
  offlineReplyFor: string | null;
  scrollTop: number;
  undoToastId: number;
}

/**
 * The thread's scroll box, owned by the assistant-ui viewport primitive in
 * `ChatStage`. Undo restores a transcript the way the person left it, and the
 * reading position is part of what they left; the store has no other handle on
 * it, so the snapshot reaches for the one element the thread scrolls in.
 */
const THREAD_VIEWPORT_SELECTOR = ".chat__scroll";

export interface ToolActivity {
  name: string;
  status: string;
  preview?: string;
  /** The tool's classified error, when the frame carried one. */
  error?: StudioError;
}

export interface ConnectionReport {
  sidecarReachable: boolean;
  mcpReachable: boolean;
  llmHealthy: boolean;
  llmMessage: string;
}

export interface StudioContextValue {
  settings: StudioConfig;
  saveSettings: (config: StudioConfig) => void;
  displayName: string;
  setDisplayName: (name: string) => void;
  userProfile: UserProfile;
  updateUserProfile: (patch: Partial<UserProfile>) => boolean;
  settingsSectionRequest: { id: string; nonce: number } | null;
  openSettingsSection: (sectionId: string) => void;
  brief: StudioBrief | null;
  saveBrief: (brief: StudioBrief) => void;
  /** How many decision briefs the person has downloaded or copied this session. */
  briefSavedCount: number;
  /** Records a successful brief download or copy (used for first-win acknowledgement). */
  recordBriefSaved: () => void;
  /** True while the first-run context conversation is open. Never a modal. */
  setupOpen: boolean;
  /** Open the context conversation, optionally from a chosen starter reference. */
  openSetup: (starterReferenceId?: string) => void;
  closeSetup: () => void;
  /** The starter reference the person picked on the way in, if any. */
  pendingStarterReferenceId: string | null;
  clearPendingStarterReference: () => void;
  canvas: CanvasData | null;
  canvasLoading: boolean;
  canvasCached: boolean;
  /** What the canvas is: loading, ready, empty, or failed. */
  canvasState: CanvasState;
  /** The failure behind `canvasState.kind === "error"`, if any. */
  canvasError: StudioError | null;
  /** True when the board lives in this browser and no server holds a copy. */
  boardStoredLocally: boolean;
  refreshCanvas: () => Promise<void>;
  llmHealth: { healthy: boolean | null; message: string };
  /**
   * The sentence naming a model endpoint this page's own policy refused, when
   * the browser reported one (#1295). `null` while the configured endpoint is
   * allowed, unconfigured, or has not been refused.
   */
  hostPolicyReason: BlockedReason | null;
  /**
   * What the probe breaker is doing (#536): `state` is `closed`, `open`,
   * `half-open`, or `degraded`, and `retryInMs` is how long until the next
   * probe is allowed. The bar reads this to say "Retrying in N min".
   */
  probeRetry: { state: BreakerState; retryInMs: number };
  /** Model ids the configured endpoint publishes. Empty means "type one". */
  models: string[];
  modelsLoading: boolean;
  /** Why the endpoint would not list models, if it would not. */
  modelsMessage: string | null;
  refreshModels: (config?: { base_url: string; api_key: string }) => Promise<void>;
  mcpReachable: boolean;
  sidecarReachable: boolean | null;
  /**
   * A store that failed its integrity check on boot. When set, the Studio
   * shows the failure page instead of a half-empty board: the database is the
   * only copy, so pretending it is empty would be a lie.
   */
  bootError: StudioError | null;
  /** Re-probe after a backup is restored; clears `bootError` on a clean answer. */
  recheckBoot: () => Promise<void>;
  /** A failure while migrating a legacy key to the sidecar's write-only store.
   *  The browser copy is kept and `retryLegacyMigration` can be called again. */
  migrationError: StudioError | null;
  /** Retry migrating the captured legacy key to the sidecar's write-only store. */
  retryLegacyMigration: () => Promise<void>;
  /** Whether the user has dismissed this session's sidecar-down notice. */
  dismissedSidecarNotice: boolean;
  /**
   * True once a local write was refused for lack of space. The studio stops
   * offering writes, keeps the work it already has, and offers Export as the
   * one next step. It never clears anything to make room.
   */
  storageFull: boolean;
  /** Download the whole local workspace as one JSON file. */
  exportWorkspace: () => Promise<void>;
  /** Probe again now, e.g. after the user started the sidecar. */
  recheckConnections: () => Promise<void>;
  dismissSidecarNotice: () => void;
  /** Probe the sidecar, MCP server, and model. Optionally against unsaved config. */
  checkConnections: (override?: Partial<StudioConfig>) => Promise<ConnectionReport>;
  /** Measure the same three connections for one panel, without changing what the studio believes. */
  surveyConnections: (override?: Partial<StudioConfig>) => Promise<ConnectionReport>;
  messages: ChatMessage[];
  /**
   * True while boot is still deciding whether a stored thread should be shown.
   * The stage holds off the hero until this is false, so a reload with a saved
   * conversation never paints home first and then swap it out (#695 D17).
   */
  threadRestoring: boolean;
  /** Set when reopening the stored thread threw; home says so once, quietly. */
  restoreFailed: boolean;
  /** True when the sidecar answered 401: this browser has no usable token. */
  sidecarAuthRefused: boolean;
  /** Re-probe with the sidecar after the desktop shell seeds a token. */
  retrySidecarAuth: () => Promise<void>;
  streaming: boolean;
  /** The assistant message id currently streaming (including an earlier resumed turn). */
  activeTurnId: string | null;
  thinkingPhase: string | null;
  toolActivity: ToolActivity[];
  /**
   * Enter a turn through the follow-up queue (#410): idle, it starts now;
   * mid-run, it waits its turn. The promise settles when the send is accepted,
   * not when the answer arrives.
   */
  sendMessage: (text: string, attachments?: ChatAttachment[]) => Promise<void>;
  /** Re-answer the turn that follows `messageId`, as a sibling branch. */
  regenerateFrom: (messageId: string | null) => Promise<void>;
  /** Replace the user turn before `messageId`, as a sibling branch. */
  editFrom: (messageId: string | null, text: string, attachments?: ChatAttachment[]) => Promise<void>;
  /**
   * Forget a failed send (#405). `messageId` is the failed reply; the question
   * it answered and any notices that hung off it go with it, so the row leaves
   * the transcript instead of sitting there unretryable forever. The text is
   * the caller's to restore to the composer.
   */
  dismissFailedTurn: (messageId: string | null) => void;
  /**
   * Rejoin a dropped reply from the last event it received (#424). A no-op
   * unless the failed turn carries a resume point.
   */
  resumeTurn: (messageId: string | null) => Promise<void>;
  /** Take the branch the runtime switched to as the visible conversation. */
  switchBranch: (messages: ChatMessage[]) => void;
  /** Answer a paused write. The turn resumes on its own stream. */
  respondToApproval: (approvalId: string, approved: boolean, reason?: string) => Promise<void>;
  /** Open or resolved score plans streamed in this conversation. */
  scorePlans: ScorePlan[];
  /** Answer or skip a plan; returns the resolved plan, or null on failure. */
  resolveScorePlan: (
    planId: string,
    payload: ResolveScorePlanPayload,
  ) => Promise<ScorePlan | null>;
  stopStreaming: () => void;
  /**
   * Follow-ups typed while a reply is running (#410): a quiet lane that runs
   * turns in order, never two streams at once. The composer renders it. Null
   * until the queue controller mounts.
   */
  queue: ExternalThreadQueueAdapter | null;
  clearChat: () => void;
  /**
   * Leave this thread behind without deleting it. Returns null when there is
   * nothing to leave, or when a reply is still coming and `stop` was not given
   * — the caller asks first.
   */
  startNewThread: (options?: { stop?: boolean }) => NewThreadHandle | null;
  conversationId: string | null;
  /**
   * Move to another address without a reload: the URL is the source of truth
   * for the thread, the open panel and its subject. `replace` keeps the entry
   * out of history, for redirects that correct a stale address.
   */
  navigateTo: (route: Route, replace?: boolean) => void;
  /** The recent threads, newest first, as the history list shows them. */
  conversations: ConversationSummary[];
  /** Re-read the history list; called when it opens and after a turn persists. */
  refreshConversations: () => Promise<void>;
  /**
   * Open a past thread by loading its turns; never a conversation without them.
   * By default the address bar follows the loaded thread; `syncRoute: false`
   * keeps an existing panel/deep-link route when reopening the same thread.
   */
  openConversation: (
    conversationId: string,
    options?: { syncRoute?: boolean },
  ) => Promise<void>;
  /**
   * Remove one thread and its turns. Deleting the open thread returns the stage
   * to the empty state; a failure leaves the history untouched.
   */
  deleteConversation: (conversationId: string) => Promise<boolean>;
  /**
   * Give one thread a new name. The row is renamed in place, and the list is
   * re-read so ordering follows the touch; a failure leaves the old name.
   */
  renameConversation: (conversationId: string, title: string) => Promise<boolean>;
  memory: Observation[];
  memoryLoading: boolean;
  refreshMemory: () => Promise<void>;
  addObservation: (payload: AddObservationPayload) => Promise<Observation | null>;
  updateObservation: (
    observationId: string,
    payload: UpdateObservationPayload,
  ) => Promise<Observation | null>;
  deleteObservation: (observationId: string) => Promise<void>;
  clearMemory: () => Promise<void>;
  pushNotice: (text: string) => void;
  /**
   * The reply that no model produced, by message id — so the honest label sits on
   * the one answer it describes instead of every answer on screen.
   */
  offlineReplyFor: string | null;
  addStep: (payload: Omit<AddStepPayload, "mcp_url">) => Promise<void>;
  addOutcome: (payload: Omit<AddOutcomePayload, "mcp_url">) => Promise<void>;
  /**
   * Record a capture through the queue-aware write path and refresh the
   * waiting/refused capture badge.
   */
  queueCapture: (payload: Omit<AddOutcomePayload, "mcp_url">) => Promise<void>;
  /** How many captures are waiting to sync, which is what the badge shows. */
  queuedCaptures: number;
  /** The captures still waiting to sync, oldest first. */
  queuedCaptureList: Outcome[];
  /** The captures the sidecar refused, kept so they are surfaced, not dropped. */
  failedCaptures: Outcome[];
  /** Replay the queued captures now; returns how many were sent. */
  replayCaptures: () => Promise<number>;
  /** Drop a queued capture the person no longer wants. */
  discardQueuedCapture: (id: string) => Promise<void>;
  createJob: (payload: { name: string; description?: string }) => Promise<string | null>;
  updateJob: (jobId: string, payload: { name?: string; description?: string }) => Promise<void>;
  deleteJob: (jobId: string) => Promise<void>;
  updateStep: (stepId: string, payload: { name?: string; order?: number }) => Promise<void>;
  deleteStep: (stepId: string) => Promise<void>;
  /** Resolves with the outcome the server returned, or `null` when the write
   * failed — the failure is already surfaced as a toast, and the caller may keep
   * the editor open on the values it holds. */
  updateOutcome: (
    outcomeId: string,
    payload: { statement?: string; importance?: number; satisfaction?: number },
  ) => Promise<Outcome | null>;
  /**
   * Score one outcome through the shared batch endpoint, one item per call.
   * Returns the item's result so the caller can show the server's refusal
   * verbatim; it never throws a refusal away as a generic error.
   */
  scoreOutcome: (item: ScoreOutcomePayload) => Promise<ScoreBatchItemResult>;
  /**
   * Import an attached transcript through the shared importer, as one
   * interview. Throws the server's refusal (naming the file and the reason) so
   * the thread can render it verbatim; the parse runs before any write, so a
   * refusal leaves no partial interview.
   */
  importInterview: (payload: ImportInterviewPayload) => Promise<ImportInterviewResult>;
  deleteOutcome: (outcomeId: string) => Promise<void>;
  deleteEvidence: (evidenceId: string) => Promise<void>;
  promoteEvidence: (
    evidenceId: string,
    payload: {
      target: "job" | "outcome";
      job_id?: string;
      statement?: string;
      name?: string;
      importance?: number;
      satisfaction?: number;
    },
  ) => Promise<void>;
  /** The center stage: one primary view, at the width the conversation had. */
  stageView: WorkspacePanelId | null;
  openStageView: (panel: WorkspacePanelId) => void;
  closeStageView: () => void;
  /** Hand the stage's view to the right region, beside the conversation. */
  dockStageToRight: () => void;
  /** Promote the right region's detail into the stage. */
  promoteDetailToStage: () => void;
  /**
   * The view the workspace navigation addresses, always the center stage's.
   * `openPanel` opens it there and `closePanel` closes whatever is showing, so
   * a caller that pairs them never leaves a region behind.
   */
  /** The verbatim evidence behind one outcome, read live from the store. */
  fetchOutcomeEvidence: (outcomeId: string) => Promise<Evidence[]>;
  activePanel: WorkspacePanelId | null;
  /** What a card selection peeks: the detail overlay's target, or null. */
  peek: PeekTarget | null;
  setPeek: (target: PeekTarget | null) => void;
  openPanel: (panel: WorkspacePanelId) => void;
  closePanel: () => void;
  /**
   * The right region's one detail (#735). `openDetail` is the single entry.
   */
  detail: Detail | null;
  openDetail: (panel: WorkspacePanelId, subject?: { kind: string; id: string }) => void;
  closeDetail: () => void;
  /** The left drawer, whose accessible name the rail helper reuses. */
  drawerOpen: boolean;
  toggleDrawer: () => void;
  /** The left drawer's collapsed state. */
  collapsed: boolean;
  /** Close any open lens and hand the intent to the agent. One gesture. */
  ask: (intent: string, studyId?: string | null) => void;
  pushToast: (
    kind: ToastKind,
    message: string,
    options?: { action?: { label: string; run: () => void }; durationMs?: number },
  ) => number;
  dismissToast: (id: number) => void;
  connectors: ConnectorListItem[];
  presets: ConnectorPreset[];
  /** The failure behind an unreachable connector catalog, if any. */
  presetError: StudioError | null;
  /** True while the connector catalog is being (re)read. */
  presetsLoading: boolean;
  /** The failure behind an unreachable connector list, if any. */
  connectorsError: StudioError | null;
  /** True while the installed connector list is being (re)read. */
  connectorsLoading: boolean;
  /** Probed availability of local and sidecar capabilities. */
  capabilities: Capability[];
  /** One answer for what works here, derived from `capabilities`. */
  deviceStatus: DeviceStatus;
  refreshConnectors: () => Promise<void>;
  refreshPresets: () => Promise<void>;
  refreshCapabilities: () => Promise<void>;
  addConnector: (payload: AddConnectorPayload) => Promise<void>;
  deleteConnector: (name: string) => Promise<void>;
  connectorSuggestions: string[];
  dismissConnectorSuggestion: (preset: string) => void;
  /** Whether the Customize page is on stage. */
  customizeOpen: boolean;
  /** Where Customize should land: a prefilled query, or one listing to focus. */
  customizeTarget: CustomizeTarget | null;
  openCustomize: (target?: CustomizeTarget) => void;
  closeCustomize: () => void;
  /** Marketplace results for the Customize page's current filters. */
  marketplace: MarketplaceSearch | null;
  marketplaceError: StudioError | null;
  marketplaceLoading: boolean;
  searchMarketplace: (params?: { q?: string; area?: string }) => Promise<void>;
  /** Editor's picks, fetched once per session. */
  featured: MarketplaceListing[];
  featuredError: StudioError | null;
  refreshFeatured: () => Promise<void>;
  installFromMarketplace: (listing: MarketplaceListing) => Promise<boolean>;
  /** The one connector the studio suggests next, or null when nothing applies. */
  connectorSuggestion: ConnectorSuggestion | null;
  /** Scored outcomes saved as shareable opportunity theses. */
  theses: Thesis[];
  saveThesis: (thesis: Omit<Thesis, "id" | "created_at">) => void;
  deleteThesis: (thesisId: string) => void;
  /** The inbox the store holds — not a browser copy of one. */
  signals: Signal[];
  unreadSignalCount: number;
  /** A failed inbox read must never read as "nothing happened". */
  signalsError: StudioError | null;
  refreshSignals: () => Promise<void>;
  markSignalAsRead: (id: string) => void;
  dismissSignal: (id: string) => void;
  /** Mark read, then open the lens on whatever the signal is about. */
  focusSignalSubject: (signal: Signal) => void;
  /** Point the studio at a subject and remember it for the next visit. */
  focusSubject: (kind: SignalSubjectKind, id: string) => void;
  /**
   * The one open-record path: focus a record and open the lens that shows it.
   * Every surface that names a record goes through here rather than inventing a
   * second navigation mechanism.
   */
  openRecord: (kind: SignalSubjectKind, id: string) => void;
  /** Stop speaking for the screen: forget the selection and the next visit's. */
  clearFocus: () => void;
  focusedSubject: FocusSubject | null;
  /** What the snapshot calls the focused record, or null when it cannot name it. */
  focusedSubjectLabel: string | null;
  /** Open the lens that holds the focused record, so the person can check it. */
  revealFocusedSubject: () => void;
  /** The job that owns the focused subject, so canvas panels can select it. */
  focusedJobId: string | null;
  /** Stage 5: the segments the scored outcomes support, read from the store. */
  segments: Segment[];
  /** Stage 6: the recorded path, or null when none has evidence yet. */
  strategy: Strategy | null;
  segmentsError: StudioError | null;
  refreshSegments: () => Promise<void>;
  /** The evidence record a citation chip asked the Evidence lens to show. */
  focusedEvidenceId: string | null;
  focusEvidence: (evidenceId: string) => void;
  /** The observation the search box asked the memory lens to show. */
  focusedObservationId: string | null;
  focusObservation: (observationId: string) => void;
  /** Whether the one search box is on screen. */
  searchOpen: boolean;
  openSearch: () => void;
  closeSearch: () => void;
}

/**
 * The canvas fields a component reads through its own context (#505). They are
 * named here once so the composite type can exclude them: a canvas refresh must
 * not rebuild the object every other surface subscribes to.
 */
export type CanvasContextFields =
  | "canvas"
  | "canvasLoading"
  | "canvasCached"
  | "canvasState"
  | "canvasError"
  | "refreshCanvas"
  | "addStep"
  | "addOutcome"
  | "createJob"
  | "updateJob"
  | "deleteJob"
  | "updateStep"
  | "deleteStep"
  | "updateOutcome"
  | "scoreOutcome"
  | "importInterview"
  | "deleteOutcome"
  | "deleteEvidence"
  | "promoteEvidence";

/**
 * Everything the composite value still carries. The canvas fields are excluded
 * because they now live in `CanvasContext`; `useStudio()` merges them back in so
 * no caller changes, while a narrow reader can subscribe to the canvas alone.
 */
export type StudioCompositeValue = Omit<StudioContextValue, CanvasContextFields>;


const StudioContext = createContext<StudioCompositeValue | null>(null);

/**
 * Whether an edit moved what the studio talks to. The theme is stored beside the
 * endpoints but is not one of them, so switching it must not trigger a probe.
 */
function settingsTargetsChanged(a: StudioConfig, b: StudioConfig): boolean {
  return (
    a.base_url !== b.base_url ||
    a.api_key !== b.api_key ||
    a.model_name !== b.model_name ||
    a.mcp_url !== b.mcp_url
  );
}

function loadFocusedSubject(): FocusSubject | null {
  const session = loadSession();
  if (!session) {
    return null;
  }
  if (session.job_id) {
    return { kind: "job", id: session.job_id };
  }
  if (session.step_id) {
    return { kind: "step", id: session.step_id };
  }
  if (session.outcome_id) {
    return { kind: "outcome", id: session.outcome_id };
  }
  return null;
}

function sessionForSubject(kind: SignalSubjectKind, id: string): StudioSession {
  return {
    schema_version: SESSION_SCHEMA_VERSION,
    job_id: kind === "job" ? id : null,
    step_id: kind === "step" ? id : null,
    outcome_id: kind === "outcome" ? id : null,
  };
}

function loadCanvasCache(): CanvasData | null {
  try {
    const raw = localStorage.getItem(CANVAS_KEY);
    if (raw) {
      return JSON.parse(raw) as CanvasData;
    }
  } catch {
    /* ignore malformed cache */
  }
  return null;
}

function loadDisplayName(): string {
  try {
    return localStorage.getItem(DISPLAY_NAME_KEY) ?? "";
  } catch {
    return "";
  }
}

function loadBrief(): StudioBrief | null {
  try {
    const raw = localStorage.getItem(BRIEF_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<StudioBrief>;
    const brief: StudioBrief = {
      product_name: String(parsed.product_name ?? ""),
      product_url: parsed.product_url ? String(parsed.product_url) : undefined,
      target_user: String(parsed.target_user ?? ""),
      job_statement: String(parsed.job_statement ?? ""),
      core_problem: String(parsed.core_problem ?? ""),
      role: parsed.role ? String(parsed.role) : undefined,
      team: parsed.team ? String(parsed.team) : undefined,
      evidence_at_hand: Array.isArray(parsed.evidence_at_hand)
        ? parsed.evidence_at_hand.map(String)
        : undefined,
      job_id: parsed.job_id ? String(parsed.job_id) : undefined,
      v2mom: parsed.v2mom,
      starter_reference: parsed.starter_reference ? parsed.starter_reference : undefined,
    };
    return brief.product_name || brief.job_statement || brief.role ? brief : null;
  } catch {
    return null;
  }
}

function loadTheses(): Thesis[] {
  try {
    const raw = localStorage.getItem(THESES_KEY);
    if (raw) {
      return JSON.parse(raw) as Thesis[];
    }
  } catch {
    /* ignore malformed cache */
  }
  return [];
}

function StudioProviderInner({ children }: { children: ReactNode }) {
  const { settings, saveSettings: persistSettings } = useSettings();
  const {
    pushToast,
    dismissToast,
    setDismissedSidecarNotice,
    dismissedSidecarNotice,
  } = useNoticesActions();
  const [displayName, setDisplayNameState] = useState<string>(loadDisplayName);
  const [userProfile, setUserProfile] = useState<UserProfile>(loadUserProfile);
  const [settingsSectionRequest, setSettingsSectionRequest] = useState<{
    id: string;
    nonce: number;
  } | null>(null);
  const [brief, setBrief] = useState<StudioBrief | null>(loadBrief);
  const [briefSavedCount, setBriefSavedCount] = useState(0);
  const recordBriefSaved = useCallback(() => setBriefSavedCount((count) => count + 1), []);

  useEffect(() => {
    applyDensity(userProfile.density);
  }, [userProfile.density]);
  // The context conversation is never a gate. It opens from the stage, from a
  // hint once the studio has answered something, from /start, or from Settings.
  const [setupOpen, setSetupOpen] = useState(false);
  const [pendingStarterReferenceId, setPendingStarterReferenceId] = useState<string | null>(
    null,
  );
  const [offlineReplyFor, setOfflineReplyFor] = useState<string | null>(null);
  const [canvasState, setCanvasState] = useState<CanvasState>(() => {
    const cached = loadCanvasCache();
    return cached ? { kind: "loading", data: cached } : { kind: "loading", data: null };
  });
  const [canvasCached, setCanvasCached] = useState(() => loadCanvasCache() !== null);
  const briefRef = useRef<StudioBrief | null>(brief);
  const canvasDataRef = useRef<CanvasData | null>(canvasState.data);
  useEffect(() => {
    briefRef.current = brief;
  }, [brief]);
  useEffect(() => {
    canvasDataRef.current = canvasState.data;
  }, [canvasState.data]);
  // Which store is keeping this board. On the hosted studio nothing else holds
  // a copy, so a receipt that just says "saved" promises a server that isn't
  // there — and a person who next opens the studio somewhere else reads it as
  // their work going missing.
  const boardStoredLocally = isBrowserCanvas(canvasState.data);
  const [llmHealth, setLlmHealth] = useState<{ healthy: boolean | null; message: string }>({
    healthy: null,
    message: "Health not checked yet.",
  });
  /**
   * What the probe breaker is doing (#536): whether an endpoint has stopped
   * answering, and how long until the next probe is allowed. The bar reads this
   * to say "Retrying in N min" instead of showing a spinner forever.
   */
  const [probeRetry, setProbeRetry] = useState<{ state: BreakerState; retryInMs: number }>({
    state: "closed",
    retryInMs: 0,
  });
  const [models, setModels] = useState<string[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsMessage, setModelsMessage] = useState<string | null>(null);
  const [mcpReachable, setMcpReachable] = useState(false);
  const [sidecarReachable, setSidecarReachable] = useState<boolean | null>(null);
  const captureQueue = useCaptureQueue(settings.mcp_url);
  /**
   * A queued capture waits for the sidecar to answer, not for the browser's
   * online flag: a phone can be online with the sidecar gone. Replay whenever a
   * probe reports the sidecar reachable again — including the boot probe — so
   * the queue drains as soon as it is back.
   */
  const sidecarWasReachable = useRef<boolean | null>(null);
  const replayCaptureQueue = captureQueue.replay;
  useEffect(() => {
    const cameBack = sidecarReachable === true && sidecarWasReachable.current !== true;
    sidecarWasReachable.current = sidecarReachable;
    if (cameBack) {
      void replayCaptureQueue().catch(() => undefined);
    }
  }, [sidecarReachable, replayCaptureQueue]);
  const [bootError, setBootError] = useState<StudioError | null>(null);
  // The URL is the single source of truth for what is on screen. The route is
  // parsed from the address bar on boot and updated on every navigation; the
  // conversation, active panel, and customize-open state are derived from it.
  // Read once: the boot route is a starting value, not something to recompute
  // on every render.
  const [initialRoute] = useState<Route>(() => parseRoute(currentPath(), window.location.search));
  const [currentRoute, setCurrentRoute] = useState<Route>(initialRoute);
  const [storageFull, setStorageFull] = useState(false);
  /** The legacy key captured at startup, held in memory for retry until the
   *  sidecar has accepted it. Never cleared from the browser on failure. */
  const [migrationKey, setMigrationKey] = useState<string | null>(() =>
    readLegacyApiKey(),
  );
  const [migrationError, setMigrationError] = useState<StudioError | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [scorePlans, setScorePlans] = useState<ScorePlan[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(
    currentRoute.name === "thread" ||
    currentRoute.name === "threadPanel" ||
    currentRoute.name === "threadPanelSubject"
      ? currentRoute.threadId
      : null,
  );
  const conversationIdRef = useRef<string | null>(conversationId);
  useEffect(() => {
    conversationIdRef.current = conversationId;
  }, [conversationId]);
  const persistedConversation = useRef<string | null>(null);
  useEffect(() => {
    if (conversationId === persistedConversation.current) return;
    persistedConversation.current = conversationId;
    saveConversationId(conversationId);
    void apiSetActiveConversationId(conversationId).catch(() => undefined);
  }, [conversationId]);
  // Starts true: boot has not yet read the store. It settles to false once the
  // latest conversation has been looked for, whether or not one was found.
  const [threadRestoring, setThreadRestoring] = useState(true);
  /** Set when reopening the stored thread threw; home says so once, quietly. */
  const [restoreFailed, setRestoreFailed] = useState(false);
  /** True when a probe answered 401: the webview has no usable sidecar token. */
  const [sidecarAuthRefused, setSidecarAuthRefused] = useState(false);
  /** Record a 401 from any probe without disturbing the restore state. */
  const noteAuthFailure = useCallback((failure: unknown) => {
    if (failure && asStudioError(failure).code === "unauthorized") {
      setSidecarAuthRefused(true);
    }
  }, []);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [memory, setMemory] = useState<Observation[]>([]);
  const [memoryLoading, setMemoryLoading] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
  const [thinkingPhase, setThinkingPhase] = useState<string | null>(null);
  const [toolActivity, setToolActivity] = useState<ToolActivity[]>([]);
  // The three-region contract (#735), declared once in its own module so this
  // provider's in-flight splits (#345, #506) do not collide with it. Each region
  // has one source of truth: `stageView` is the center stage's, `detail` is the
  // right region's. `activePanel`/`openPanel`/`closePanel` keep addressing the
  // center stage, which is where navigation sends a primary view.
  const regions = useRegionState();
  const stageView: WorkspacePanelId | null = regions.stageView;
  // The rail and the views menu mark the primary view, which is the stage's.
  // A right-region detail is contextual and never claims that slot (#735).
  const activePanel: WorkspacePanelId | null = regions.stageView;
  const [connectors, setConnectors] = useState<ConnectorListItem[]>([]);
  const [presets, setPresets] = useState<ConnectorPreset[]>([]);
  const [presetError, setPresetError] = useState<StudioError | null>(null);
  const [presetsLoading, setPresetsLoading] = useState(false);
  const [connectorsError, setConnectorsError] = useState<StudioError | null>(null);
  const [connectorsLoading, setConnectorsLoading] = useState(false);
  const [capabilities, setCapabilities] = useState<Capability[]>([]);
  const capabilitiesRef = useRef<Capability[]>([]);
  const [capabilitiesCheckedAt, setCapabilitiesCheckedAt] = useState<string | null>(null);
  // True while the local store is the memory fallback (#519): writes live in
  // this tab only, and every receipt says so. Held in a ref the write
  // callbacks read, because they were memoised before the first probe and
  // must see the current answer without re-subscribing to capabilities.
  const sessionOnlyRef = useRef(false);
  useEffect(() => {
    capabilitiesRef.current = capabilities;
    sessionOnlyRef.current = capabilities.some(
      (capability) => capability.id === "local-data" && capability.status === "unknown",
    );
  }, [capabilities]);
  const receiptFor = useCallback(
    (record: unknown, acknowledged: string) =>
      writeReceipt(record, acknowledged, sessionOnlyRef.current),
    [],
  );
  const [hostPolicyOrigin, setHostPolicyOrigin] = useState<string | null>(() =>
    capabilityRegistry.hostPolicyOrigin(),
  );
  const [connectorSuggestions, setConnectorSuggestions] = useState<string[]>([]);
  const [dismissedConnectorSuggestions, setDismissedConnectorSuggestions] = useState<string[]>(
    loadDismissedConnectorSuggestions,
  );
  const [serverSignals, setServerSignals] = useState<Signal[]>([]);
  const [unreadSignalCount, setUnreadSignalCount] = useState(0);
  const [signalsError, setSignalsError] = useState<StudioError | null>(null);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [strategy, setStrategy] = useState<Strategy | null>(null);
  const [segmentsError, setSegmentsError] = useState<StudioError | null>(null);
  const [focusedSubject, setFocusedSubject] = useState<FocusSubject | null>(loadFocusedSubject);
  // What a card selection peeks. Stored rather than derived: the selection
  // outlives the lens, so reopening it restores the drawer.
  const [peek, setPeek] = useState<PeekTarget | null>(null);
  const [focusedEvidenceId, setFocusedEvidenceId] = useState<string | null>(null);

  /**
   * Select a record and persist it, so a reload can resume on the same job,
   * step, or outcome. Evidence has no session slot.
   */
  const adoptSubject = useCallback((kind: SignalSubjectKind, id: string) => {
    setFocusedSubject({ kind, id });
    if (kind === "evidence") {
      return;
    }
    saveSession(sessionForSubject(kind, id));
  }, []);

  /**
   * Adopt the subject a route names. A shared or reloaded address promises the
   * record it names, not only the lens that holds it: without this, the subject
   * segment is written and never read back. Evidence is kept beside the subject,
   * not in the session.
   */
  const adoptRouteSubject = useCallback(
    (route: Route) => {
      if (route.name !== "threadPanelSubject") {
        return;
      }
      adoptSubject(route.subjectKind, route.subjectId);
      if (route.subjectKind === "evidence") {
        setFocusedEvidenceId(route.subjectId);
      }
    },
    [adoptSubject],
  );

  const [customizeOpen, setCustomizeOpen] = useState(
    initialRoute.name === "customize" || initialRoute.name === "customizeListing",
  );
  const [focusedObservationId, setFocusedObservationId] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [customizeTarget, setCustomizeTarget] = useState<CustomizeTarget | null>(null);
  const [marketplace, setMarketplace] = useState<MarketplaceSearch | null>(null);
  const [marketplaceError, setMarketplaceError] = useState<StudioError | null>(null);
  const [marketplaceLoading, setMarketplaceLoading] = useState(false);
  const marketplaceSeq = useRef(0);
  const [featured, setFeatured] = useState<MarketplaceListing[]>([]);
  const [featuredError, setFeaturedError] = useState<StudioError | null>(null);
  const [theses, setTheses] = useState<Thesis[]>(loadTheses);
  const abortRef = useRef<AbortController | null>(null);
  const openRequestIdRef = useRef(0);
  const openingThreadRef = useRef<string | null>(null);
  const openConversationRef = useRef<
    (targetId: string, options?: { syncRoute?: boolean }) => Promise<void>
  >(async () => undefined);
  /** The id of the newest turn on the wire; a steered cut-in takes it over (#410). */
  const liveTurnId = useRef<string | null>(null);
  const abortLiveTurn = useCallback(() => {
    const activeId = liveTurnId.current;
    abortRef.current?.abort();
    abortRef.current = null;
    if (activeId) {
      void cancelChatStream(activeId);
    }
  }, []);
  /** The deferred connectivity probe, until the person speaks or the view unmounts. */
  const idleProbeRef = useRef<{ cancel: () => void } | null>(null);
  /**
   * The one thing that decides when the next probe runs. It reschedules itself
   * from each result, so a refusal widens the gap and a wake does not stack a
   * second timer on top of the first (#535).
   */
  const probeSchedulerRef = useRef<ProbeScheduler | null>(null);
  /**
   * The single-flight breaker every probe shares (#536): one probe on the wire
   * at a time, and no probe at all while an endpoint keeps refusing.
   */
  const probeBreakerRef = useRef<ProbeBreaker | null>(null);
  if (probeBreakerRef.current === null) {
    probeBreakerRef.current = createProbeBreaker();
  }

  /** Publish the breaker's state so the bar can show a countdown while it is open. */
  const publishProbeRetry = useCallback(() => {
    const breaker = probeBreakerRef.current!;
    setProbeRetry({ state: breaker.state(), retryInMs: breaker.retryInMs() });
  }, []);
  /** What a scheduled probe should run, kept current without re-creating the timer. */
  const probeNowRef = useRef<() => Promise<boolean>>(async () => false);
  /** Runs the debounced probe a connection-setting edit earns. */
  const settingsProbeRef = useRef<() => void>(() => {});
  /** The pending settings edit, so a burst of keystrokes earns one probe. */
  const settingsProbeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The last written settings, so an edit can be compared without a stale closure. */
  const settingsRef = useRef(settings);

  /**
   * Navigate to a route: update the browser URL and the derived studio state
   * (conversation, active panel, customize-open). `replace` controls whether
   * the navigation pushes a new history entry or replaces the current one.
   */
  const navigateTo = useCallback(
    (route: Route, replace = false) => {
      const path = withSearch(routeToPath(route), route.search ?? "");
      setCurrentRoute(route);

      const threadId =
        route.name === "thread" ||
        route.name === "threadPanel" ||
        route.name === "threadPanelSubject"
          ? route.threadId
          : null;
      const panel =
        route.name === "threadPanel" || route.name === "threadPanelSubject"
          ? route.panel
          : null;
      const customize =
        route.name === "customize" || route.name === "customizeListing";

      conversationIdRef.current = threadId;
      setConversationId(threadId);
      if (panel === null) {
        regions.closeDetail();
      } else {
        regions.openDetail(panel);
      }
      setCustomizeOpen(customize);

      if (replace) {
        window.history.replaceState({}, "", path);
      } else {
        window.history.pushState({}, "", path);
      }
    },
    [regions.closeDetail, regions.openDetail]
  );

  /**
   * Restore the route from the address bar: once on boot, and again on every
   * back/forward. The URL names the thread, the panel and its subject, so all
   * three come back, never only the lens. On boot, the thread itself is opened
   * by the boot effect below; on back/forward, switching to another thread
   * loads its turns without pushing a duplicate history entry.
   */
  useEffect(() => {
    function routeThreadId(route: Route): string | null {
      return route.name === "thread" ||
        route.name === "threadPanel" ||
        route.name === "threadPanelSubject"
        ? route.threadId
        : null;
    }

    function applyRoute(route: Route, fromPopState = false) {
      setCurrentRoute(route);
      const targetThreadId = routeThreadId(route);

      if (fromPopState) {
        if (targetThreadId === null) {
          openRequestIdRef.current += 1;
          openingThreadRef.current = null;
          if (conversationIdRef.current !== null) {
            abortLiveTurn();
            setStreaming(false);
            setThinkingPhase(null);
            setOfflineReplyFor(null);
            setToolActivity([]);
            setMessages([]);
          }
          conversationIdRef.current = null;
          setConversationId(null);
        } else if (targetThreadId !== conversationIdRef.current) {
          void openConversationRef.current(targetThreadId, { syncRoute: false }).catch(() => {
            pushToast("error", "I couldn't open that conversation.");
          });
        } else if (openingThreadRef.current && openingThreadRef.current !== targetThreadId) {
          openRequestIdRef.current += 1;
          openingThreadRef.current = null;
        }
      } else {
        conversationIdRef.current = targetThreadId;
        setConversationId(targetThreadId);
      }

      if (route.name === "threadPanel" || route.name === "threadPanelSubject") {
        regions.openDetail(route.panel);
      } else {
        regions.closeDetail();
      }
      setCustomizeOpen(route.name === "customize" || route.name === "customizeListing");
      adoptRouteSubject(route);
    }

    applyRoute(initialRoute, false);
    function onPopState() {
      applyRoute(parseRoute(currentPath(), window.location.search), true);
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [abortLiveTurn, adoptRouteSubject, initialRoute, pushToast, regions.closeDetail, regions.openDetail]);
  const signals = useMemo(
    () => [...serverSignals].sort((a, b) => (a.created_at < b.created_at ? 1 : -1)),
    [serverSignals],
  );

  const signalRefreshSeqRef = useRef(0);

  const refreshSignals = useCallback(async () => {
    const seq = ++signalRefreshSeqRef.current;
    const portAtStart = currentDataPort();
    try {
      const { signals: feed, unreadCount: unread } = await fetchSignalInbox(settings.mcp_url, {
        limit: 50,
      });
      if (seq !== signalRefreshSeqRef.current) {
        return;
      }
      if (currentDataPort() !== portAtStart) {
        setServerSignals([]);
        setUnreadSignalCount(0);
        setSignalsError(null);
        return;
      }
      setServerSignals(feed);
      setUnreadSignalCount(unread);
      setSignalsError(null);
    } catch (error) {
      if (seq !== signalRefreshSeqRef.current) {
        return;
      }
      if (currentDataPort() !== portAtStart) {
        setServerSignals([]);
        setUnreadSignalCount(0);
        setSignalsError(null);
        return;
      }
      // Keep the last feed on screen: a failed read is not an empty inbox.
      setSignalsError(asStudioError(error));
    }
  }, [settings.mcp_url]);

  /**
   * Stages 5 and 6 read as one lens: the segments and the bet they imply. A
   * failed read keeps the last answer on screen rather than showing an empty
   * board, which would read as "the evidence says nothing".
   */
  const refreshSegments = useCallback(async () => {
    try {
      const [nextSegments, nextStrategy] = await Promise.all([
        fetchSegments(settings.mcp_url),
        fetchStrategy(settings.mcp_url),
      ]);
      setSegments(nextSegments);
      setStrategy(nextStrategy);
      setSegmentsError(null);
    } catch (error) {
      setSegmentsError(asStudioError(error));
    }
  }, [settings.mcp_url]);

  /**
   * The one connector the studio offers next. An agent suggestion wins, since
   * it is grounded in what the user just asked for; otherwise a studio with no
   * connectors at all points at its first Editor's pick, because a thin studio
   * is the other way users learn connectors exist.
   */
  const connectorSuggestion = useMemo<ConnectorSuggestion | null>(() => {
    if (customizeOpen) {
      return null;
    }
    const suggested = connectorSuggestions[0];
    if (suggested && dismissedConnectorSuggestions.includes(suggested)) {
      return null;
    }
    if (suggested) {
      const match = featured.find(
        (item) => item.name === suggested || item.title === suggested || item.id === suggested,
      );
      return { id: suggested, listing: match ?? null, reason: "agent" };
    }
    return null;
  }, [connectorSuggestions, dismissedConnectorSuggestions, customizeOpen, featured]);

  const markSignalAsRead = useCallback(
    (id: string) => {
      apiMarkSignalRead(id, settings.mcp_url)
        .then(refreshSignals)
        .catch((error) => setSignalsError(asStudioError(error)));
    },
    [refreshSignals, settings.mcp_url],
  );

  const dismissSignal = useCallback(
    (id: string) => {
      apiDismissSignal(id, settings.mcp_url)
        .then(refreshSignals)
        .catch((error) => setSignalsError(asStudioError(error)));
    },
    [refreshSignals, settings.mcp_url],
  );



  /**
   * Follow the store's write pause. A write refused for space flips the store
   * once; this mirrors it into React so the shell can stop offering writes and
   * raise the storage-full notice without polling.
   */
  useEffect(() => {
    let unsubscribe: (() => void) | null = null;
    let cancelled = false;
    void (async () => {
      try {
        const [alreadyFull, stop] = await Promise.all([
          isStorageFull(),
          subscribeStorageFull(() => setStorageFull(true)),
        ]);
        if (cancelled) {
          stop();
          return;
        }
        unsubscribe = stop;
        if (alreadyFull) {
          setStorageFull(true);
        }
      } catch {
        // The notice is an enhancement: a store that cannot be watched must not
        // stop the studio from rendering, and writes still refuse on their own.
      }
    })();
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, []);

  const exportWorkspace = useCallback(async () => {
    try {
      const json = await apiExportWorkspace();
      downloadJson(json, workspaceExportFilename());
      pushToast("success", "Workspace exported.");
    } catch (error) {
      pushToast("error", `Could not export the workspace: ${(error as Error).message}`);
    }
  }, [pushToast]);

  /**
   * Report a failed local write. A full origin is the one failure with a single
   * named next step, so it is stated in full and pauses the studio's write
   * offers; anything else keeps its own fallback wording.
   */
  const reportWriteFailure = useCallback(
    (error: unknown, fallback: string) => {
      const problem = asStudioError(error);
      if (problem.code === "storage_full") {
        setStorageFull(true);
        pushToast("error", problem.message);
        return;
      }
      pushToast("error", fallback);
    },
    [pushToast],
  );

  const threadSnapshot = useRef<ThreadSnapshot | null>(null);
  // A restore that lands after the person has started work must not replace it,
  // and one that never answers must not hide the hero forever (#695 D17).
  const restoreAbandoned = useRef(false);

  /** Put the thread back exactly as the snapshot left it, and stop offering Undo. */
  const undoNewThread = useCallback(() => {
    const snapshot = threadSnapshot.current;
    if (!snapshot) {
      return;
    }
    threadSnapshot.current = null;
    dismissToast(snapshot.undoToastId);
    setMessages(snapshot.messages);
    setConversationId(snapshot.conversationId);
    setToolActivity(snapshot.toolActivity);
    setOfflineReplyFor(snapshot.offlineReplyFor);
    const viewport = document.querySelector<HTMLElement>(THREAD_VIEWPORT_SELECTOR);
    if (viewport) {
      viewport.scrollTop = snapshot.scrollTop;
    }
  }, [dismissToast]);

  /**
   * The new thread is in use, so the snapshot is stale. Handing it back now
   * would splice two threads together, which is worse than no Undo at all.
   */
  const commitNewThread = useCallback(() => {
    const snapshot = threadSnapshot.current;
    if (!snapshot) {
      return;
    }
    threadSnapshot.current = null;
    dismissToast(snapshot.undoToastId);
    pushToast("info", "New thread started.");
  }, [dismissToast, pushToast]);

  const startNewThread = useCallback(
    (options?: { stop?: boolean }) => {
      // Starting fresh ends both the restore and the note about the one that
      // failed: the person has moved on from that thread (#695 D17).
      restoreAbandoned.current = true;
      setThreadRestoring(false);
      setRestoreFailed(false);
      if (streaming) {
        if (!options?.stop) {
          return null;
        }
      } else if (messages.length === 0) {
        return null;
      }

      const viewport = document.querySelector<HTMLElement>(THREAD_VIEWPORT_SELECTOR);
      threadSnapshot.current = {
        messages,
        conversationId,
        toolActivity,
        offlineReplyFor,
        scrollTop: viewport?.scrollTop ?? 0,
        undoToastId: 0,
      };

      abortLiveTurn();
      openRequestIdRef.current += 1;
      setMessages([]);
      setScorePlans([]);
      setToolActivity([]);
      setStreaming(false);
      setThinkingPhase(null);
      setOfflineReplyFor(null);
      // Not `apiCreateConversation`: the sidecar names the conversation on the
      // `conversation` frame of the first reply, so a thread nobody wrote to
      // never becomes a row in the store — and never becomes what boot restores.
      setConversationId(null);

      const handle: NewThreadHandle = { undo: undoNewThread, commit: commitNewThread };
      threadSnapshot.current.undoToastId = pushToast(
        "success",
        "New thread. Your last one is still saved.",
        {
          durationMs: 10_000,
          action: { label: "Undo", run: () => handle.undo() },
        },
      );
      return handle;
    },
    [
      streaming,
      messages,
      conversationId,
      toolActivity,
      offlineReplyFor,
      pushToast,
      undoNewThread,
      commitNewThread,
      abortLiveTurn,
    ],
  );


  const dismissConnectorSuggestion = useCallback((preset: string) => {
    setConnectorSuggestions((prev) => prev.filter((s) => s !== preset));
    setDismissedConnectorSuggestions((prev) => {
      const next = [...new Set([...prev, preset])];
      try {
        localStorage.setItem(DISMISSED_CONNECTOR_SUGGESTIONS_KEY, JSON.stringify(next));
      } catch {
        /* storage unavailable */
      }
      return next;
    });
  }, []);

  const refreshConnectors = useCallback(async () => {
    setConnectorsError(null);
    setConnectorsLoading(true);
    try {
      setConnectors(await fetchConnectors());
    } catch (error) {
      // A list that could not be fetched is not an empty list.
      setConnectorsError(asStudioError(error));
      setConnectors([]);
    } finally {
      setConnectorsLoading(false);
    }
  }, []);

  const refreshPresets = useCallback(async () => {
    setPresetError(null);
    setPresetsLoading(true);
    try {
      setPresets(await fetchConnectorCatalog());
    } catch (error) {
      // An unreachable catalog is a failure, not an empty catalog: the settings
      // panel says so instead of offering a select with nothing in it.
      setPresetError(asStudioError(error));
      setPresets([]);
    } finally {
      setPresetsLoading(false);
    }
  }, []);

  const refreshCapabilities = useCallback(async () => {
    try {
      // Opening the BFF names the local engine to the registry (#519), so the
      // probe below can tell a kept store from a session-only one. A store
      // that never opens leaves the static answers standing.
      await getStudioBff().catch(() => undefined);
      const next = await capabilityRegistry.statuses(settings);
      // Latch the data path once per runtime from the first probe that resolves.
      // Until then, the default keeps today's sidecar-first behaviour.
      const previousPort = currentDataPort();
      const nextPort = latchDataPort(runtimeFacts(), next);
      if (previousPort !== "local" && nextPort === "local") {
        void refreshSignals();
      }
      setCapabilities(next);
      setCapabilitiesCheckedAt(new Date().toISOString());
    } catch {
      /* Capability probes are advisory (#516): a failed probe keeps the last
         known answer and its checked-at time, so one slow tick never empties
         the list and makes Settings imply nothing works. Before the first
         completed probe the list stays empty with checkedAt null, which
         deviceStatus reads as unknown, not absent. */
    }
  }, [settings, refreshSignals]);

  /**
   * A policy refusal is reported by the browser, not by a probe, so the panels
   * subscribe to the registry that hears it. The capability list is re-probed
   * because the same refusal changes what `endpoint-model` answers.
   */
  useEffect(
    () =>
      capabilityRegistry.onHostPolicyChange((origin) => {
        setHostPolicyOrigin(origin);
        void refreshCapabilities();
      }),
    [refreshCapabilities, setHostPolicyOrigin],
  );

  /**
   * Ask the configured endpoint what it serves. A provider that will not list
   * models is not an error: the UI keeps the manual name and shows the reason.
   */
  const refreshModels = useCallback(
    async (config?: { base_url: string; api_key: string }) => {
      const target = config ?? { base_url: settings.base_url, api_key: settings.api_key };
      setModelsLoading(true);
      try {
        const result = await fetchModels(target);
        setModels(result.models);
        setModelsMessage(result.error);
      } catch (error) {
        setModels([]);
        setModelsMessage(asStudioError(error).message);
      } finally {
        setModelsLoading(false);
      }
    },
    [settings.base_url, settings.api_key],
  );

  const addConnector = useCallback(
    async (payload: AddConnectorPayload) => {
      try {
        const response = await apiAddConnector(payload);
        if (response.ok) {
          pushToast("success", `Added connector ${response.name}`);
        }
        await refreshConnectors();
      } catch (error) {
        pushToast("error", `Error adding connector: ${(error as Error).message}`);
      }
    },
    [pushToast, refreshConnectors],
  );

  const deleteConnector = useCallback(
    async (name: string) => {
      try {
        const response = await apiDeleteConnector(name);
        if (response.ok) {
          pushToast("success", `Removed connector ${response.name}`);
        }
        await refreshConnectors();
      } catch (error) {
        pushToast("error", `Error removing connector: ${(error as Error).message}`);
      }
    },
    [pushToast, refreshConnectors],
  );

  const refreshFeatured = useCallback(async () => {
    setFeaturedError(null);
    try {
      setFeatured((await fetchFeatured(6)).listings);
    } catch (error) {
      // An unreachable shelf is a failure, not an empty shelf.
      setFeaturedError(asStudioError(error));
      setFeatured([]);
    }
  }, []);

  const searchMarketplace = useCallback(async (params: { q?: string; area?: string } = {}) => {
    // A slower earlier request must not overwrite a newer one's results.
    const seq = ++marketplaceSeq.current;
    setMarketplaceLoading(true);
    setMarketplaceError(null);
    try {
      const result = await fetchMarketplace({ q: params.q, area: params.area, limit: 50 });
      if (seq !== marketplaceSeq.current) return;
      setMarketplace(result);
    } catch (error) {
      if (seq !== marketplaceSeq.current) return;
      setMarketplaceError(asStudioError(error));
      setMarketplace(null);
    } finally {
      if (seq === marketplaceSeq.current) setMarketplaceLoading(false);
    }
  }, []);

  const openCustomize = useCallback((target?: CustomizeTarget) => {
    setCustomizeTarget(target ?? null);
    setCustomizeOpen(true);
    setDismissedConnectorSuggestions([]);
    try {
      localStorage.removeItem(DISMISSED_CONNECTOR_SUGGESTIONS_KEY);
    } catch {
      /* storage unavailable */
    }
    regions.closeStageView();
  }, [regions.closeStageView]);

  const closeCustomize = useCallback(() => {
    setCustomizeOpen(false);
    setCustomizeTarget(null);
  }, []);

  const installFromMarketplace = useCallback(
    async (listing: MarketplaceListing) => {
      try {
        const response = await apiAddConnector({ marketplace_id: listing.id });
        if (response.ok) {
          if (listing.missing_env_vars.length > 0) {
            pushToast(
              "success",
              `Added connector ${response.name}. Set ${listing.missing_env_vars.join(", ")} in the environment where the Studio's local service runs before it can connect.`,
            );
          } else {
            pushToast("success", `Added connector ${response.name}`);
          }
        }
        await refreshConnectors();
        return true;
      } catch (error) {
        pushToast("error", `Error adding connector: ${(error as Error).message}`);
        return false;
      }
    },
    [pushToast, refreshConnectors],
  );

  const saveThesis = useCallback((thesis: Omit<Thesis, "id" | "created_at">) => {
    const saved: Thesis = {
      ...thesis,
      id: `THESIS-${newId().split("-").join("")}`,
      created_at: new Date().toISOString(),
    };
    setTheses((prev) => {
      const next = [saved, ...prev];
      try {
        localStorage.setItem(THESES_KEY, JSON.stringify(next));
      } catch {
        /* storage unavailable */
      }
      return next;
    });
  }, []);

  const deleteThesis = useCallback((thesisId: string) => {
    setTheses((prev) => {
      const next = prev.filter((thesis) => thesis.id !== thesisId);
      try {
        localStorage.setItem(THESES_KEY, JSON.stringify(next));
      } catch {
        /* storage unavailable */
      }
      return next;
    });
  }, []);

  const saveSettings = useCallback(
    (config: StudioConfig) => {
      // Only an edit that changes what the studio talks to is worth a probe: a
      // theme change is a settings change too, but nothing about a connection
      // moved, so it earns nothing. The timer is debounced, so typing a URL —
      // many saves in a row — earns one probe once the typing stops.
      if (settingsTargetsChanged(settingsRef.current, config)) {
        if (settingsProbeTimerRef.current !== null) {
          clearTimeout(settingsProbeTimerRef.current);
        }
        settingsProbeTimerRef.current = setTimeout(() => {
          settingsProbeTimerRef.current = null;
          settingsProbeRef.current();
        }, PROBE_SETTINGS_DEBOUNCE_MS);
      }
      settingsRef.current = config;
      persistSettings(config);
    },
    [persistSettings],
  );

  const setDisplayName = useCallback((name: string) => {
    setDisplayNameState(name);
    try {
      localStorage.setItem(DISPLAY_NAME_KEY, name);
    } catch {
      /* storage unavailable */
    }
  }, []);

  const refreshCanvasRef = useRef<() => Promise<void>>(async () => {});

  const commitStarterCanvas = useCallback((next: CanvasData) => {
    const isEmpty = !next.jobs.length && !next.steps.length && !next.outcomes.length;
    canvasDataRef.current = next;
    setCanvasState({ kind: isEmpty ? "empty" : "ready", data: next });
    setCanvasCached(false);
    try {
      localStorage.setItem(CANVAS_KEY, JSON.stringify(next));
    } catch {
      /* storage unavailable */
    }
  }, []);

  const saveBrief = useCallback(
    (next: StudioBrief) => {
      briefRef.current = next;
      setBrief(next);
      setSetupOpen(false);
      try {
        localStorage.setItem(BRIEF_KEY, JSON.stringify(next));
      } catch {
        /* storage unavailable */
      }
      const starterId = next.starter_reference?.id;
      if (starterId) {
        if (!isStarterCanvasFor(canvasDataRef.current, starterId)) {
          const starter = starterCanvasFor(starterId);
          if (starter && canLoadStarterCanvas(canvasDataRef.current)) {
            commitStarterCanvas(starter);
          }
        }
      } else if (isStarterCanvas(canvasDataRef.current)) {
        void refreshCanvasRef.current();
      }
    },
    [commitStarterCanvas],
  );

  const openSetup = useCallback((starterReferenceId?: string) => {
    // Setup is a full conversation, so it cannot open under a stage view; the
    // reverse direction is already handled by `openStageView`.
    regions.closeDetail();
    regions.closeStageView();
    setPendingStarterReferenceId(starterReferenceId ?? null);
    setSetupOpen(true);
  }, [regions.closeDetail, regions.closeStageView]);

  const clearPendingStarterReference = useCallback(() => {
    setPendingStarterReferenceId(null);
  }, []);

  const closeSetup = useCallback(() => {
    setSetupOpen(false);
  }, []);

  const pushNotice = useCallback((text: string) => {
    setMessages((prev) => [
      ...prev,
      {
        id: newId(),
        parentId: prev.length ? prev[prev.length - 1].id : null,
        role: "notice",
        content: text,
      },
    ]);
  }, []);

  /**
   * Measure the sidecar, the MCP server, and the model, keeping the failure that
   * made a negative answer negative. The scheduled probe needs that failure to
   * tell a flaky network from a rejected key (#536); a panel does not.
   */
  const measureConnections = useCallback(
    async (
      override: Partial<StudioConfig> = {},
    ): Promise<{ report: ConnectionReport; failure: unknown }> => {
      const target = { ...settings, ...override };
      let failure: unknown = null;
      const noteFailure = (error: unknown) => {
        failure = failure ?? error;
      };
      const [sidecar, mcp, llm] = await Promise.all([
        fetchConfig()
          .then(() => true)
          .catch((error: unknown) => {
            noteFailure(error);
            return false;
          }),
        healthMcp(target.mcp_url)
          .then((result) => result.reachable)
          .catch((error: unknown) => {
            noteFailure(error);
            return false;
          }),
        healthLlm({
          base_url: target.base_url,
          api_key: target.api_key,
          model: target.model_name,
        }).catch((error: unknown) => {
          noteFailure(error);
          return {
            healthy: false,
            message: (error as Error).message || "The model did not answer.",
          };
        }),
      ]);
      void refreshCapabilities();
      return {
        report: {
          sidecarReachable: sidecar,
          mcpReachable: mcp,
          llmHealthy: llm.healthy,
          llmMessage: llm.message,
        },
        failure,
      };
    },
    [settings, refreshCapabilities],
  );

  /**
   * Measure the sidecar, the MCP server, and the model without recording the result.
   *
   * A panel that owes the person looking at it fresh numbers calls this. Nothing here
   * changes what the rest of the studio believes, so reading a settings panel cannot
   * turn into a red strip across the window about a connection nobody was using.
   */
  const surveyConnections = useCallback(
    async (override: Partial<StudioConfig> = {}): Promise<ConnectionReport> => {
      return (await measureConnections(override)).report;
    },
    [measureConnections],
  );

  /**
   * Record a survey's answer, and let the studio act on it.
   *
   * `mode` decides what a negative answer is allowed to do. "evidence" — what a
   * person gets when they asked, by pressing Recheck or walking the setup — records
   * the whole truth, including a refusal. "recovery" is for background work nobody
   * requested: it records a refusal only when the sidecar itself witnessed it, or
   * when it contradicts something the studio already believed, because that is a
   * thing that just broke mid-session.
   *
   * The reason is the first minute. A browser-only visitor has no sidecar and often
   * no model, which is the design working, not an outage — and a red strip that
   * appears on its own half a minute after the page loads blames their studio for
   * being offline when nothing they did needed it to be online.
   */
  const applyReport = useCallback(
    (report: ConnectionReport, mode: "evidence" | "recovery"): ConnectionReport => {
      const sidecar = report.sidecarReachable;
      const llm = { healthy: report.llmHealthy, message: report.llmMessage };

      if (sidecar) {
        setSidecarReachable(true);
      } else if (mode === "evidence") {
        setSidecarReachable(false);
      } else {
        setSidecarReachable((previous) => (previous === true ? false : previous));
      }
      setMcpReachable(report.mcpReachable);
      // A model that answers is always news. A model that does not is news only when
      // the sidecar took part in the check — the browser asks it to reach the model, so
      // a negative it reports is measured rather than guessed — or when we previously
      // believed the model was alive and it has since stopped. On a hosted first run the
      // sidecar is absent too, and its silence is not a message about the model.
      if (llm.healthy || mode === "evidence" || sidecar) {
        setLlmHealth(llm);
      } else {
        setLlmHealth((previous) => (previous.healthy === true ? llm : previous));
      }
      if (sidecar) {
        setDismissedSidecarNotice(false);
      }
      return report;
    },
    [setDismissedSidecarNotice],
  );

  /**
   * The browser has no network. Both the process and the model are unreachable
   * for a reason that is neither's fault, so the studio says so once and stops
   * asking until the network returns (#535).
   */
  const applyOffline = useCallback(() => {
    setSidecarReachable(false);
    setMcpReachable(false);
    setLlmHealth({ healthy: false, message: "No network" });
  }, []);

  /**
   * Probe the sidecar, MCP server, and model, and let the studio act on it.
   *
   * A probe a person asked for — Recheck, the setup walk, a settings edit —
   * restarts the cadence, because the endpoint they just changed is not the one
   * that kept failing.
   */
  /**
   * One measurement through the shared breaker: the probe joins whatever is
   * already on the wire, records the report for the caller, and classifies a
   * negative answer so the breaker knows whether a retry is worth making (#536).
   */
  const probeOnce = useCallback(
    async (
      override: Partial<StudioConfig>,
      mode: "evidence" | "recovery",
    ): Promise<ConnectionReport | null> => {
      const settled = await probeBreakerRef.current!.run(async () => {
        const { report, failure } = await measureConnections(override);
        noteAuthFailure(failure);
        applyReport(report, mode);
        return {
          outcome: (report.llmHealthy
            ? "success"
            : classifyProbeError(failure, report.llmMessage)) as ProbeOutcome,
          value: report,
        };
      });
      publishProbeRetry();
      // A joined probe returns the other caller's promise, whose report is the
      // one this call also wants: both measured the same endpoint. `null` means
      // the breaker refused, so nothing was measured and nothing is reported.
      return settled?.value ?? null;
    },
    [measureConnections, applyReport, publishProbeRetry, noteAuthFailure],
  );

  const checkConnections = useCallback(
    async (
      override: Partial<StudioConfig> = {},
      mode: "evidence" | "recovery" = "evidence",
    ): Promise<ConnectionReport> => {
      // A person asking restarts the cadence and closes the breaker: the endpoint
      // they just edited is not the one that kept failing (#536). They still join
      // a probe already in flight rather than starting a second one.
      probeBreakerRef.current?.reset();
      const report = await probeOnce(override, mode);
      probeSchedulerRef.current?.reset();
      // `reset` cleared the breaker, so this probe was allowed to run.
      return report!;
    },
    [probeOnce],
  );

  // Re-probe after the user acted on the sidecar notice (e.g. started the
  // sidecar). Resolves once the report is in so the UI can stop showing "busy".
  const recheckConnections = useCallback(async () => {
    await checkConnections();
  }, [checkConnections]);

  /**
   * Re-probe after the desktop shell seeds a token (#1711). Clearing the 401
   * flag first lets the probe be allowed to run; if it is still refused, the
   * probe records it again and the notice stays up.
   */
  const retrySidecarAuth = useCallback(async () => {
    setSidecarAuthRefused(false);
    setRestoreFailed(false);
    try {
      await checkConnections({}, "evidence");
    } catch (error) {
      noteAuthFailure(error);
    } finally {
      void refreshConnectors();
    }
  }, [checkConnections, noteAuthFailure, refreshConnectors]);

  /**
   * One scheduled probe: it records what it finds, and it reports back whether
   * the endpoint answered so the scheduler can widen or reset the gap. It does
   * not reset the cadence itself — only a person asking does that.
   *
   * The breaker wraps the measurement, so an overlapping tick joins the probe
   * already in flight and a streak of transport failures stops the requests
   * rather than repeating them (#536).
   */
  const scheduledProbe = useCallback(async (): Promise<boolean> => {
    if (!isOnline()) {
      applyOffline();
      return false;
    }
    const report = await probeOnce({}, "recovery");
    return report?.llmHealthy ?? false;
  }, [probeOnce, applyOffline]);

  // Keep the scheduler pointed at the freshest probe without ever re-creating
  // the timer: the ref is what the running scheduler reads on each tick.
  useEffect(() => {
    probeNowRef.current = scheduledProbe;
  }, [scheduledProbe]);

  /**
   * Give up the probe scheduled at boot. A person who is already talking does not
   * need the studio finishing its survey of what it can reach.
   */
  const cancelScheduledProbes = useCallback(() => {
    const handle = idleProbeRef.current;
    idleProbeRef.current = null;
    handle?.cancel();
  }, []);

  const dismissSidecarNotice = useCallback(() => {
    setDismissedSidecarNotice(true);
  }, [setDismissedSidecarNotice]);

  /**
   * The in-flight canvas read, shared by every concurrent caller (#505).
   * A turn, a mutation, and a manual refresh can all ask for the board at the
   * same moment; the point of the single-flight promise is that they join one
   * request instead of racing three.
   */
  const canvasRefreshRef = useRef<Promise<void> | null>(null);

  const refreshCanvas = useCallback(async () => {
    // Join a read already on the wire rather than starting a second one. The
    // promise clears in a `finally` so a failed read does not wedge the guard.
    if (canvasRefreshRef.current) {
      return canvasRefreshRef.current;
    }
    const run = (async () => {
      // The inbox is re-read alongside the board: every path that reaches this
      // function either just changed the store or is checking what changed, and
      // a canvas that fails to load must not leave the bell showing stale counts.
      void refreshSignals();
      // Segments and the strategy are the other things a turn can create, and the
      // rail counts them, so they are re-read on the same beat.
      void refreshSegments();
      setCanvasState((prev) => ({ kind: "loading", data: prev.data }));
      try {
        const fetched = await fetchCanvas(settings.mcp_url);
        const retained = canvasDataRef.current ?? loadCanvasCache();
        const data = resolveStarterCanvas(
          fetched,
          briefRef.current?.starter_reference?.id,
          retained,
        );
        const isEmpty = !data.jobs.length && !data.steps.length && !data.outcomes.length;
        canvasDataRef.current = data;
        setCanvasState({ kind: isEmpty ? "empty" : "ready", data });
        setCanvasCached(false);
        try {
          localStorage.setItem(CANVAS_KEY, JSON.stringify(data));
        } catch {
          /* storage unavailable */
        }
      } catch (error) {
        // A failed canvas is a failure, not an empty canvas: the studio shows
        // what went wrong instead of a zeroed-out board.
        const problem = asStudioError(error);
        setCanvasState((prev) => ({ kind: "error", error: problem, data: prev.data }));
      }
    })();
    canvasRefreshRef.current = run;
    try {
      await run;
    } finally {
      if (canvasRefreshRef.current === run) {
        canvasRefreshRef.current = null;
      }
    }
  }, [settings.mcp_url, refreshSignals, refreshSegments]);

  /**
   * Persist and announce one write receipt. The store keeps the outcome; the
   * live region says it once. Both are best-effort: a store that will not open
   * must never block the write the person asked for.
   */
  const recordReceipt = useCallback(
    async (
      recordId: string | null | undefined,
      kind: OutboxEntity,
      state: ReceiptState,
      error: string | null = null,
    ) => {
      if (!recordId) {
        return;
      }
      try {
        const bff = await getStudioBff();
        const previous = await bff.receipts.get(recordId);
        const next = await bff.receipts.record(recordId, kind, state, error);
        announce(receiptAnnouncement(previous, next, boardStoredLocally, sessionOnlyRef.current));
      } catch {
        /* a receipt is a courtesy; the write itself has already happened */
      }
    },
    [boardStoredLocally],
  );

  useEffect(() => {
    refreshCanvasRef.current = refreshCanvas;
  }, [refreshCanvas]);

  const addStep = useCallback(
    async (payload: Omit<AddStepPayload, "mcp_url">) => {
      const current = canvasDataRef.current;
      if (current && isStarterCanvas(current) && isStarterRecordId(payload.job_id)) {
        const next = addStarterStep(current, payload);
        if (!next) {
          reportWriteFailure(
            new Error(`Job ${payload.job_id} not found.`),
            `Error adding step: Job ${payload.job_id} not found.`,
          );
          return;
        }
        commitStarterCanvas(next);
        pushToast("success", "Step added to Job Map!");
        return;
      }
      try {
        const step = await apiAddStep({ ...payload, mcp_url: settings.mcp_url });
        pushToast(
          "success",
          receiptFor(
            step,
            boardStoredLocally
              ? `Step added to your board. ${LOCAL_BOARD_NOTE}`
              : "Step added to Job Map!",
          ),
        );
        await recordReceipt(step.id, "step", "saved");
        await refreshCanvas();
      } catch (error) {
        // Creates have no `step.id` until `apiAddStep` returns (transport
        // failures queue locally and succeed above; refusals leave no row on
        // the board to attach a durable receipt to).
        reportWriteFailure(error, `Error adding step: ${(error as Error).message}`);
      }
    },
    [
      settings.mcp_url,
      pushToast,
      reportWriteFailure,
      refreshCanvas,
      boardStoredLocally,
      commitStarterCanvas,
      receiptFor,
      recordReceipt,
    ],
  );

  const addOutcome = useCallback(
    async (payload: Omit<AddOutcomePayload, "mcp_url">) => {
      const current = canvasDataRef.current;
      if (current && isStarterCanvas(current) && isStarterRecordId(payload.job_id)) {
        const added = addStarterOutcome(current, payload);
        if (!added) {
          throw new Error(`Job ${payload.job_id} not found.`);
        }
        commitStarterCanvas(added.canvas);
        pushToast("success", "Outcome captured successfully!");
        return;
      }
      // The form that asked for this shows the failure where the user typed
      // it, so the error travels up instead of disappearing into a toast. A
      // transport failure does not travel up: the write is queued locally and
      // the receipt says where it lives. No `failed` receipt is written on
      // refusal because no `outcome.id` exists before creation succeeds.
      const jobSnapshot = canvasDataRef.current?.jobs.find((job) => job.id === payload.job_id);
      const outcome = await apiAddOutcome(
        { ...payload, mcp_url: settings.mcp_url },
        { idempotencyKey: payload.idempotency_key, jobSnapshot },
      );
      pushToast(
        "success",
        receiptFor(
          outcome,
          boardStoredLocally
            ? `Outcome captured. ${LOCAL_BOARD_NOTE}`
            : "Outcome captured successfully!",
        ),
      );
      await recordReceipt(outcome.id, "outcome", "saved");
      await refreshCanvas();
    },
    [settings.mcp_url, pushToast, refreshCanvas, boardStoredLocally, commitStarterCanvas, receiptFor, recordReceipt],
  );

  /**
   * Record a capture through the queue-aware write path and refresh the
   * waiting/refused badge. `addOutcome` already falls back to the local store
   * and outbox on a transport failure; the badge reads that same outbox.
   */
  const queueCapture = useCallback(
    async (payload: Omit<AddOutcomePayload, "mcp_url">) => {
      await addOutcome(payload);
      await captureQueue.refresh();
    },
    [addOutcome, captureQueue],
  );

  const createJob = useCallback(
    async (payload: { name: string; description?: string }): Promise<string | null> => {
      // Like `addOutcome`, errors propagate to the calling form and no `job.id`
      // exists before creation succeeds (transport failures queue locally).
      const job = await apiCreateJob({ ...payload, mcp_url: settings.mcp_url });
      pushToast(
        "success",
        receiptFor(
          job,
          boardStoredLocally
            ? `Job created: ${payload.name}. ${LOCAL_BOARD_NOTE}`
            : `Job created: ${payload.name}`,
        ),
      );
      await recordReceipt(job.id, "job", "saved");
      await refreshCanvas();
      return job.id ?? null;
    },
    [settings.mcp_url, pushToast, refreshCanvas, boardStoredLocally, receiptFor, recordReceipt],
  );

  const updateJob = useCallback(
    async (jobId: string, payload: { name?: string; description?: string }) => {
      const current = canvasDataRef.current;
      if (current && isStarterCanvas(current) && isStarterRecordId(jobId)) {
        const next = updateStarterJob(current, jobId, payload);
        if (!next) {
          reportWriteFailure(
            new Error(`Job ${jobId} not found.`),
            `Could not update the job: Job ${jobId} not found.`,
          );
          return;
        }
        commitStarterCanvas(next);
        pushToast("success", "Job updated.");
        return;
      }
      try {
        await recordReceipt(jobId, "job", "pending");
        const job = await apiUpdateJob(jobId, { ...payload, mcp_url: settings.mcp_url });
        pushToast("success", receiptFor(job, "Job updated."));
        await recordReceipt(job.id, "job", "saved");
        await refreshCanvas();
      } catch (error) {
        reportWriteFailure(error, `Could not update the job: ${(error as Error).message}`);
        await recordReceipt(jobId, "job", "failed", (error as Error).message);
      }
    },
    [settings.mcp_url, pushToast, reportWriteFailure, refreshCanvas, commitStarterCanvas, receiptFor, recordReceipt],
  );

  const removeInMemoryStarterRecord = useCallback(
    (kind: "job" | "step" | "outcome" | "evidence", id: string): boolean => {
      const current = canvasDataRef.current;
      if (!current || !isStarterCanvas(current) || !isStarterRecordId(id)) {
        return false;
      }
      commitStarterCanvas(removeStarterRecord(current, kind, id));
      return true;
    },
    [commitStarterCanvas],
  );

  const deleteJob = useCallback(
    async (jobId: string) => {
      if (removeInMemoryStarterRecord("job", jobId)) {
        return;
      }
      try {
        await recordReceipt(jobId, "job", "pending");
        const result = await apiDeleteJob(jobId, settings.mcp_url);
        pushToast("success", receiptFor(result, "Job removed."));
        await recordReceipt(jobId, "job", "saved");
        await refreshCanvas();
      } catch (error) {
        reportWriteFailure(error, `Could not remove the job: ${(error as Error).message}`);
        await recordReceipt(jobId, "job", "failed", (error as Error).message);
      }
    },
    [settings.mcp_url, pushToast, reportWriteFailure, refreshCanvas, removeInMemoryStarterRecord, receiptFor, recordReceipt],
  );

  const updateStep = useCallback(
    async (stepId: string, payload: { name?: string; order?: number }) => {
      const current = canvasDataRef.current;
      if (current && isStarterCanvas(current) && isStarterRecordId(stepId)) {
        const next = updateStarterStep(current, stepId, payload);
        if (!next) {
          reportWriteFailure(
            new Error(`Step ${stepId} not found.`),
            `Could not update the step: Step ${stepId} not found.`,
          );
          return;
        }
        commitStarterCanvas(next);
        pushToast("success", "Step updated.");
        return;
      }
      try {
        await recordReceipt(stepId, "step", "pending");
        const step = await apiUpdateStep(stepId, { ...payload, mcp_url: settings.mcp_url });
        pushToast("success", receiptFor(step, "Step updated."));
        await recordReceipt(step.id, "step", "saved");
        await refreshCanvas();
      } catch (error) {
        reportWriteFailure(error, `Could not update the step: ${(error as Error).message}`);
        await recordReceipt(stepId, "step", "failed", (error as Error).message);
      }
    },
    [settings.mcp_url, pushToast, reportWriteFailure, refreshCanvas, commitStarterCanvas, receiptFor, recordReceipt],
  );

  const deleteStep = useCallback(
    async (stepId: string) => {
      if (removeInMemoryStarterRecord("step", stepId)) {
        return;
      }
      try {
        await recordReceipt(stepId, "step", "pending");
        const result = await apiDeleteStep(stepId, settings.mcp_url);
        pushToast("success", receiptFor(result, "Step removed."));
        await recordReceipt(stepId, "step", "saved");
        await refreshCanvas();
      } catch (error) {
        reportWriteFailure(error, `Could not remove the step: ${(error as Error).message}`);
        await recordReceipt(stepId, "step", "failed", (error as Error).message);
      }
    },
    [settings.mcp_url, pushToast, reportWriteFailure, refreshCanvas, removeInMemoryStarterRecord, receiptFor, recordReceipt],
  );

  const updateOutcome = useCallback(
    async (
      outcomeId: string,
      payload: { statement?: string; importance?: number; satisfaction?: number },
    ): Promise<Outcome | null> => {
      const current = canvasDataRef.current;
      if (current && isStarterCanvas(current) && isStarterRecordId(outcomeId)) {
        const updated = updateStarterOutcome(current, outcomeId, payload);
        if (!updated) {
          reportWriteFailure(
            new Error(`Outcome ${outcomeId} not found.`),
            `Could not update the outcome: Outcome ${outcomeId} not found.`,
          );
          return null;
        }
        commitStarterCanvas(updated.canvas);
        pushToast("success", "Outcome updated.");
        return updated.outcome;
      }
      try {
        await recordReceipt(outcomeId, "outcome", "pending");
        const outcome = await apiUpdateOutcome(outcomeId, {
          ...payload,
          mcp_url: settings.mcp_url,
        });
        pushToast("success", receiptFor(outcome, "Outcome updated."));
        await recordReceipt(outcome.id, "outcome", "saved");
        await refreshCanvas();
        return outcome;
      } catch (error) {
        reportWriteFailure(error, `Could not update the outcome: ${(error as Error).message}`);
        await recordReceipt(outcomeId, "outcome", "failed", (error as Error).message);
        return null;
      }
    },
    [settings.mcp_url, pushToast, reportWriteFailure, refreshCanvas, commitStarterCanvas, receiptFor, recordReceipt],
  );

  const deleteOutcome = useCallback(
    async (outcomeId: string) => {
      if (removeInMemoryStarterRecord("outcome", outcomeId)) {
        return;
      }
      try {
        await recordReceipt(outcomeId, "outcome", "pending");
        const result = await apiDeleteOutcome(outcomeId, settings.mcp_url);
        pushToast("success", receiptFor(result, "Outcome removed."));
        await recordReceipt(outcomeId, "outcome", "saved");
        await refreshCanvas();
      } catch (error) {
        reportWriteFailure(error, `Could not remove the outcome: ${(error as Error).message}`);
        await recordReceipt(outcomeId, "outcome", "failed", (error as Error).message);
      }
    },
    [settings.mcp_url, pushToast, reportWriteFailure, refreshCanvas, removeInMemoryStarterRecord, receiptFor, recordReceipt],
  );

  const deleteEvidence = useCallback(
    async (evidenceId: string) => {
      if (removeInMemoryStarterRecord("evidence", evidenceId)) {
        return;
      }
      try {
        await recordReceipt(evidenceId, "evidence", "pending");
        const result = await apiDeleteEvidence(evidenceId, settings.mcp_url);
        pushToast("success", receiptFor(result, "Evidence removed."));
        await recordReceipt(evidenceId, "evidence", "saved");
        await refreshCanvas();
      } catch (error) {
        reportWriteFailure(error, `Could not remove the evidence: ${(error as Error).message}`);
        await recordReceipt(evidenceId, "evidence", "failed", (error as Error).message);
      }
    },
    [settings.mcp_url, pushToast, reportWriteFailure, refreshCanvas, removeInMemoryStarterRecord, receiptFor, recordReceipt],
  );

  const promoteEvidence = useCallback(
    async (
      evidenceId: string,
      payload: {
        target: "job" | "outcome";
        job_id?: string;
        statement?: string;
        name?: string;
        importance?: number;
        satisfaction?: number;
      },
    ) => {
      const current = canvasDataRef.current;
      if (current && isStarterCanvas(current) && isStarterRecordId(evidenceId)) {
        const next = promoteStarterEvidence(current, evidenceId, payload);
        if (!next) {
          throw new Error(`Evidence ${evidenceId} not found.`);
        }
        commitStarterCanvas(next);
        pushToast("success", `Promoted the evidence to a ${payload.target}.`);
        return;
      }
      // The form keeps the error beside the quote it came from, so failures
      // still propagate after recording the failed receipt on the evidence.
      try {
        await recordReceipt(evidenceId, "evidence", "pending");
        const result = await apiPromoteEvidence(evidenceId, {
          ...payload,
          mcp_url: settings.mcp_url,
        });
        pushToast("success", receiptFor(result, `Promoted the evidence to a ${payload.target}.`));
        await recordReceipt(evidenceId, "evidence", "saved");
        await recordReceipt(result.result.id, payload.target, "saved");
        await refreshCanvas();
      } catch (error) {
        await recordReceipt(evidenceId, "evidence", "failed", (error as Error).message);
        throw error;
      }
    },
    [settings.mcp_url, pushToast, refreshCanvas, commitStarterCanvas, receiptFor, recordReceipt],
  );
  const closeStageView = useCallback(() => regions.closeStageView(), [regions.closeStageView]);

  const scoreOutcome = useCallback(
    async (item: ScoreOutcomePayload): Promise<ScoreBatchItemResult> => {
      const current = canvasDataRef.current;
      if (current && isStarterCanvas(current) && isStarterRecordId(item.outcome_id)) {
        const updated = updateStarterOutcome(current, item.outcome_id, {
          importance: item.importance,
          satisfaction: item.satisfaction,
        });
        if (!updated) {
          return {
            outcome_id: item.outcome_id,
            importance: item.importance,
            satisfaction: item.satisfaction,
            ok: false,
            error: `Outcome ${item.outcome_id} not found.`,
          };
        }
        commitStarterCanvas(updated.canvas);
        return {
          outcome_id: item.outcome_id,
          importance: item.importance,
          satisfaction: item.satisfaction,
          why: item.why,
          ok: true,
          outcome: {
            id: updated.outcome.id,
            importance: updated.outcome.importance,
            satisfaction: updated.outcome.satisfaction,
            opportunity_score: updated.outcome.opportunity_score,
          },
        };
      }
      const response = await apiScoreOutcomes([item], settings.mcp_url);
      const [result] = response.results;
      if (!result) {
        // The endpoint echoes one result per item; an empty answer is a
        // transport surprise, not a silent success.
        throw new Error("The scoring endpoint returned no result for the outcome.");
      }
      if (result.ok) {
        await refreshCanvas();
      }
      return result;
    },
    [settings.mcp_url, refreshCanvas, commitStarterCanvas],
  );

  const fetchOutcomeEvidence = useCallback(
    async (outcomeId: string): Promise<Evidence[]> => {
      const current = canvasDataRef.current;
      if (current && isStarterCanvas(current) && isStarterRecordId(outcomeId)) {
        return (current.evidence ?? []).filter((row) => row.outcome_id === outcomeId);
      }
      const response = await apiFetchOutcomeEvidence(outcomeId, settings.mcp_url);
      return response.result;
    },
    [settings.mcp_url],
  );

  const importInterview = useCallback(
    async (payload: ImportInterviewPayload): Promise<ImportInterviewResult> => {
      const result = await apiImportInterview(payload, settings.mcp_url);
      // A new interview changes what the canvas knows, so refresh it the same
      // way a captured outcome does.
      await refreshCanvas();
      return result;
    },
    [settings.mcp_url, refreshCanvas],
  );


  const openStageView = useCallback(
    (panel: WorkspacePanelId) => {
      if (setupOpen) {
        closeSetup();
      }
      setCustomizeOpen(false);
      setCustomizeTarget(null);
      regions.openStageView(panel);
    },
    [setupOpen, closeSetup, regions.openStageView],
  );

  const openPanel = openStageView;

  const updateUserProfile = useCallback(
    (patch: Partial<UserProfile>) => {
      const next: UserProfile = { ...userProfile, ...patch };
      const saved = saveUserProfile(next);
      if (saved) {
        setUserProfile(next);
      }
      return saved;
    },
    [userProfile],
  );

  const openSettingsSection = useCallback(
    (sectionId: string) => {
      rememberSettingsSection(sectionId);
      setSettingsSectionRequest((prev) => ({
        id: sectionId,
        nonce: (prev?.nonce ?? 0) + 1,
      }));
      openPanel("settings");
    },
    [openPanel],
  );
  const dockStageToRight = useCallback(() => regions.dockStageToRight(), [regions.dockStageToRight]);

  const promoteDetailToStage = useCallback(() => {
    if (setupOpen) {
      closeSetup();
    }
    setCustomizeOpen(false);
    setCustomizeTarget(null);
    regions.promoteDetailToStage();
  }, [setupOpen, closeSetup, regions.promoteDetailToStage]);

  const closePanel = useCallback(() => {
    regions.closeStageView();
    regions.closeDetail();
    if (conversationId) {
      navigateTo({ name: "thread", threadId: conversationId }, false);
    }
  }, [conversationId, navigateTo, regions.closeStageView, regions.closeDetail]);


  /**
   * Point the studio at a subject and persist it, so a reload can resume on
   * the same job, step, or outcome. Evidence has no session slot.
   */
  const focusSubject = useCallback((kind: SignalSubjectKind, id: string) => {
    adoptSubject(kind, id);
    const panel = PANEL_FOR_SUBJECT[kind];
    if (conversationId && panel) {
      navigateTo(
        { name: "threadPanelSubject", threadId: conversationId, panel, subjectKind: kind, subjectId: id },
        false
      );
    }
  }, [adoptSubject, conversationId, navigateTo]);

  /**
   * The one entry to the right region (#735), with a card's detail target
   * resolved through the lens map (#739): a subject the lenses know decides the
   * panel, the panel the action named is the fallback, and the record is marked
   * focused so the lens opens on it rather than on a generic view.
   */
  const openDetail = useCallback(
    (panel: WorkspacePanelId, subject?: { kind: string; id: string }) => {
      if (!subject) {
        regions.openDetail(panel);
        return;
      }
      const wired = Object.prototype.hasOwnProperty.call(PANEL_FOR_SUBJECT, subject.kind);
      if (wired) {
        focusSubject(subject.kind as SignalSubjectKind, subject.id);
        if (subject.kind === "evidence") {
          setFocusedEvidenceId(subject.id);
        }
      }
      const lens = wired ? PANEL_FOR_SUBJECT[subject.kind as SignalSubjectKind] : undefined;
      regions.openDetail(lens ?? panel, subject);
    },
    [focusSubject, regions.openDetail],
  );

  /**
   * Stop speaking for the screen. The session slot goes with the selection, so a
   * reload cannot resurrect a focus the person just dismissed.
   */
  const clearFocus = useCallback(() => {
    setFocusedSubject(null);
    clearSession();
    void apiSetActiveConversationId(null).catch(() => undefined);
  }, []);

  /**
   * The one open-record path: focus the record and open the lens that shows it.
   * A signal card and a briefing line both land here.
   */
  const openRecord = useCallback(
    (kind: SignalSubjectKind, id: string) => {
      // Evidence is focused straight on its id via the state setter (declared
      // above this callback) instead of `focusEvidence`, which is defined later
      // and would hit the temporal dead zone. Other subjects go through the
      // shared focus-subject path.
      if (kind === "evidence") {
        setFocusedEvidenceId(id);
        openPanel("evidence");
        return;
      }
      focusSubject(kind, id);
      const panel = PANEL_FOR_SUBJECT[kind];
      // With a thread open, focusSubject already lands on the subject's own
      // address; only the threadless case still needs the panel opened here.
      if (panel && !conversationId) {
        openPanel(panel);
      }
    },
    [conversationId, focusSubject, openPanel, setFocusedEvidenceId],
  );

  /**
   * What a card does when activated: read the signal, then take the person to
   * the record it names. This is the job `targetId` never did.
   */
  const focusSignalSubject = useCallback(
    (signal: Signal) => {
      if (!signal.read_at) {
        markSignalAsRead(signal.id);
      }
      const kind = signal.subject_kind;
      const id = signal.subject_id;
      if (!kind || !id) {
        return;
      }
      focusSubject(kind, id);
      const panel = PANEL_FOR_SUBJECT[kind];
      if (panel) {
        openDetail(panel, { kind, id });
      }
    },
    [markSignalAsRead, openDetail, focusSubject],
  );

  /**
   * A citation chip opens the record it names: the Evidence lens in the right
   * panel, focused on that row. The snapshot label stays even when the record is gone.
   */
  const focusEvidence = useCallback(
    (evidenceId: string) => {
      setFocusedEvidenceId(evidenceId);
      openDetail("evidence", { kind: "evidence", id: evidenceId });
    },
    [openDetail],
  );

  /**
   * A search hit opens the record it names, focused in the lens that owns it.
   * The Evidence lens scrolls to its row; memory gets the same one-shot focus so
   * a hit is never just "opened" and left for the person to find again.
   */
  const focusObservation = useCallback(
    (observationId: string) => {
      setFocusedObservationId(observationId);
      openPanel("memory");
    },
    [openPanel],
  );

  const openSearch = useCallback(() => setSearchOpen(true), []);
  const closeSearch = useCallback(() => setSearchOpen(false), []);

  /**
   * Where the chip's promise came from: open the lens holding the record the
   * agent was told about, so the person can go read it instead of taking the
   * composer's word for it.
   */
  const revealFocusedSubject = useCallback(() => {
    if (!focusedSubject) {
      return;
    }
    if (focusedSubject.kind === "evidence") {
      focusEvidence(focusedSubject.id);
      return;
    }
    const panel = PANEL_FOR_SUBJECT[focusedSubject.kind];
    if (panel) {
      openDetail(panel, focusedSubject);
    }
  }, [focusedSubject, focusEvidence, openDetail]);

  /**
   * What the snapshot calls the focused record, or null when it holds no such
   * record. The composer chip renders on this, never on the raw selection: an
   * indicator the canvas cannot name would claim a fact the store never said.
   */
  const focusedSubjectLabel = useMemo(
    () => focusLabel(canvasState.data, focusedSubject),
    [canvasState.data, focusedSubject],
  );

  /** The job owning the focused subject, so canvas panels can select it. */
  const focusedJobId = useMemo(() => {
    if (!focusedSubject) {
      return null;
    }
    const data = canvasState.data;
    if (!data) {
      return null;
    }
    const { kind, id } = focusedSubject;
    if (kind === "job") {
      return data.jobs.some((job) => job.id === id) ? id : null;
    }
    if (kind === "step") {
      return data.steps.find((step) => step.id === id)?.job_id ?? null;
    }
    if (kind === "outcome") {
      return data.outcomes.find((outcome) => outcome.id === id)?.job_id ?? null;
    }
    if (kind === "evidence") {
      return (data.evidence ?? []).find((item) => item.id === id)?.job_id ?? null;
    }
    return null;
  }, [focusedSubject, canvasState.data]);

  // The queue owns the follow-up sequence. The controller is created in a
  // mount effect — it reads refs at dispatch time, and doing that during
  // render is exactly what the React compiler forbids — and mirrored into
  // state so the runtime re-binds to its adapter once it exists. A stable
  // ref handle lets the dispatch-time callers reach it without a render race.
  const turnQueueRef = useRef<MessageQueueController | null>(null);
  const queueDispatch = useRef<(message: AppendMessage) => Promise<void>>(
    async () => undefined,
  );
  const [turnQueue, setTurnQueue] = useState<MessageQueueController | null>(null);
  useEffect(() => {
    const controller = createTurnQueue({
      run: (message) => queueDispatch.current(message),
      cancel: () => abortLiveTurn(),
    });
    turnQueueRef.current = controller;
    setTurnQueue(controller);
    return () => {
      turnQueueRef.current = null;
      controller.clear();
    };
  }, [abortLiveTurn]);

  const stopStreaming = useCallback(() => {
    // Stop takes down the live turn (#410), not the lane: pausing the sequence
    // makes a queued follow-up wait for the next send instead of firing off
    // in the wake of the stop.
    turnQueueRef.current?.notifyCancelled();
    abortLiveTurn();
  }, [abortLiveTurn]);

  /**
   * Re-read the history list: the switcher's rows, newest first.
   *
   * Declared before `runTurn` so a turn that creates or titles a thread can
   * refresh the list it is about to join.
   */
  const refreshConversations = useCallback(async () => {
    try {
      setConversations(await apiListConversations());
    } catch {
      /* history is a convenience; the current thread keeps working without it */
    }
  }, []);

  /**
   * One turn, from the user's words to the agent's last part.
   *
   * `base` is the visible path the turn answers, so the same machinery serves a
   * new message, a regeneration, and an edit without three copies of the stream
   * handling. The assistant-ui runtime owns the branch tree; this owns the
   * visible path and the wire.
   */
  const runTurn = useCallback(
    async (
      base: ChatMessage[],
      text: string,
      attachments: ChatAttachment[] = [],
      existingUserMessage?: ChatMessage,
      studyId: string | null = null,
      resume?: { assistantId: string; lastEventId: string; message: ChatMessage },
    ) => {
      const trimmed = text.trim();
      // Starting a turn is separate from a turn being running (#410): the
      // queue serializes dispatches, so a settled stream never overlaps the
      // next one. Direct sends check `streaming` before calling this.
      if (!trimmed && attachments.length === 0) {
        return;
      }

      // The person is writing, so boot's restore is no longer the truth: a late
      // tree would replace the turn they just started (#695 D17).
      restoreAbandoned.current = true;
      setThreadRestoring(false);

      // Sending is the only evidence that matters here. streamChat asks the
      // sidecar first and the browser second, so the first message of a first run
      // is answered whether or not a local server exists. Refusing to try at all
      // because a background probe once said "down" is what made a working studio
      // look broken before the person had done anything.
      cancelScheduledProbes();
      // Writing here is the proof the new thread was wanted: Undo is spent.
      commitNewThread();

      // One clock for the turn: the question and the reply it opens carry the
      // same moment, which is what the transcript dates them by.
      const startedAt = new Date().toISOString();
      const userMessage: ChatMessage = existingUserMessage ?? {
        id: newId(),
        parentId: base.length ? base[base.length - 1].id : null,
        role: "user",
        content: trimmed,
        createdAt: startedAt,
        ...(attachments.length ? { attachments } : {}),
      };
      const assistantId = resume?.assistantId ?? newId();
      const turnStartedAt = Date.now();
      let streamFrames = 0;
      let lastSeq = resume ? seqOfEventId(resume.lastEventId) : 0;
      let lastEventId: string | null = resume?.lastEventId ?? null;
      const history: ChatMessage[] =
        existingUserMessage && base.at(-1)?.id === existingUserMessage.id
          ? base
          : [...base, userMessage];

      if (resume) {
        // A resumed turn is the same message continuing: it keeps its id, its
        // text, and its parts, and the failure it carried is cleared.
        setMessages((prev) =>
          prev.map((message) =>
            message.id === assistantId
              ? {
                  ...message,
                  content: resume.message.content,
                  parts: [...(resume.message.parts ?? [])],
                  error: undefined,
                  resumeFrom: undefined,
                }
              : message,
          ),
        );
      } else {
        setMessages([
          ...history,
          {
            id: assistantId,
            parentId: userMessage.id,
            role: "assistant",
            content: "",
            parts: [],
            createdAt: startedAt,
          },
        ]);
      }
      setStreaming(true);
      setActiveTurnId(assistantId);
      setThinkingPhase("health_check");
      setOfflineReplyFor(null);
      setToolActivity([]);

      const controller = new AbortController();
      liveTurnId.current = assistantId;
      abortRef.current = controller;

      let content = resume?.message.content ?? "";
      let parts: ChatPart[] = [...(resume?.message.parts ?? [])];
      let failure: StudioError | null = null;
      let resumeFrom: string | null = null;
      let terminal = false;
      let stopped = false;
      let toolSeq = 0;

      // Prose is appended to the open text part; a surface opens a new one, so
      // the transcript keeps the agent's order instead of gathering all prose
      // above all cards.
      const appendText = (chunk: string) => {
        if (!chunk) {
          return;
        }
        content += chunk;
        const last = parts[parts.length - 1];
        parts =
          last?.kind === "text"
            ? [...parts.slice(0, -1), { kind: "text", text: last.text + chunk }]
            : [...parts, { kind: "text", text: chunk }];
      };

      const appendReasoning = (chunk: string) => {
        if (!chunk) {
          return;
        }
        const last = parts[parts.length - 1];
        parts =
          last?.kind === "reasoning"
            ? [...parts.slice(0, -1), { kind: "reasoning", text: last.text + chunk }]
            : [...parts, { kind: "reasoning", text: chunk }];
      };

      /** The open tool part for a name, if one is still waiting. */
      const openTool = (name: string) =>
        [...parts]
          .reverse()
          .find(
            (part): part is Extract<ChatPart, { kind: "tool" }> =>
              part.kind === "tool" && part.name === name && part.status === "running",
          );

      const applyToolEvent = (
        name: string,
        status: ToolStatus,
        preview?: string,
        id?: string,
        error?: StudioError,
      ) => {
        const open = openTool(name);
        if (status === "running") {
          if (open) {
            return;
          }
          toolSeq += 1;
          parts = [
            ...parts,
            { kind: "tool", id: id ?? `tool-${toolSeq}`, name, status, startedAt: Date.now() },
          ];
          return;
        }
        if (open) {
          const durationMs =
            open.startedAt === undefined ? undefined : Date.now() - open.startedAt;
          const next = {
            ...open,
            status,
            ...(preview ? { preview } : {}),
            ...(error ? { error } : {}),
            ...(durationMs !== undefined ? { durationMs } : {}),
            // The call settled, so the pending row stops counting: the start is
            // dropped with the status it belonged to.
            startedAt: undefined,
            // A result means the gate was answered; the question is spent.
            approval: undefined,
          };
          parts = [...parts.filter((part) => part !== open), next];
          return;
        }
        toolSeq += 1;
        parts = [
          ...parts,
          {
            kind: "tool",
            id: id ?? `tool-${toolSeq}`,
            name,
            status,
            ...(preview ? { preview } : {}),
            ...(error ? { error } : {}),
          },
        ];
      };

      // A streamed reply arrives one delta at a time, and a render per delta is
      // a render per token. Prose is therefore published once per frame: the
      // accumulated `content` and `parts` are read when the frame fires, not
      // when the delta lands. Everything else — a citation, a tool row, the
      // terminal frame — publishes immediately, and cancels the pending frame
      // first so nothing is rendered out of order.
      let frame: number | null = null;
      let frameKind: "raf" | "timeout" | null = null;

      const flush = () => {
        frame = null;
        frameKind = null;
        setMessages((prev) => {
          const index = prev.findIndex((message) => message.id === assistantId);
          if (index === -1) {
            return prev;
          }
          // Only the streaming message is replaced; every settled message keeps
          // its identity, so a memoised reader of the settled transcript is not
          // asked to render again.
          const next = prev.slice();
          next[index] = {
            ...prev[index],
            content,
            parts: [...parts],
            ...(failure ? { error: failure, retryText: trimmed } : {}),
            ...(resumeFrom ? { resumeFrom } : {}),
          };
          return next;
        });
      };

      const cancelFrame = () => {
        if (frame === null) {
          return;
        }
        if (frameKind === "raf") {
          cancelAnimationFrame(frame);
        } else {
          clearTimeout(frame);
        }
        frame = null;
        frameKind = null;
      };

      /** Batch a streamed delta into the next frame; at most one per frame. */
      const publishStream = () => {
        if (frame !== null) {
          return;
        }
        if (typeof requestAnimationFrame === "function") {
          frameKind = "raf";
          frame = requestAnimationFrame(flush);
        } else {
          // A frame is a wall-clock idea; without rAF the same batching still
          // holds, on the shortest timer that stands in for one.
          frameKind = "timeout";
          frame = setTimeout(flush, 16) as unknown as number;
        }
      };

      const publish = () => {
        // An immediate publish supersedes any pending frame: the same content
        // is rendered now, once, rather than twice.
        cancelFrame();
        flush();
      };

      const handleEvent = (event: RawSseEvent) => {
        // A resumed stream may overlap frames already applied; sequence
        // numbers in the frame id make replay safe to apply twice (#344).
        if (event.id) {
          const seq = seqOfEventId(event.id);
          if (Number.isInteger(seq)) {
            if (seq <= lastSeq) {
              return;
            }
            lastSeq = seq;
            lastEventId = event.id;
          }
        }
        streamFrames += 1;
        switch (event.event) {
          case "status": {
            const phase = String(event.data.phase ?? "");
            setThinkingPhase(phase);
            if (phase === "offline") {
              setOfflineReplyFor(assistantId);
            }
            break;
          }
          case "reasoning": {
            appendReasoning(String(event.data.text ?? ""));
            publishStream();
            break;
          }
          case "delta": {
            appendText(String(event.data.text ?? ""));
            publishStream();
            break;
          }
          case "source": {
            parts = [
              ...parts,
              {
                kind: "source",
                id: String(event.data.id ?? `src-${parts.length}`),
                title: String(event.data.title ?? ""),
                mediaType: String(event.data.mediaType ?? "application/json"),
                ...(event.data.filename ? { filename: String(event.data.filename) } : {}),
              },
            ];
            publish();
            break;
          }
          case "approval": {
            const approvalId = String(event.data.id ?? "");
            if (!approvalId) {
              break;
            }
            parts = [
              ...parts,
              {
                kind: "tool",
                id: String(event.data.tool_call_id ?? `approval-${approvalId}`),
                name: String(event.data.name ?? ""),
                status: "running",
                startedAt: Date.now(),
                approval: {
                  id: approvalId,
                  prompt: String(event.data.prompt ?? "Allow this change?"),
                  ...(isArguments(event.data.arguments)
                    ? { arguments: event.data.arguments }
                    : {}),
                },
              },
            ];
            publish();
            break;
          }
          case "score_plan": {
            const plan = readScorePlan(event.data);
            if (plan) {
              setScorePlans((prev) => {
                const others = prev.filter(
                  (item) =>
                    item.id !== plan.id &&
                    !(
                      item.status === "open" &&
                      plan.status === "open" &&
                      item.conversation_id === plan.conversation_id &&
                      item.statement === plan.statement &&
                      (item.job_id ?? null) === (plan.job_id ?? null)
                    ),
                );
                return [...others, plan];
              });
            }
            break;
          }
          case "ui": {
            // Validate again on arrival: the connection is local but the
            // renderer must never trust a shape it has not checked.
            const parsed = parseUiSpec(event.data.spec, catalogManifest());
            if (parsed.ok) {
              parts = [
                ...parts,
                { kind: "ui", id: String(event.data.id ?? `ui-${parts.length}`), node: parsed.node },
              ];
              publish();
            }
            break;
          }
          case "tool": {
            const name = String(event.data.name ?? "");
            const status = String(event.data.status ?? "");
            const mapped: ToolStatus =
              status === "ok" || status === "error" || status === "declined" ? status : "running";
            const toolError = readToolError(event.data.error);
            applyToolEvent(
              name,
              mapped,
              event.data.preview ? String(event.data.preview) : undefined,
              undefined,
              toolError,
            );
            setToolActivity((prev) => [
              ...prev,
              {
                name,
                status,
                ...(event.data.preview ? { preview: String(event.data.preview) } : {}),
                ...(toolError ? { error: toolError } : {}),
              },
            ]);
            publish();
            break;
          }
          case "message": {
            terminal = true;
            // The terminal frame is authoritative for the prose, but it must
            // never erase structured parts: thinking, tool calls, citations,
            // and surfaces sit between the paragraphs that frame them.
            content = String(event.data.content ?? content);
            const claims = readClaims(event.data.claims);
            if (claims.length > 0) {
              // The finished list replaces the streamed prose in place, so each
              // sentence keeps its own chip.
              let preceding = 0;
              for (const part of parts) {
                if (part.kind === "text") {
                  break;
                }
                preceding += 1;
              }
              const structured = parts.filter((part) => part.kind !== "text");
              parts = [
                ...structured.slice(0, preceding),
                { kind: "claims", content, claims },
                ...structured.slice(preceding),
              ];
            } else if (content && !parts.some((part) => part.kind === "text")) {
              parts = [...parts, { kind: "text", text: content }];
            }
            publish();
            break;
          }
          case "conversation": {
            const id = String(event.data.id ?? "");
            if (id) {
              setConversationId(id);
              // The thread was just created or titled: the history list would
              // otherwise show yesterday's answer until a reload.
              void refreshConversations();
            }
            break;
          }
          case "memory": {
            const observation = event.data.observation as Observation | undefined;
            if (observation?.id) {
              setMemory((prev) =>
                prev.some((item) => item.id === observation.id)
                  ? prev.map((item) => (item.id === observation.id ? observation : item))
                  : [...prev, observation],
              );
            }
            break;
          }
          case "canvas_dirty":
            void refreshCanvas();
            break;
          case "connector": {
            if (String(event.data.status ?? "") === "error") {
              const reason = String(event.data.error ?? "The connector could not be added.");
              setMessages((prev) => [
                ...prev,
                {
                  id: newId(),
                  parentId: assistantId,
                  role: "notice",
                  content: `Connector failed: ${reason}`,
                },
              ]);
            } else {
              setConnectorSuggestions((prev) => {
                const id = String(event.data?.preset ?? event.data?.name ?? "");
                if (!id || prev.includes(id)) {
                  return prev;
                }
                return [...prev, id];
              });
            }
            void refreshConnectors();
            break;
          }
          case "tier": {
            // Additive routing-tier metadata from ChatOrchestrator; no-op for now
            // so clients that ignore it remain unaffected.
            break;
          }
          case "error": {
            terminal = true;
            failure = readStudioError(event.data.error);
            // A server-emitted error frame ends the generator, so no later
            // frames exist to rejoin. Only client transport exhaustion after
            // automatic replay gives up keeps a resume point (#424).
            if (
              !resume &&
              event.data.transport_exhausted === true &&
              failure.retryable &&
              lastEventId
            ) {
              resumeFrom = lastEventId;
            }
            publish();
            break;
          }
          default:
            break;
        }
      };

      try {
        const stream = resume
          ? resumeChatStream(assistantId, resume.lastEventId, handleEvent, controller.signal)
          : streamChat(
              {
                base_url: settings.base_url,
                api_key: settings.api_key,
                model: settings.model_name,
                mcp_url: settings.mcp_url,
                model_selection:
                  settingsRef.current.model_selection ?? settings.model_selection ?? "auto",
                messages: history,
                brief,
                ui_catalog: catalogManifest(),
                conversation_id: conversationId,
                attachments,
                approvals: true,
                assistant_id: assistantId,
                focus: focusPointer(focusedSubject),
                study_id: studyId,
              },
              handleEvent,
              controller.signal,
            );
        await stream;
      } catch (error) {
        const aborted = (error as Error).name === "AbortError";
        if (aborted) {
          // An abort is the user's own doing: drop the empty placeholder, keep
          // the question, and report no failure — the assistant did not break.
          stopped = true;
          // The deltas that arrived before the abort are still in the closure,
          // not yet in a frame. Publishing flushes them synchronously — and
          // cancels the pending frame — so the partial answer is what stays on
          // screen, and the empty placeholder is the only thing dropped.
          publish();
          setMessages((prev) =>
            prev.filter((message) => message.id !== assistantId || message.content !== ""),
          );
        } else {
          terminal = true;
          failure = asStudioError(error);
          recordStudioError(failure, "/api/chat");
          // A dropped turn stays resumable only where the client knows the last
          // event it applied; a stream without frame ids leaves no resume
          // point. One resume attempt per drop: a second failure keeps the
          // answer and shows the panel rather than offering a dead rejoin.
          if (!resume && lastEventId) {
            resumeFrom = lastEventId;
          }
          publish();
        }
      } finally {
        if (!terminal && !failure && !stopped) {
          // The stream ended without a message or an error: something failed
          // silently, and the user must still be told.
          failure = {
            code: "internal",
            message: "The assistant stopped before answering.",
            suggestion: "Try again — your question is still here.",
            retryable: true,
          };
          recordStudioError(failure, "/api/chat");
          if (!resume && lastEventId) {
            resumeFrom = lastEventId;
          }
          publish();
        }
        if (
          resumeFrom &&
          !capabilitiesRef.current.some((capability) => capability.id === "chat-resume")
        ) {
          void refreshCapabilities();
        }
        recordStream({
          assistant_id: assistantId,
          frames: streamFrames,
          terminal: failure ? "failed" : stopped ? "stopped" : "completed",
          duration_ms: Math.max(0, Date.now() - turnStartedAt),
        });
        if (liveTurnId.current === assistantId) {
          // Only the newest turn on the wire may clear the running state: a
          // steered cut-in is already live while this one settles (#410).
          liveTurnId.current = null;
          setActiveTurnId(null);
          setStreaming(false);
          setThinkingPhase(null);
          abortRef.current = null;
        }
      }
    },
    [
      settings,
      brief,
      conversationId,
      focusedSubject,
      refreshCanvas,
      refreshCapabilities,
      refreshConnectors,
      refreshConversations,
      cancelScheduledProbes,
      commitNewThread,
    ],
  );

  // The newest transcript and turn machinery, handed to the queue after every
  // commit. No send can happen before the first commit's effects have run.
  useEffect(() => {
    queueDispatch.current = async (message) => {
      const custom = message.metadata?.custom as
      | { quote?: ComposerQuote; attachments?: ChatAttachment[]; studyId?: string }
      | undefined;
      await runTurn(
        messages,
        textWithQuote(textOf(message), custom?.quote),
        // A composer send carries file ids the attachment adapter can re-read; a
        // studio send carries the prepared extraction itself (see #410's queue).
        custom?.attachments ?? preparedAttachments(message.attachments),
        undefined,
        custom?.studyId ?? null,
      );
    };
  });

  const sendMessage = useCallback(
    async (text: string, attachments: ChatAttachment[] = [], studyId?: string | null) => {
      const trimmed = text.trim();
      if (!trimmed && attachments.length === 0) {
        return;
      }
      // Every send enters through the queue (#410): idle, the controller
      // dispatches it synchronously — the old direct path; mid-run, it joins
      // the lane. A ref-read of "is a turn open" would race two same-tick
      // sends; the controller's busy edge is the one that cannot. The promise
      // settles when the send is accepted into the sequence, not when its
      // turn answers.
      turnQueue?.adapter.enqueue(
        queuedUserMessage(
          trimmed,
          messages.length ? messages[messages.length - 1].id : null,
          attachments,
          studyId,
        ),
      );
    },
    [messages, turnQueue],
  );

  /**
   * The turn after `messageId` is regenerated as a sibling, so the previous
   * answer is still there behind the branch picker.
   */
  const regenerateFrom = useCallback(
    async (messageId: string | null) => {
      if (streaming) {
        return;
      }
      const index = messageId
        ? messages.findIndex((message) => message.id === messageId)
        : messages.length - 1;
      if (index < 0) {
        return;
      }
      const target = messages[index];
      const questionIndex =
        target?.role === "user"
          ? index
          : target?.role === "assistant"
            ? index - 1
            : -1;
      const question = messages[questionIndex];
      if (!question || question.role !== "user") {
        return;
      }
      await runTurn(
        messages.slice(0, questionIndex + 1),
        question.content,
        question.attachments ?? [],
        question,
      );
    },
    [messages, runTurn, streaming],
  );

  const editFrom = useCallback(
    async (messageId: string | null, text: string, attachments: ChatAttachment[] = []) => {
      if (streaming) {
        return;
      }
      const index = messageId
        ? messages.findIndex((message) => message.id === messageId)
        : messages.length - 1;
      const original = messages[index];
      if (index < 0 || original?.role !== "user") {
        return;
      }
      const edited: ChatMessage = {
        ...original,
        id: newId(),
        content: text.trim(),
        ...(attachments.length ? { attachments } : { attachments: undefined }),
      };
      await runTurn(messages.slice(0, index), edited.content, attachments, edited);
    },
    [messages, runTurn, streaming],
  );

  /**
   * Drop a failed send from the transcript (#405).
   *
   * A failed reply is a row the person can retry; it is also a row they should
   * be able to put down. Today the only way out is to send something new, so the
   * dead row and its question stay on screen forever. This removes the failed
   * reply and the user turn it answered together — the pair is one send — plus
   * any notice that hung off the reply, so the thread reads as though the send
   * never left. It never touches a turn that did not fail, and it never touches
   * the composer: the caller decides whether to offer the text back.
   */
  const dismissFailedTurn = useCallback(
    (messageId: string | null) => {
      if (!messageId) {
        return;
      }
      setMessages((prev) => {
        const failed = prev.find((message) => message.id === messageId);
        if (!failed || failed.role !== "assistant" || !failed.error) {
          return prev;
        }
        const doomed = new Set<string>([messageId]);
        // The question this reply answered is part of the same send.
        if (failed.parentId) {
          const question = prev.find((message) => message.id === failed.parentId);
          if (question?.role === "user") {
            doomed.add(question.id);
          }
        }
        // Notices the reply produced are commentary on it, not history.
        for (const message of prev) {
          if (message.role === "notice" && message.parentId && doomed.has(message.parentId)) {
            doomed.add(message.id);
          }
        }
        return prev.filter((message) => !doomed.has(message.id));
      });
    },
    [],
  );

  /**
   * Continue a dropped reply from the last event it received (#424).
   *
   * The assistant message is the same one: its text and parts stay, the failure
   * clears, and only the frames after `resumeFrom` are applied. Nothing here
   * starts a second answer.
   */
  const resumeTurn = useCallback(
    async (messageId: string | null) => {
      if (!messageId || streaming) {
        return;
      }
      const index = messages.findIndex((message) => message.id === messageId);
      const failed = messages[index];
      if (!failed || failed.role !== "assistant" || !failed.resumeFrom) {
        return;
      }
      const questionIndex = failed.parentId
        ? messages.findIndex((message) => message.id === failed.parentId)
        : index - 1;
      const question = messages[questionIndex];
      if (!question || question.role !== "user") {
        return;
      }
      turnQueueRef.current?.notifyBusy();
      try {
        await runTurn(
          messages.slice(0, questionIndex + 1),
          question.content,
          question.attachments ?? [],
          question,
          null,
          {
            assistantId: failed.id,
            lastEventId: failed.resumeFrom,
            message: failed,
          },
        );
      } finally {
        turnQueueRef.current?.notifyIdle();
      }
    },
    [messages, runTurn, streaming],
  );

  const switchBranch = useCallback(
    (next: ChatMessage[]) => {
      setMessages(next);
      const head = next.length ? next[next.length - 1].id : null;
      if (conversationId) {
        // The branch a person chose is the one that opens next time.
        void apiSetConversationHead(conversationId, head).catch(() => undefined);
      }
    },
    [conversationId],
  );

  const respondToApproval = useCallback(
    async (approvalId: string, approved: boolean, reason = "") => {
      try {
        await apiResolveApproval(approvalId, approved, reason);
      } catch {
        pushToast("error", "That approval request is no longer waiting.");
      }
      // The paused stream carries the outcome; the local question is spent
      // either way, and a stale prompt must not invite a second click.
      setMessages((prev) =>
        prev.map((message) => ({
          ...message,
          ...(message.parts
            ? {
                parts: message.parts.map((part) =>
                  part.kind === "tool" && part.approval?.id === approvalId
                    ? { ...part, approval: undefined }
                    : part,
                ),
              }
            : {}),
        })),
      );
    },
    [pushToast],
  );

  const resolveScorePlan = useCallback(
    async (
      planId: string,
      payload: ResolveScorePlanPayload,
    ): Promise<ScorePlan | null> => {
      try {
        const plan = await apiResolveScorePlan(planId, payload);
        setScorePlans((prev) => prev.map((item) => (item.id === plan.id ? plan : item)));
        return plan;
      } catch (error) {
        const problem = asStudioError(error);
        recordStudioError(problem, `/api/score-plans/${planId}`);
        pushToast("error", problem.message);
        return null;
      }
    },
    [pushToast],
  );


  /** The single conversational exit from any lens, whichever region holds it. */
  const ask = useCallback(
    (intent: string, studyId?: string | null) => {
      regions.closeDetail();
      regions.closeStageView();
      void sendMessage(intent, [], studyId);
    },
    [sendMessage, regions.closeDetail, regions.closeStageView],
  );

  const refreshMemory = useCallback(async () => {
    setMemoryLoading(true);
    try {
      setMemory(await fetchMemory());
    } catch {
      /* memory is a convenience; the studio keeps working without it */
    } finally {
      setMemoryLoading(false);
    }
  }, []);

  const addObservation = useCallback(
    async (payload: AddObservationPayload) => {
      try {
        const observation = await apiAddObservation(payload);
        setMemory((prev) => [...prev, observation]);
        return observation;
      } catch (error) {
        reportWriteFailure(error, "I couldn't save that context.");
        return null;
      }
    },
    [reportWriteFailure],
  );

  const updateObservation = useCallback(
    async (observationId: string, payload: UpdateObservationPayload) => {
      try {
        const observation = await apiUpdateObservation(observationId, payload);
        setMemory((prev) =>
          observation.status === "dismissed"
            ? prev.filter((item) => item.id !== observationId)
            : prev.map((item) => (item.id === observationId ? observation : item)),
        );
        return observation;
      } catch (error) {
        reportWriteFailure(error, "I couldn't update that context.");
        return null;
      }
    },
    [reportWriteFailure],
  );

  const deleteObservation = useCallback(
    async (observationId: string) => {
      try {
        await apiDeleteObservation(observationId);
        setMemory((prev) => prev.filter((item) => item.id !== observationId));
      } catch (error) {
        const problem = asStudioError(error);
        recordStudioError(problem, "/api/memory/observations");
        reportWriteFailure(error, "I couldn't forget that.");
      }
    },
    [reportWriteFailure],
  );

  const clearMemory = useCallback(async () => {
    try {
      await apiClearMemory();
      openRequestIdRef.current += 1;
      abortLiveTurn();
      turnQueueRef.current?.clear();
      setStreaming(false);
      setThinkingPhase(null);
      setOfflineReplyFor(null);
      setMemory([]);
      setConversations([]);
      setConversationId(null);
      saveConversationId(null);
      setMessages([]);
      setScorePlans([]);
      setToolActivity([]);
      briefRef.current = null;
      setBrief(null);
      setTheses([]);
      try {
        localStorage.removeItem(BRIEF_KEY);
        localStorage.removeItem(THESES_KEY);
      } catch {
        /* storage unavailable */
      }
      if (isStarterCanvas(canvasDataRef.current)) {
        void refreshCanvasRef.current();
      }
    } catch (error) {
      const problem = asStudioError(error);
      recordStudioError(problem, "/api/memory");
      reportWriteFailure(error, "I couldn't clear what I've learned.");
    }
  }, [abortLiveTurn, reportWriteFailure]);

  const openConversation = useCallback(
    async (targetId: string, options?: { syncRoute?: boolean }) => {
      const requestId = ++openRequestIdRef.current;
      openingThreadRef.current = targetId;
      abortLiveTurn();
      setStreaming(false);
      setThinkingPhase(null);
      setOfflineReplyFor(null);
      setScorePlans([]);
      setToolActivity([]);
      // The tree, not the flat turn list: a thread with branches must open on
      // the branch that was visible when it was left. A conversation is never
      // opened without its turns.
      try {
        const tree = await fetchConversationTree(targetId);
        const ratings = await ratingsFor(targetId);
        if (openRequestIdRef.current !== requestId) {
          return;
        }
        openingThreadRef.current = null;
        conversationIdRef.current = targetId;
        setThreadRestoring(false);
        setConversationId(targetId);
        setMessages(turnsToMessages(tree.messages, tree.head_id, ratings));
        if (options?.syncRoute !== false) {
          navigateTo({ name: "thread", threadId: targetId });
        }
        void refreshConversations();
      } catch (error) {
        if (openRequestIdRef.current === requestId) {
          openingThreadRef.current = null;
        }
        throw error;
      }
    },
    [abortLiveTurn, refreshConversations, navigateTo],
  );

  useEffect(() => {
    openConversationRef.current = openConversation;
  }, [openConversation]);

  // A deep link is a promise: the thread named in the address bar is opened,
  // not merely named, so a reload lands in the lens the person left. Later
  // navigations go through `navigateTo`, so this runs once, on boot.
  useEffect(() => {
    if (
      initialRoute.name === "thread" ||
      initialRoute.name === "threadPanel" ||
      initialRoute.name === "threadPanelSubject"
    ) {
      // Deferred by a microtask so the load never sets state during the effect
      // that asked for it; the thread still opens before the first paint ends.
      const threadId = initialRoute.threadId;
      void Promise.resolve().then(() => openConversation(threadId, { syncRoute: false }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Remove one thread and its turns, then re-read the history.
   *
   * Deleting the thread that is open leaves nothing on the stage, so the stage
   * is cleared to the empty state rather than left pointing at a row that is
   * gone. A failed delete changes nothing the person can see.
   */
  const deleteConversation = useCallback(
    async (targetId: string) => {
      const wasOpen = targetId === conversationId;
      if (wasOpen || targetId === openingThreadRef.current) {
        // Stop the reply before the delete is asked for, not after it answers:
        // a turn that arrives while the sidecar is deleting would be appended
        // to a conversation that is about to be gone.
        openRequestIdRef.current += 1;
        abortLiveTurn();
        turnQueueRef.current?.clear();
        setStreaming(false);
        setThinkingPhase(null);
        setOfflineReplyFor(null);
      }
      try {
        await apiDeleteConversation(targetId);
      } catch (error) {
        const problem = asStudioError(error);
        recordStudioError(problem, `/api/conversations/${targetId}`);
        pushToast("error", "I couldn't delete that conversation.");
        return false;
      }
      if (wasOpen) {
        setToolActivity([]);
        setScorePlans([]);
        setMessages([]);
        setConversationId(null);
      }
      await refreshConversations();
      return true;
    },
    [abortLiveTurn, conversationId, pushToast, refreshConversations],
  );

  /**
   * Give one thread a new name, and re-read the history.
   *
   * The list is re-read rather than patched in place so the renamed thread
   * moves to the top — its `updated_at` was just touched — exactly as a reload
   * would show it. A failed rename changes nothing the person can see.
   */
  const renameConversation = useCallback(
    async (targetId: string, title: string) => {
      try {
        await apiRenameConversation(targetId, title);
      } catch (error) {
        const problem = asStudioError(error);
        recordStudioError(problem, `/api/conversations/${targetId}`);
        pushToast("error", "I couldn't rename that conversation.");
        return false;
      }
      await refreshConversations();
      return true;
    },
    [pushToast, refreshConversations],
  );

  const clearChat = useCallback(() => {
    openRequestIdRef.current += 1;
    abortLiveTurn();
    // A fresh chat is also a fresh lane: follow-ups typed for the old
    // conversation must not fire into the new one.
    turnQueueRef.current?.clear();
    setMessages([]);
    setScorePlans([]);
    setToolActivity([]);
    setStreaming(false);
    setThinkingPhase(null);
    setOfflineReplyFor(null);
    setConversationId(null);
    void apiCreateConversation()
      .then((conversation) => {
        setConversationId((current) => current ?? conversation.id);
        navigateTo({ name: "thread", threadId: conversation.id }, true);
      })
      .catch(() => undefined);
  }, [abortLiveTurn, navigateTo]);

  // First paint shows the person's own work; nothing that nobody asked for gets
  // to declare the studio broken. Boot order, and why nothing on the first
  // screen waits on the network:
  //   1. Local data first — the canvas, memory, and the latest conversation read
  //      from IndexedDB and paint the person's own work one tick after mount.
  //   2. Config alongside it, never a gate. `fetchConfig` bounds itself, so a
  //      request that hangs cannot hold anything behind it; boot carries on with
  //      the defaults it already has.
  //   3. Everything else last — connectors, presets, featured, and the capability
  //      probes (which ride along with the health survey) belong to Settings and
  //      the tour, not the stage, so they wait for idle.
  useEffect(() => {
    let cancelled = false;
    const bootRequestId = openRequestIdRef.current;

    // A restore that never answers must not hide the hero forever: after a
    // bounded wait the home stage owns the screen and a late result is ignored.
    const restoreTimer = window.setTimeout(() => {
      restoreAbandoned.current = true;
      if (!cancelled) {
        setThreadRestoring(false);
      }
    }, RESTORE_TIMEOUT_MS);

    const isStaleRestore = () =>
      cancelled || restoreAbandoned.current || openRequestIdRef.current !== bootRequestId;

    // Capture a legacy key a previous version left in the browser *before*
    // anything else: it must survive a config failure and must not be raced by
    // saveSettings. It is captured lazily in state above and handed to the
    // sidecar's write-only store by the migration effect below, which runs
    // independently of config.

    // (1) The board and the thread are local data: they read from IndexedDB and never
    // wait on a server that may not exist. They land one tick after mount, so the
    // first thing painted is the shell and not a render inside a render.
    const loadLocalData = async () => {
      await Promise.resolve();
      if (isStaleRestore()) {
        window.clearTimeout(restoreTimer);
        if (!cancelled) {
          setThreadRestoring(false);
        }
        return;
      }
      void refreshCanvas();
      void refreshMemory();
      void refreshConversations();
      let storedId = await fetchActiveConversationId().catch(() => null);
      storedId ??= loadConversationId();
      if (isStaleRestore()) {
        window.clearTimeout(restoreTimer);
        if (!cancelled) {
          setThreadRestoring(false);
        }
        return;
      }
      if (storedId) {
        try {
          const tree = await fetchConversationTree(storedId);
          const ratings = await ratingsFor(tree.conversation.id);
          if (isStaleRestore()) {
            window.clearTimeout(restoreTimer);
            if (!cancelled) {
              setThreadRestoring(false);
            }
            return;
          }
          setConversationId(tree.conversation.id);
          setMessages(turnsToMessages(tree.messages, tree.head_id, ratings));
          saveConversationId(tree.conversation.id);
          void apiSetActiveConversationId(tree.conversation.id).catch(() => undefined);
          window.clearTimeout(restoreTimer);
          setThreadRestoring(false);
          return;
        } catch {
          // The preference can outlive its conversation after a data reset.
          saveConversationId(null);
          void apiSetActiveConversationId(null).catch(() => undefined);
          if (isStaleRestore()) {
            window.clearTimeout(restoreTimer);
            if (!cancelled) {
              setThreadRestoring(false);
            }
            return;
          }
        }
      }
      const { conversation } = await fetchLatestConversation();
      if (isStaleRestore()) {
        window.clearTimeout(restoreTimer);
        if (!cancelled) {
          setThreadRestoring(false);
        }
        return;
      }
      if (!conversation) {
        // Nothing to reopen: home paints once, and it is the truth.
        window.clearTimeout(restoreTimer);
        setThreadRestoring(false);
        return;
      }
      // The tree, not the flat turn list: a conversation with branches
      // must open on the branch that was visible when it was left.
      const tree = await fetchConversationTree(conversation.id);
      const ratings = await ratingsFor(conversation.id);
      if (isStaleRestore()) {
        window.clearTimeout(restoreTimer);
        if (!cancelled) {
          setThreadRestoring(false);
        }
        return;
      }
      // The thread is named only once its turns are in hand: a tree that fails
      // leaves no id behind, so the next turn starts fresh rather than appending
      // to the thread that could not be reopened (#695 D17).
      setConversationId(conversation.id);
      setMessages(turnsToMessages(tree.messages, tree.head_id, ratings));
      window.clearTimeout(restoreTimer);
      setThreadRestoring(false);
    };
    void loadLocalData().catch((error) => {
      // A restore that fails still paints home; the flag must settle either way.
      window.clearTimeout(restoreTimer);
      if (isStaleRestore()) {
        if (!cancelled) {
          setThreadRestoring(false);
        }
        return;
      }
      const problem = asStudioError(error);
      if (problem.code === "unauthorized") {
        // The sidecar is running but this browser has no token. Say that, not
        // "your thread could not be reopened", so Retry has an obvious meaning.
        setSidecarAuthRefused(true);
        setRestoreFailed(false);
        setThreadRestoring(false);
        return;
      }
      setRestoreFailed(true);
      setThreadRestoring(false);
    });

    // Configuration is a convenience, not a gate. It may fill defaults for a
    // browser that has none; a failure is silent, because a hosted studio with no
    // sidecar configured answers 502 by design and that is not an outage. A
    // damaged database is the one exception: the sidecar is up and telling us the
    // only copy is damaged, so the failure page replaces the shell rather than
    // letting the board look merely empty.
    fetchConfig()
      .then((defaults) => {
        if (cancelled) {
          return;
        }
        setSidecarReachable(true);
        setBootError(null);
        if (localStorage.getItem(SETTINGS_KEY) === null) {
          saveSettings(defaults);
        }
      })
      .catch((error) => {
        if (cancelled) {
          return;
        }
        noteAuthFailure(error);
        const problem = asStudioError(error);
        if (problem.code === "store_corrupt") {
          setBootError(problem);
          setSidecarReachable(true);
        }
      });

    // Status rows, capabilities, and the connector list are read in Settings and
    // in the tour, not on the stage. Let the first screen settle; give the probes
    // up entirely if the person starts talking before the browser is idle.
    const probe = () => {
      idleProbeRef.current = null;
      if (cancelled) {
        return;
      }
      void checkConnections({}, "recovery");
      void refreshConnectors();
      void refreshPresets();
      void refreshFeatured();
    };
    if (typeof window.requestIdleCallback === "function") {
      const handle = window.requestIdleCallback(probe, { timeout: PROBE_IDLE_TIMEOUT_MS });
      idleProbeRef.current = { cancel: () => window.cancelIdleCallback(handle) };
    } else {
      const timer = window.setTimeout(probe, PROBE_IDLE_TIMEOUT_MS);
      idleProbeRef.current = { cancel: () => window.clearTimeout(timer) };
    }

    return () => {
      cancelled = true;
      window.clearTimeout(restoreTimer);
      const handle = idleProbeRef.current;
      idleProbeRef.current = null;
      handle?.cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Migrate a key a previous version left in the browser to the sidecar's
  // write-only store. This runs independently of config: if the sidecar is
  // down or the store is unwritable, the browser copy is kept and the captured
  // key is retained so migration can be retried. The key is deleted from the
  // browser only after the sidecar has accepted it.
  useEffect(() => {
    let cancelled = false;
    let settled = false;

    const legacyKey = migrationKey;
    if (!legacyKey) {
      // Nothing to migrate: make sure the browser copy is gone.
      clearLegacyApiKey();
      return;
    }

    async function run(key: string) {
      try {
        await apiSaveModelKey(key);
        if (cancelled || settled) {
          return;
        }
        settled = true;
        // The sidecar accepted the key: it is now safe to drop the browser copy.
        clearLegacyApiKey();
        setMigrationKey(null);
        setMigrationError(null);
      } catch (caught) {
        if (cancelled || settled) {
          return;
        }
        settled = true;
        setMigrationError(asStudioError(caught));
        // Keep the browser copy and the captured key so the person can retry
        // once the sidecar is reachable again. The key is not lost.
      }
    }

    void run(legacyKey);
    return () => {
      cancelled = true;
      settled = true;
    };
  }, [migrationKey]);

  const retryLegacyMigration = useCallback(async () => {
    if (!migrationKey) {
      return;
    }
    setMigrationError(null);
    try {
      await apiSaveModelKey(migrationKey);
      clearLegacyApiKey();
      setMigrationKey(null);
      setMigrationError(null);
    } catch (caught) {
      setMigrationError(asStudioError(caught));
    }
  }, [migrationKey]);

  // Probing on a schedule that respects the person (#535). One scheduler owns
  // the timer: 30 s while the tab is visible, doubling to a five-minute cap on
  // consecutive failures, and nothing at all while the tab is hidden. On return
  // it probes once, but only if the last answer has gone stale. This may retire
  // a warning, never raise one.
  useEffect(() => {
    const scheduler = createProbeScheduler({
      probe: () => probeNowRef.current(),
    });
    probeSchedulerRef.current = scheduler;
    scheduler.start();
    return () => {
      scheduler.stop();
      probeSchedulerRef.current = null;
    };
  }, []);

  // While the breaker is open the countdown is the only thing changing, so tick
  // it once a second — the timer that carries it is separate from the probe
  // schedule, and it stops the moment the breaker closes or is reset (#536).
  useEffect(() => {
    if (probeRetry.state !== "open") {
      return;
    }
    const timer = window.setInterval(publishProbeRetry, 1_000);
    return () => window.clearInterval(timer);
  }, [probeRetry.state, publishProbeRetry]);

  // A network that comes back is worth one probe; a network that goes away is
  // worth one sentence and no further requests until it returns. The scheduler
  // itself keeps running, so the timer resumes with the connection.
  useEffect(() => {
    const onOnline = () => {
      probeSchedulerRef.current?.check();
    };
    const onOffline = () => {
      applyOffline();
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [applyOffline]);

  // A settings edit that changes what the studio talks to is a person changing
  // the endpoint, so it earns one probe — debounced, because typing a URL is
  // many changes in a row, and restarting the cadence, because the endpoint
  // that failed is not the one they just entered. The debounce timer lives on
  // the ref and is scheduled by `saveSettings`, so a re-render that only swaps
  // the probe's identity cannot cancel the probe it just promised.
  useEffect(() => {
    settingsProbeRef.current = () => {
      if (!isOnline()) {
        applyOffline();
        return;
      }
      void surveyConnections({})
        .then((report) => applyReport(report, "evidence"))
        .then(() => probeSchedulerRef.current?.reset())
        .catch(() => undefined);
    };
  }, [surveyConnections, applyReport, applyOffline]);

  // Hand the pending settings probe back on unmount, and only on unmount.
  useEffect(
    () => () => {
      if (settingsProbeTimerRef.current !== null) {
        clearTimeout(settingsProbeTimerRef.current);
        settingsProbeTimerRef.current = null;
      }
    },
    [],
  );

  // The inbox is server state, so it is re-read rather than remembered: every
  // minute the window is up, and the moment it comes back into focus.
  useEffect(() => {
    const poll = () => {
      if (document.visibilityState === "visible") {
        void refreshSignals();
      }
    };

    const timer = window.setInterval(poll, SIGNAL_POLL_INTERVAL_MS);
    document.addEventListener("visibilitychange", poll);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [refreshSignals]);

  // The canvas is one state, not four booleans: an empty board and a failed
  // board must never look the same.
  const canvas = canvasState.data;
  const canvasLoading = canvasState.kind === "loading";
  const canvasError = canvasState.kind === "error" ? canvasState.error : null;

  /**
   * The canvas's two values (#505), split so a reader and a writer never share
   * a dependency. The state value changes when the board changes; the actions
   * value keeps its identity across those changes because every mutator below
   * is a `useCallback` whose own dependencies are settings, toasts, and the
   * refresh itself — none of which move when a refresh lands.
   */
  const canvasStateValue = useMemo<CanvasStateValue>(
    () => ({ canvas, canvasLoading, canvasCached, canvasState, canvasError }),
    [canvas, canvasLoading, canvasCached, canvasState, canvasError],
  );
  const canvasActionsValue = useMemo<CanvasActionsValue>(
    () => ({
      refreshCanvas,
      addStep,
      addOutcome,
      createJob,
      updateJob,
      deleteJob,
      updateStep,
      deleteStep,
      updateOutcome,
      scoreOutcome,
      importInterview,
      deleteOutcome,
      deleteEvidence,
      promoteEvidence,
    }),
    [
      refreshCanvas,
      addStep,
      addOutcome,
      createJob,
      updateJob,
      deleteJob,
      updateStep,
      deleteStep,
      updateOutcome,
      deleteOutcome,
      deleteEvidence,
      promoteEvidence,
    ],
  );

  // Re-probe after the person restored a backup: a clean answer clears the boot
  // page and re-hydrates the studio in place.
  const recheckBoot = useCallback(async () => {
    try {
      const defaults = await fetchConfig();
      setSidecarReachable(true);
      setBootError(null);
      if (localStorage.getItem(SETTINGS_KEY) === null) {
        saveSettings(defaults);
      }
    } catch (error) {
      const problem = asStudioError(error);
      if (problem.code === "store_corrupt") {
        setBootError(problem);
        setSidecarReachable(true);
        return;
      }
      setSidecarReachable(false);
      return;
    }
    void refreshCapabilities();
    void refreshCanvas();
    void refreshConnectors();
    void refreshPresets();
    void refreshFeatured();
    void refreshMemory();
  }, [
    saveSettings,
    refreshCapabilities,
    refreshCanvas,
    refreshConnectors,
    refreshPresets,
    refreshFeatured,
    refreshMemory,
  ]);

  const deviceStatus = useMemo(
    () => deriveDeviceStatus(capabilities, capabilitiesCheckedAt),
    [capabilities, capabilitiesCheckedAt],
  );

  /** The one sentence for an endpoint the page's policy refused (#1295). */
  const hostPolicyReason = useMemo(
    () => (hostPolicyOrigin ? hostPolicyBlockedReason(hostPolicyOrigin) : null),
    [hostPolicyOrigin],
  );

  const value = useMemo<StudioCompositeValue>(
    () => ({
      settings,
      saveSettings,
      displayName,
      setDisplayName,
      userProfile,
      updateUserProfile,
      settingsSectionRequest,
      openSettingsSection,
      brief,
      saveBrief,
      briefSavedCount,
      recordBriefSaved,
      setupOpen,
      openSetup,
      closeSetup,
      pendingStarterReferenceId,
      clearPendingStarterReference,
      boardStoredLocally,
      llmHealth,
      probeRetry,
      models,
      modelsLoading,
      modelsMessage,
      refreshModels,
      mcpReachable,
      sidecarReachable,
      bootError,
      migrationError,
      recheckBoot,
      retryLegacyMigration,
      dismissedSidecarNotice,
      storageFull,
      exportWorkspace,
      dismissSidecarNotice,
      recheckConnections,
      checkConnections,
      surveyConnections,
      messages,
      threadRestoring,
      restoreFailed,
      sidecarAuthRefused,
      retrySidecarAuth,
      streaming,
      activeTurnId,
      thinkingPhase,
      toolActivity,
      sendMessage,
      regenerateFrom,
      editFrom,
      dismissFailedTurn,
      resumeTurn,
      switchBranch,
      respondToApproval,
      scorePlans,
      resolveScorePlan,
      stopStreaming,
      queue: turnQueue?.adapter ?? null,
      clearChat,
      startNewThread,
      conversationId,
      conversations,
      refreshConversations,
      openConversation,
      deleteConversation,
      renameConversation,
      memory,
      memoryLoading,
      refreshMemory,
      addObservation,
      updateObservation,
      deleteObservation,
      clearMemory,
      pushNotice,
      offlineReplyFor,
      queueCapture,
      queuedCaptures: captureQueue.waiting,
      queuedCaptureList: captureQueue.queued,
      failedCaptures: captureQueue.failed,
      replayCaptures: captureQueue.replay,
      discardQueuedCapture: captureQueue.discard,
      stageView,
      openStageView,
      closeStageView,
      dockStageToRight,
      promoteDetailToStage,
      fetchOutcomeEvidence,
      activePanel,
      openPanel,
      closePanel,
      peek,
      setPeek,
      ask,
      pushToast,
      dismissToast,
      connectors,
      connectorsError,
      connectorsLoading,
      capabilities,
      deviceStatus,
      hostPolicyReason,
      presets,
      presetError,
      presetsLoading,
      refreshConnectors,
      refreshPresets,
      refreshCapabilities,
      addConnector,
      deleteConnector,
      connectorSuggestions,
      dismissConnectorSuggestion,
      customizeOpen,
      customizeTarget,
      openCustomize,
      closeCustomize,
      marketplace,
      marketplaceError,
      marketplaceLoading,
      searchMarketplace,
      featured,
      featuredError,
      refreshFeatured,
      installFromMarketplace,
      connectorSuggestion,
      theses,
      saveThesis,
      deleteThesis,
      signals,
      unreadSignalCount,
      signalsError,
      refreshSignals,
      markSignalAsRead,
      dismissSignal,
      focusSignalSubject,
      focusSubject,
      openRecord,
      clearFocus,
      focusedSubject,
      focusedSubjectLabel,
      revealFocusedSubject,
      focusedJobId,
      segments,
      strategy,
      segmentsError,
      refreshSegments,
      focusedEvidenceId,
      focusEvidence,
      navigateTo,
      detail: regions.detail,
      openDetail,
      closeDetail: regions.closeDetail,
      drawerOpen: regions.drawerOpen,
      toggleDrawer: regions.toggleDrawer,
      collapsed: regions.collapsed,
      focusedObservationId,
      focusObservation,
      searchOpen,
      openSearch,
      closeSearch,
    }),
    [
      settings,
      boardStoredLocally,
      saveSettings,
      displayName,
      setDisplayName,
      userProfile,
      updateUserProfile,
      settingsSectionRequest,
      openSettingsSection,
      brief,
      saveBrief,
      briefSavedCount,
      recordBriefSaved,
      setupOpen,
      openSetup,
      closeSetup,
      pendingStarterReferenceId,
      clearPendingStarterReference,
      llmHealth,
      probeRetry,
      models,
      modelsLoading,
      modelsMessage,
      refreshModels,
      mcpReachable,
      sidecarReachable,
      bootError,
      migrationError,
      recheckBoot,
      retryLegacyMigration,
      dismissedSidecarNotice,
      storageFull,
      exportWorkspace,
      dismissSidecarNotice,
      recheckConnections,
      checkConnections,
      surveyConnections,
      messages,
      threadRestoring,
      restoreFailed,
      sidecarAuthRefused,
      retrySidecarAuth,
      streaming,
      activeTurnId,
      thinkingPhase,
      toolActivity,
      sendMessage,
      regenerateFrom,
      editFrom,
      dismissFailedTurn,
      resumeTurn,
      switchBranch,
      respondToApproval,
      scorePlans,
      resolveScorePlan,
      stopStreaming,
      turnQueue,
      clearChat,
      startNewThread,
      conversationId,
      conversations,
      refreshConversations,
      openConversation,
      deleteConversation,
      renameConversation,
      memory,
      memoryLoading,
      refreshMemory,
      addObservation,
      updateObservation,
      deleteObservation,
      clearMemory,
      pushNotice,
      offlineReplyFor,
      queueCapture,
      captureQueue,
      stageView,
      openStageView,
      closeStageView,
      dockStageToRight,
      promoteDetailToStage,
      addStep,
      addOutcome,
      promoteEvidence,
      createJob,
      updateJob,
      deleteJob,
      updateStep,
      deleteStep,
      updateOutcome,
      scoreOutcome,
      importInterview,
      deleteOutcome,
      deleteEvidence,
      fetchOutcomeEvidence,
      activePanel,
      openPanel,
      closePanel,
      peek,
      setPeek,
      ask,
      pushToast,
      dismissToast,
      connectors,
      connectorsError,
      connectorsLoading,
      capabilities,
      deviceStatus,
      hostPolicyReason,
      presets,
      presetError,
      presetsLoading,
      refreshConnectors,
      refreshPresets,
      refreshCapabilities,
      addConnector,
      deleteConnector,
      connectorSuggestions,
      dismissConnectorSuggestion,
      customizeOpen,
      customizeTarget,
      openCustomize,
      closeCustomize,
      marketplace,
      marketplaceError,
      marketplaceLoading,
      searchMarketplace,
      featured,
      featuredError,
      refreshFeatured,
      installFromMarketplace,
      connectorSuggestion,
      theses,
      saveThesis,
      deleteThesis,
      signals,
      unreadSignalCount,
      signalsError,
      refreshSignals,
      markSignalAsRead,
      dismissSignal,
      focusSignalSubject,
      focusSubject,
      clearFocus,
      openRecord,
      focusedSubject,
      focusedSubjectLabel,
      revealFocusedSubject,
      focusedJobId,
      segments,
      strategy,
      segmentsError,
      refreshSegments,
      focusedEvidenceId,
      focusEvidence,
      navigateTo,
      regions.detail,
      openDetail,
      regions.closeDetail,
      regions.drawerOpen,
      regions.toggleDrawer,
      regions.collapsed,
      focusedObservationId,
      focusObservation,
      searchOpen,
      openSearch,
      closeSearch,
    ],
  );

  return (
    <CanvasProvider state={canvasStateValue} actions={canvasActionsValue}>
      <StudioContext.Provider value={value}>{children}</StudioContext.Provider>
    </CanvasProvider>
  );
}

export function StudioProvider({ children }: { children: ReactNode }) {
  return (
    <SettingsProvider>
      <NoticesProvider>
        <StudioProviderInner>{children}</StudioProviderInner>
      </NoticesProvider>
    </SettingsProvider>
  );
}

/**
 * The composite view every existing caller uses. It merges the canvas's own
 * context back into the rest, so this issue changes no component: the canvas
 * fields are read from `CanvasContext` rather than carried in the composite
 * `useMemo`, which is what keeps a refresh from rebuilding that object (#505).
 */
export function useStudio(): StudioContextValue {
  const context = useContext(StudioContext);
  const canvas = useContext(CanvasStateContext);
  const canvasActions = useContext(CanvasActionsContext);
  if (!context || !canvas || !canvasActions) {
    throw new Error("useStudio must be used within a StudioProvider");
  }
  return useMemo(
    () => ({ ...context, ...canvas, ...canvasActions }),
    [context, canvas, canvasActions],
  );
}
