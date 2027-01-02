import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// The browser BFF is the first-run answer path, and it lives in IndexedDB.
import "fake-indexeddb/auto";

import { CONVERSATION_KEY, SESSION_KEY, SESSION_SCHEMA_VERSION } from "../lib/session";
import { queuedUserMessage } from "../assistant/queue";
import { currentDataPort, recordWriteDestination, setDataPort } from "../api/dataPort";
import { capabilityRegistry, type Capability } from "../bff/capabilities/registry";
import { getStudioBff, resetStudioBffForTests } from "../bff/index";
import {
  CountedStudio,
  expectRenderBudget,
  getCounts,
  resetCounts,
  streamOfDeltas,
  typeIntoComposer,
} from "../test/renderCounts";
import type { StudioContextValue } from "./StudioContext";
import { SETTINGS_KEY } from "./settings/SettingsContext";
import { StudioProvider, turnsToMessages, useStudio, writeReceipt } from "./StudioContext";
import type { MarketplaceListing } from "../types";
import { isSimulatedCanvas, LOCAL_BOARD_NOTE } from "../lib/canvasProvenance";
import { resetAnnouncer } from "../lib/announce";
import { useToasts } from "./notices/NoticesContext";
import { PROBE_BASE_MS, PROBE_JITTER, PROBE_SETTINGS_DEBOUNCE_MS } from "./scheduleProbe";

const CONVERSATION = {
  id: "c-1",
  title: "I own activation.",
  created_at: "2026-10-22T10:00:00+00:00",
  updated_at: "2026-10-22T10:00:00+00:00",
};

const OBSERVATION = {
  id: "o-1",
  kind: "career",
  text: "Accountable for activation.",
  data: {},
  status: "confirmed",
  confidence: 0.9,
  source_turn: 1,
  created_at: "2026-10-22T10:00:00+00:00",
  updated_at: "2026-10-22T10:00:00+00:00",
};

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}


/**
 * A reply of `count` deltas whose terminal frame carries no content, so what is
 * rendered is exactly what the deltas accumulated. A delta the frame batching
 * dropped would show up here as a short string.
 */
function streamOfProse(count: number): string {
  const deltas = Array.from(
    { length: count },
    (_unused, index) => `event: delta\ndata: {"text":"w${index} "}\n\n`,
  ).join("");
  return deltas + "event: message\ndata: {}\n\n";
}

function sse(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

/** The same bytes, released one event per macrotask: what a network delivers. */
function chunkedSse(body: string): Response {
  const encoder = new TextEncoder();
  const blocks = body.split("\n\n").filter((block) => block.trim().length > 0);
  let index = 0;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const push = () => {
        if (index >= blocks.length) {
          controller.close();
          return;
        }
        controller.enqueue(encoder.encode(`${blocks[index]}\n\n`));
        index += 1;
        setTimeout(push, 0);
      };
      setTimeout(push, 0);
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function droppingSse(body: string): Response {
  const encoder = new TextEncoder();
  let sent = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!sent) {
        sent = true;
        controller.enqueue(encoder.encode(body));
      } else {
        controller.error(new TypeError("socket dropped"));
      }
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

let chatBody: Record<string, unknown> | null = null;
let chatAttempts = 0;

const DEFAULT_CHAT_STREAM =
  'event: conversation\ndata: {"id":"c-2","title":"hello"}\n\n' +
  'event: memory\ndata: {"observation":{"id":"o-2","kind":"preference","text":"Prefers short updates.","data":{},"status":"suggested","confidence":0.7,"source_turn":null,"created_at":"2026-10-22T10:01:00+00:00","updated_at":"2026-10-22T10:01:00+00:00"}}\n\n' +
  'event: delta\ndata: {"text":"Hi"}\n\n' +
  'event: message\ndata: {"content":"Hi"}\n\n';

let chatStream: string | null = null;
/** Deliver the stream one event per macrotask, as a real network does. */
let chatChunked = false;
let canvasFails = false;
/** Extra records the canvas route serves; empty keeps every other test as-is. */
let canvasRecords: Record<string, unknown> = {};
let bootCorrupt = false;
let chatAborts = false;
let chatFailure: Error | null = null;
let chatHangs = false;
let releaseChat: (() => void) | null = null;
let connectorFetches = 0;
let llmHealthFetches = 0;
let llmUnhealthy = false;
let llmTransportFails = false;
let signalFetches = 0;
let configHangs = false;
let configAborts = 0;
let configUnauthorized = false;
/** A write-only-store write the sidecar refuses, as an unreachable or unwritable
 *  sidecar would. The migration must keep the browser copy when this is set. */
let modelKeySaveFails = false;
let catalogFetches = 0;
let featuredFetches = 0;
let featuredListings: MarketplaceListing[] = [];
let capabilityProbes = 0;
let advertisedCapabilities: { id: string; available: boolean }[] = [];
let approvalCalls: Record<string, unknown>[] = [];
let scorePlanCalls: { url: string; body: Record<string, unknown> }[] = [];
let cancelCalls: string[] = [];
/** Manual rejoin (#424): the GETs a Resume makes and the id each carried. */
let resumeRequests: { url: string; lastEventId: string | null }[] = [];
let resumedStream: string | null = null;
let chatDrops = false;
let resumeFailuresRemaining = 0;
let gateResumes = false;
let gatedResumes: GatedTurn[] = [];
let scoreCalls: unknown[] = [];
let headPatches: Record<string, unknown>[] = [];
/** When true, a memory write never reaches the sidecar and falls to the BFF. */
let memoryWriteFails = false;
let renamePatches: Record<string, unknown>[] = [];
/** When true, the conversation PATCH route answers 503 so a rename fails. */
let renameFails = false;
let conversationCreates = 0;
/** When true, a conversation DELETE stays in flight until the test releases it. */
let conversationDeleteHangs = false;
let releaseConversationDelete: (() => void) | null = null;
let activeConversationPreference: string | null = null;
let latestConversationFetches = 0;
/** Verdicts the feedback route answers with; empty keeps other tests unrated. */
let replyFeedback: Record<string, unknown>[] = [];
/** When true, the canvas/evidence write routes answer 503 with no structured error. */
let writeFails = false;

// The follow-up queue (#410) needs a turn that stays in flight so later sends
// actually line up behind it: /api/chat then returns a stream the test closes
// (respond) or breaks (abort — the same way aborting the fetch signal would).
type GatedTurn = {
  body: Record<string, unknown>;
  aborted: boolean;
  respond: (events: string) => void;
  /** Release part of the stream without closing it: a reply mid-flight. */
  emit: (events: string) => void;
  abort: () => void;
};
let gateChats = false;
let gatedTurns: GatedTurn[] = [];

function gatedResponseFor(
  bucket: GatedTurn[],
  body: Record<string, unknown>,
  signal?: AbortSignal | null,
): Response {
  const encoder = new TextEncoder();
  let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
  const turn: GatedTurn = {
    body,
    aborted: false,
    respond: (events) => {
      streamController?.enqueue(encoder.encode(events));
      streamController?.close();
    },
    emit: (events) => {
      streamController?.enqueue(encoder.encode(events));
    },
    abort: () => {
      turn.aborted = true;
      const error = new Error("The user aborted a request.");
      error.name = "AbortError";
      streamController?.error(error);
    },
  };
  signal?.addEventListener("abort", turn.abort, { once: true });
  bucket.push(turn);
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
      },
    }),
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );
}

/**
 * The canvas and evidence write routes. A read is a GET; a write is anything
 * else against one of these paths.
 */
function isCanvasWrite(url: string, method: string | undefined): boolean {
  if (method === undefined || method === "GET") {
    return false;
  }
  return (
    url === "/api/jobs" ||
    url.startsWith("/api/jobs/") ||
    url === "/api/steps" ||
    url.startsWith("/api/steps/") ||
    url === "/api/outcomes" ||
    url.startsWith("/api/outcomes/") ||
    url.startsWith("/api/evidence")
  );
}

function route(
  input: RequestInfo | URL,
  init?: RequestInit,
  configFails = false,
): Response | Promise<Response> {
  const url = String(input);
  if (url === "/api/chat") {
    chatBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    chatAttempts += 1;
    if (chatAborts) {
      const error = new Error("The user aborted a request.");
      error.name = "AbortError";
      throw error;
    }
    if (chatFailure) {
      throw chatFailure;
    }
    if (chatHangs) {
      // A reply still in the air. A browser's fetch rejects on abort, so the
      // studio's own cancel path can be exercised against this stub.
      const signal = init?.signal;
      return new Promise<Response>((resolve, reject) => {
        releaseChat = () => resolve(sse(chatStream ?? DEFAULT_CHAT_STREAM));
        signal?.addEventListener("abort", () => {
          const error = new Error("The user aborted a request.");
          error.name = "AbortError";
          reject(error);
        });
      });
    }
    if (gateChats) {
      return gatedResponseFor(gatedTurns, chatBody as Record<string, unknown>, init?.signal);
    }
    if (chatDrops) {
      return droppingSse(chatStream ?? DEFAULT_CHAT_STREAM);
    }
    if (chatChunked) {
      return chunkedSse(chatStream ?? DEFAULT_CHAT_STREAM);
    }
    return sse(chatStream ?? DEFAULT_CHAT_STREAM);
  }
  if (url === "/api/settings/model-key") {
    if (init?.method === "PUT") {
      if (modelKeySaveFails) {
        return new Response(
          JSON.stringify({
            error: {
              code: "internal",
              message: "The secret store is not writable, so the key was not saved.",
              retryable: true,
            },
          }),
          { status: 500, headers: { "Content-Type": "application/json" } },
        );
      }
      return json({ configured: true, set_at: "2026-11-21T00:00:00+00:00" });
    }
    return json({ configured: false, set_at: null });
  }
  if (url === "/api/config") {
    if (configHangs) {
      // A slow laptop, a cold sidecar: the request is in the air and nothing is
      // known yet. This is the state a first-time visitor actually sits in. A
      // caller that bounds the request hands us a signal; when it fires, the
      // request fails the way a real aborted fetch does.
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          configAborts += 1;
          const error = new Error("The operation was aborted.");
          error.name = "AbortError";
          reject(error);
        });
      });
    }
    if (bootCorrupt) {
      return new Response(
        JSON.stringify({
          error: {
            code: "store_corrupt",
            message:
              "Your database failed its integrity check: /home/me/.odi.db. " +
              "Last backup: 06:14 local (odi-20260102T061400Z.db).",
            detail: "database disk image is malformed",
            suggestion: "Restore odi-20260102T061400Z.db over odi.db, then restart.",
            retryable: false,
          },
        }),
        { status: 503, headers: { "Content-Type": "application/json" } },
      );
    }
    if (configUnauthorized) {
      return new Response(
        JSON.stringify({
          error: { code: "unauthorized", message: "Bad token.", retryable: false },
        }),
        { status: 401, headers: { "Content-Type": "application/json" } },
      );
    }
    if (configFails) {
      throw new TypeError("fetch failed");
    }
    return json({
      defaults: { base_url: "http://llm", api_key: "k", model_name: "m", mcp_url: "http://mcp" },
    });
  }
  if (url.startsWith("/api/canvas")) {
    if (canvasFails) {
      return new Response(JSON.stringify({ error: { code: "mcp_unreachable", message: "The MCP server is unreachable.", retryable: true } }), {
        status: 502,
        headers: { "Content-Type": "application/json" },
      });
    }
    return json({ jobs: [], steps: [], outcomes: [], source: "local", ...canvasRecords });
  }
  if (url.startsWith("/api/outcomes/score-batch")) {
    scoreCalls.push(JSON.parse(String(init?.body ?? "[]")));
    const [item] = JSON.parse(String(init?.body ?? "[]")) as Record<string, unknown>[];
    return json({
      ok: true,
      results: [
        {
          outcome_id: item.outcome_id,
          importance: item.importance,
          satisfaction: item.satisfaction,
          ok: true,
          outcome: { id: item.outcome_id },
        },
      ],
    });
  }
  if (writeFails && isCanvasWrite(url, init?.method)) {
    return new Response(JSON.stringify({ detail: "Sidecar unreachable" }), {
      status: 503,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (url === "/api/connectors/catalog") {
    catalogFetches += 1;
    return json([]);
  }
  if (url.startsWith("/api/marketplace/servers")) {
    return json({ listings: [], areas: {}, cached: false, types: [{ id: "mcp", label: "MCP servers", available: true }] });
  }
  if (url.startsWith("/api/marketplace/featured")) {
    featuredFetches += 1;
    return json({ listings: featuredListings, areas: {}, cached: false, types: [] });
  }
  if (url === "/api/capabilities") {
    capabilityProbes += 1;
    return json({ capabilities: advertisedCapabilities });
  }
  if (url === "/api/connectors") {
    if (init?.method === "POST") {
      return json({ ok: true, name: "gong" });
    }
    connectorFetches += 1;
    return json([]);
  }
  if (url === "/api/memory/observations") {
    if (init?.method === "POST" && memoryWriteFails) {
      // The sidecar is unreachable for this write, so it falls to the local BFF.
      throw new TypeError("fetch failed");
    }
    return json({ observations: [OBSERVATION] });
  }
  if (url === "/api/session/conversation") {
    if (init?.method === "PUT") {
      activeConversationPreference = (JSON.parse(String(init.body)) as { conversation_id: string | null }).conversation_id;
    }
    return json({ conversation_id: activeConversationPreference });
  }
  if (url === "/api/conversations/c-1/feedback") {
    return json({ feedback: replyFeedback });
  }
  if (url === "/api/conversations/latest") {
    latestConversationFetches += 1;
    return json({
      conversation: CONVERSATION,
      turns: [
        {
          id: 1,
          conversation_id: "c-1",
          role: "user",
          content: "I own activation.",
          created_at: "2026-10-22T10:00:00+00:00",
        },
        {
          id: 2,
          conversation_id: "c-1",
          role: "assistant",
          content: "Tell me more.",
          created_at: "2026-10-22T10:00:01+00:00",
        },
      ],
    });
  }
  if (url.startsWith("/api/approvals/")) {
    approvalCalls.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    return json({ ok: true, id: url.split("/").pop() });
  }
  if (url.startsWith("/api/score-plans/")) {
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    scorePlanCalls.push({ url, body });
    return json({
      plan: {
        id: url.split("/").pop(),
        conversation_id: "c-1",
        statement: "Minimize the time it takes to file a claim",
        job_id: "JOB-1",
        importance: 8.6,
        satisfaction: 4.9,
        questions: ["Who feels it?", "What workaround?", "What does it cost?"],
        status: "answers" in body ? "answered" : "skipped",
        answers: body.answers ?? [],
        skips: [],
        skip_reason: body.skip_reason ?? null,
        created_at: "2026-12-22T10:00:00+00:00",
        updated_at: "2026-12-22T10:00:00+00:00",
        expires_at: "2026-12-23T10:00:00+00:00",
      },
    });
  }
  if (init?.method === "DELETE" && url.startsWith("/api/conversations/")) {
    if (conversationDeleteHangs) {
      return new Promise<Response>((resolve) => {
        releaseConversationDelete = () => resolve(json({ ok: true }));
      });
    }
    return json({ ok: true });
  }
  if (init?.method === "PATCH" && url.startsWith("/api/conversations/")) {
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    if ("title" in body) {
      if (renameFails) {
        return new Response(JSON.stringify({ detail: "nope" }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        });
      }
      renamePatches.push({ url, ...body });
    }
    if ("head_id" in body) {
      headPatches.push(body);
    }
    return json({ conversation: CONVERSATION });
  }
  if (url.startsWith("/api/conversations/") && url.endsWith("/tree")) {
    if (url !== "/api/conversations/c-1/tree") {
      return new Response(JSON.stringify({ detail: "Conversation not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }
    return json({
      conversation: CONVERSATION,
      messages: [
        {
          id: "t-1",
          parent_id: null,
          role: "user",
          content: "I own activation.",
          created_at: "2026-10-22T10:00:00+00:00",
        },
        {
          id: "t-2",
          parent_id: "t-1",
          role: "assistant",
          content: "Tell me more.",
          created_at: "2026-10-22T10:00:01+00:00",
        },
      ],
      head_id: "t-2",
    });
  }
  if (url === "/api/conversations") {
    if (init?.method === "POST") {
      conversationCreates += 1;
      return json({
        conversation: {
          id: "c-new",
          title: "",
          created_at: "2026-10-22T10:00:00+00:00",
          updated_at: "2026-10-22T10:00:00+00:00",
        },
      });
    }
    return json({
      conversations: [
        {
          id: "c-1",
          title: "I own activation.",
          created_at: "2026-10-22T10:00:00+00:00",
          updated_at: "2026-10-22T10:00:00+00:00",
          head_id: "t-2",
          turn_count: 2,
        },
        {
          id: "c-old",
          title: "Price the churn spike",
          created_at: "2026-10-20T10:00:00+00:00",
          updated_at: "2026-10-20T10:00:00+00:00",
          head_id: null,
          turn_count: 1,
        },
      ],
    });
  }
  if (url === "/api/health/mcp") {
    return json({ reachable: true });
  }
  if (url === "/api/health/llm") {
    llmHealthFetches += 1;
    // A dead proxy: the request never reaches a model, so nothing answers. The
    // 502 with a non-sidecar body is what the studio reads as a transport failure.
    if (llmTransportFails) {
      return new Response(JSON.stringify({ detail: "bad gateway" }), {
        status: 502,
        headers: { "Content-Type": "application/json" },
      });
    }
    return json(
      llmUnhealthy
        ? { healthy: false, message: "connection refused" }
        : { healthy: true, message: "ok" },
    );
  }
  if (url.startsWith("/api/signals/unread-count")) {
    return json({ count: 0 });
  }
  if (url.startsWith("/api/signals")) {
    signalFetches += 1;
    return json([]);
  }
  if (url === "/api/models/catalog" || url === "/api/models/preferences") {
    return json({
      selection: "auto",
      priority_order: ["local"],
      active: {
        mode: "auto",
        tier: "local",
        provider_id: "local",
        provider_label: "Local",
        model: "local-tools-model",
        base_url: "http://localhost:8001/v1",
        is_local: true,
        reason: "Local model.",
        priority_order: ["local"],
        candidates_considered: ["local"],
      },
      providers: [
        {
          id: "local",
          label: "Local",
          configured: true,
          set_at: null,
          is_local: true,
          is_custom: false,
          base_url: "http://localhost:8001/v1",
          models: [
            {
              id: "local-tools-model",
              full_id: "local:local-tools-model",
              name: "Local model",
              description: "Local",
              is_default: true,
            },
          ],
        },
      ],
    });
  }
  if (url.startsWith("/api/chat/streams/") && url.endsWith("/cancel")) {
    cancelCalls.push(url);
    return json({ ok: true, assistant_id: "x", cancelled: true });
  }
  if (url.startsWith("/api/chat/streams/")) {
    resumeRequests.push({
      url,
      lastEventId: new Headers(init?.headers).get("Last-Event-ID"),
    });
    if (resumeFailuresRemaining > 0) {
      resumeFailuresRemaining -= 1;
      throw new TypeError("sidecar down");
    }
    if (gateResumes) {
      return gatedResponseFor(gatedResumes, { url }, init?.signal);
    }
    return sse(resumedStream ?? DEFAULT_CHAT_STREAM);
  }
  return json({});
}

afterEach(() => {
  activeConversationPreference = null;
  latestConversationFetches = 0;
  window.history.replaceState({}, "", "/");
});

describe("StudioContext memory and resume", () => {
  beforeEach(() => {
    localStorage.clear();
    featuredListings = [];
    chatBody = null;
    chatStream = null;
    chatFailure = null;
    chatAttempts = 0;
    chatAborts = false;
    canvasFails = false;
    bootCorrupt = false;
    connectorFetches = 0;
    llmTransportFails = false;
    llmHealthFetches = 0;
    approvalCalls = [];
    cancelCalls = [];
    headPatches = [];
    activeConversationPreference = null;
    latestConversationFetches = 0;
    replyFeedback = [];
    memoryWriteFails = false;
    renamePatches = [];
    renameFails = false;
    advertisedCapabilities = [];
    resumeRequests = [];
    resumedStream = null;
    chatDrops = false;
    resumeFailuresRemaining = 0;
    gateResumes = false;
    gatedResumes = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => route(input, init)));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("restores the focused subject from the previous session", () => {
    localStorage.setItem(
      SESSION_KEY,
      JSON.stringify({
        schema_version: SESSION_SCHEMA_VERSION,
        job_id: null,
        step_id: null,
        outcome_id: "O-9",
      }),
    );

    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );

    expect(result.current.focusedSubject).toEqual({ kind: "outcome", id: "O-9" });
  });

  it("opens the subject a shared address names, not only its lens", () => {
    localStorage.setItem(
      SESSION_KEY,
      JSON.stringify({
        schema_version: SESSION_SCHEMA_VERSION,
        job_id: null,
        step_id: null,
        outcome_id: "O-9",
      }),
    );
    window.history.replaceState({}, "", "/t/c-1/landscape/outcome/O-12");

    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );

    // The address wins over the stored session: the link names O-12.
    expect(result.current.focusedSubject).toEqual({ kind: "outcome", id: "O-12" });
    expect(JSON.parse(localStorage.getItem(SESSION_KEY) ?? "{}")).toMatchObject({
      outcome_id: "O-12",
    });
  });

  it("restores an evidence subject on back/forward", () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );

    act(() => {
      window.history.replaceState({}, "", "/t/c-1/evidence/evidence/ev-7");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });

    expect(result.current.focusedSubject).toEqual({ kind: "evidence", id: "ev-7" });
    expect(result.current.focusedEvidenceId).toBe("ev-7");
  });

  it("clears the remembered conversation when the session is cleared", async () => {
    const { result } = renderHook(() => useStudio(), { wrapper: StudioProvider });
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    act(() => result.current.clearFocus());

    await waitFor(() => expect(activeConversationPreference).toBeNull());
    expect(localStorage.getItem(CONVERSATION_KEY)).toBeNull();
  });

  it("remembers the subject the user navigates to", () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );

    act(() => {
      result.current.focusSubject("job", "JOB-7");
    });

    expect(result.current.focusedSubject).toEqual({ kind: "job", id: "JOB-7" });
    expect(JSON.parse(localStorage.getItem(SESSION_KEY) ?? "{}")).toEqual({
      schema_version: SESSION_SCHEMA_VERSION,
      job_id: "JOB-7",
      step_id: null,
      outcome_id: null,
    });
  });

  it("starts clean when the stored session is unreadable", () => {
    localStorage.setItem(SESSION_KEY, "broken");

    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );

    expect(result.current.focusedSubject).toBeNull();
  });

  it("sends the visible conversation path as model context", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.messages).toHaveLength(2));

    await act(async () => {
      await result.current.sendMessage("What should I do next?");
    });

    expect(chatBody?.messages).toEqual([
      { id: "t-1", parent_id: null, role: "user", content: "I own activation." },
      { id: "t-2", parent_id: "t-1", role: "assistant", content: "Tell me more." },
      expect.objectContaining({ role: "user", content: "What should I do next?", parent_id: "t-2" }),
    ]);
  });

  it("forwards settings.model_selection into POST /api/chat requests", async () => {
    const { result } = renderHook(() => useStudio(), { wrapper: StudioProvider });
    await waitFor(() => expect(result.current.settings.model_selection).toBe("auto"));

    act(() => {
      result.current.saveSettings({
        ...result.current.settings,
        model_selection: "anthropic:claude-sonnet-4-5",
      });
    });

    await act(async () => {
      await result.current.sendMessage("What should we build next?");
    });

    expect(chatBody?.model_selection).toBe("anthropic:claude-sonnet-4-5");
  });

  it("keeps a dropped answer and rejoins it from the last event (#424)", async () => {
    advertisedCapabilities = [{ id: "chat-resume", available: true }];
    chatDrops = true;
    resumeFailuresRemaining = 3;
    chatStream =
      "retry: 1\n" +
      Array.from(
        { length: 5 },
        (_unused, index) => `id: a1:${index + 1}\nevent: delta\ndata: {"text":"w${index} "}\n\n`,
      ).join("");
    resumedStream =
      'id: a1:5\nevent: delta\ndata: {"text":"w4 "}\n\n' +
      'id: a1:6\nevent: delta\ndata: {"text":"!"}\n\n' +
      'id: a1:7\nevent: message\ndata: {"content":"w0 w1 w2 w3 w4 !"}\n\n';
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.messages).toHaveLength(2));

    await act(async () => {
      await result.current.sendMessage("hello");
    });
    await waitFor(() => expect(result.current.messages.at(-1)?.error).toBeDefined());
    await waitFor(() =>
      expect(
        result.current.capabilities.some((c) => c.id === "chat-resume" && c.status === "available"),
      ).toBe(true),
    );

    const partial = result.current.messages.at(-1)!;
    expect(partial.role).toBe("assistant");
    expect(partial.content).toBe("w0 w1 w2 w3 w4 ");
    expect(partial.resumeFrom).toBe("a1:5");

    const priorManualResumes = resumeRequests.length;
    await act(async () => {
      await result.current.resumeTurn(partial.id);
    });

    const resumed = result.current.messages.at(-1)!;
    // The same reply continues: no second assistant row, no duplicated text.
    expect(resumed.id).toBe(partial.id);
    expect(resumed.content).toBe("w0 w1 w2 w3 w4 !");
    expect(resumed.error).toBeUndefined();
    expect(resumed.resumeFrom).toBeUndefined();
    // A rejoin is a GET, never a second POST: one question, one answer.
    expect(chatAttempts).toBe(1);
    expect(resumeRequests).toHaveLength(priorManualResumes + 1);
    expect(resumeRequests.at(-1)?.url).toContain(`/api/chat/streams/${partial.id}`);
    expect(resumeRequests.at(-1)?.lastEventId).toBe("a1:5");
  });

  it("keeps Retry rather than Resume when the server ends the turn with a terminal error frame (#424)", async () => {
    chatStream =
      'retry: 1\nid: a1:1\nevent: delta\ndata: {"text":"Half "}\n\n' +
      'id: a1:2\nevent: error\ndata: {"error":{"code":"llm_unreachable","message":"The model stopped responding.","retryable":true}}\n\n';
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.messages).toHaveLength(2));

    await act(async () => {
      await result.current.sendMessage("hello");
    });
    await waitFor(() => expect(result.current.messages.at(-1)?.error).toBeDefined());

    const failed = result.current.messages.at(-1)!;
    expect(failed.error?.retryable).toBe(true);
    expect(failed.resumeFrom).toBeUndefined();
  });

  it("marks the turn queue busy during resumeTurn so a follow-up waits (#424)", async () => {
    advertisedCapabilities = [{ id: "chat-resume", available: true }];
    chatDrops = true;
    resumeFailuresRemaining = 3;
    chatStream = 'retry: 1\nid: a1:1\nevent: delta\ndata: {"text":"Half "}\n\n';

    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.messages).toHaveLength(2));

    await act(async () => {
      await result.current.sendMessage("first");
    });
    await waitFor(() => expect(result.current.messages.at(-1)?.resumeFrom).toBe("a1:1"));
    const partial = result.current.messages.at(-1)!;

    gateResumes = true;
    gateChats = true;
    gatedTurns = [];
    let resumePromise!: Promise<void>;
    await act(async () => {
      resumePromise = result.current.resumeTurn(partial.id);
    });
    await waitFor(() => expect(gatedResumes).toHaveLength(1));
    expect(result.current.activeTurnId).toBe(partial.id);

    await act(async () => {
      await result.current.sendMessage("follow-up");
    });
    // The follow-up is queued behind the resumed GET, not dispatched concurrently.
    expect(chatAttempts).toBe(1);
    expect(gatedTurns).toHaveLength(0);

    await act(async () => {
      gatedResumes[0].respond(
        'id: a1:2\nevent: delta\ndata: {"text":"done"}\n\nid: a1:3\nevent: message\ndata: {"content":"Half done"}\n\n',
      );
      await resumePromise;
    });

    await waitFor(() => expect(chatAttempts).toBe(2));
    expect(gatedTurns).toHaveLength(1);
    await act(async () => {
      gatedTurns[0].respond(
        'event: delta\ndata: {"text":"Next"}\n\nevent: message\ndata: {"content":"Next"}\n\n',
      );
    });
    await waitFor(() => expect(result.current.streaming).toBe(false));
    expect(result.current.activeTurnId).toBeNull();
    gateChats = false;
  });

  it("regenerates an answer from its existing user turn without duplicating it", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.messages).toHaveLength(2));

    await act(async () => {
      await result.current.regenerateFrom("t-1");
    });

    expect(chatBody?.messages).toEqual([
      { id: "t-1", parent_id: null, role: "user", content: "I own activation." },
    ]);
    expect(result.current.messages.map((message) => message.content)).toEqual([
      "I own activation.",
      "Hi",
    ]);
    expect(result.current.messages.filter((message) => message.role === "user")).toHaveLength(1);
    expect(result.current.messages.at(-1)).toMatchObject({ role: "assistant", parentId: "t-1" });
  });

  it("edits a user turn by replacing it at its original parent", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.messages).toHaveLength(2));

    await act(async () => {
      await result.current.editFrom("t-1", "I own onboarding.");
    });

    expect(chatBody?.messages).toEqual([
      expect.objectContaining({ role: "user", content: "I own onboarding.", parent_id: null }),
    ]);
    expect(result.current.messages.map((message) => message.content)).toEqual([
      "I own onboarding.",
      "Hi",
    ]);
    expect(result.current.messages[0].parentId).toBeNull();
  });

  it("serializes attachments with the sidecar's snake-case fields", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    await act(async () => {
      await result.current.sendMessage("Read this", [
        {
          id: "file-1",
          name: "notes.md",
          contentType: "text/markdown",
          size: 12,
          text: "Useful context",
          dataUrl: "data:image/png;base64,AAAA",
        },
      ]);
    });

    expect(chatBody?.attachments).toEqual([
      {
        name: "notes.md",
        content_type: "text/markdown",
        size: 12,
        text: "Useful context",
        data_url: "data:image/png;base64,AAAA",
      },
    ]);
  });

  it("resumes the latest conversation and loads what it learned", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );

    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));
    expect(result.current.messages.map((message) => message.content)).toEqual([
      "I own activation.",
      "Tell me more.",
    ]);
    expect(result.current.memory.map((item) => item.text)).toEqual([
      "Accountable for activation.",
    ]);
  });

  it("restores the stored thread without asking for the latest one", async () => {
    localStorage.setItem(CONVERSATION_KEY, "c-1");
    const { result } = renderHook(() => useStudio(), { wrapper: StudioProvider });

    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));
    expect(result.current.messages.map((message) => message.content)).toEqual([
      "I own activation.",
      "Tell me more.",
    ]);
    expect(latestConversationFetches).toBe(0);
  });

  it("restores a stored verdict when reopening the saved thread at boot", async () => {
    localStorage.setItem(CONVERSATION_KEY, "c-1");
    replyFeedback = [
      {
        id: "f-1",
        conversation_id: "c-1",
        message_id: "t-2",
        type: "positive",
        comment: null,
        created_at: "2026-10-22T10:00:02+00:00",
      },
    ];
    const { result } = renderHook(() => useStudio(), { wrapper: StudioProvider });

    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));
    await waitFor(() =>
      expect(result.current.messages.find((message) => message.id === "t-2")?.rating).toBe(
        "positive",
      ),
    );
    expect(latestConversationFetches).toBe(0);
  });

  it("uses the sidecar preference when browser storage is empty", async () => {
    activeConversationPreference = "c-1";
    const { result } = renderHook(() => useStudio(), { wrapper: StudioProvider });

    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));
    expect(latestConversationFetches).toBe(0);
  });

  it("silently falls back when the stored conversation was deleted", async () => {
    localStorage.setItem(CONVERSATION_KEY, "c-deleted");
    const { result } = renderHook(() => useStudio(), { wrapper: StudioProvider });

    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));
    expect(latestConversationFetches).toBe(1);
    await waitFor(() => expect(localStorage.getItem(CONVERSATION_KEY)).toBe("c-1"));
    expect(result.current.messages.some((message) => message.role === "notice")).toBe(false);
  });

  it("persists the conversation that answered the user's message", async () => {
    const { result } = renderHook(() => useStudio(), { wrapper: StudioProvider });
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    await act(async () => {
      await result.current.sendMessage("hello");
    });

    await waitFor(() => expect(localStorage.getItem(CONVERSATION_KEY)).toBe("c-2"));
    await waitFor(() => expect(activeConversationPreference).toBe("c-2"));
  });

  it("loads the history list on boot, newest first", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );

    await waitFor(() => expect(result.current.conversations).toHaveLength(2));
    expect(result.current.conversations.map((conversation) => conversation.id)).toEqual([
      "c-1",
      "c-old",
    ]);
    expect(result.current.conversations[0].title).toBe("I own activation.");
  });

  it("opens a past conversation by loading its turns", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    await act(async () => {
      await result.current.openConversation("c-1");
    });

    expect(result.current.conversationId).toBe("c-1");
    expect(result.current.messages.map((message) => message.content)).toEqual([
      "I own activation.",
      "Tell me more.",
    ]);
    expect(window.location.pathname).toBe("/t/c-1");
  });

  it("toasts after creating a job and recording an outcome", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    await act(async () => {
      await result.current.createJob({ name: "New job" });
    });
    expect(result.current.toasts.map((toast) => toast.message)).toContain("Job created: New job");

    await act(async () => {
      await result.current.addOutcome({
        job_id: "JOB-1",
        statement: "Minimize the time it takes to ship",
        importance: 8,
        satisfaction: 3,
      });
    });
    expect(result.current.toasts.map((toast) => toast.message)).toContain(
      "Outcome captured successfully!",
    );
  });

  it("confirms a connector was added", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    await act(async () => {
      await result.current.addConnector({
        name: "gong",
        url: "http://localhost:9000/mcp",
      });
    });

    expect(result.current.toasts).toContainEqual(
      expect.objectContaining({ kind: "success", message: "Added connector gong" }),
    );
  });

  it("persists a saved opportunity thesis", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    act(() => {
      result.current.saveThesis({
        outcome_id: "O-1",
        job_id: "JOB-1",
        statement: "Minimize the time to ship when the build is green.",
        importance: 9,
        satisfaction: 3,
        opportunity_score: 15,
        rationale: "Shipping fast is the bet.",
      });
    });

    expect(result.current.theses).toHaveLength(1);
    const stored = JSON.parse(localStorage.getItem("studio.theses") ?? "[]");
    expect(stored[0]).toMatchObject({
      outcome_id: "O-1",
      rationale: "Shipping fast is the bet.",
    });
  });

  it("sends the conversation id and applies memory events", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    await act(async () => {
      await result.current.sendMessage("hello");
    });

    expect(chatBody?.conversation_id).toBe("c-1");
    expect(result.current.conversationId).toBe("c-2");
    expect(result.current.memory.map((item) => item.text)).toContain("Prefers short updates.");
    expect(result.current.messages.at(-1)?.content).toBe("Hi");
  });

  it("clears the thread and starts a fresh conversation", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    act(() => result.current.clearChat());

    expect(result.current.messages).toEqual([]);
    await waitFor(() => expect(result.current.conversationId).toBe("c-new"));
  });
});

describe("StudioContext connector suggestions", () => {
  const EXA_LISTING: MarketplaceListing = {
    id: "exa",
    name: "exa",
    title: "Exa",
    summary: "Semantic web search for competitor launches and market gaps.",
    version: "1.0.0",
    url: "https://mcp.exa.ai/mcp",
    source: "preset",
    area: "market-intelligence",
    repository: null,
    docs: null,
    env_vars: ["EXA_API_KEY"],
    missing_env_vars: [],
    headers: {},
    auth: "none",
    installable: true,
    verified: true,
    pull_count: 0,
    is_recommended: true,
    unavailable_reason: null,
    connector_name: "exa",
  };

  beforeEach(() => {
    localStorage.clear();
    featuredListings = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => route(input, init)),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows no connector nudge on a thin studio that has featured listings", async () => {
    featuredListings = [EXA_LISTING];
    const { result } = renderHook(() => useStudio(), { wrapper: StudioProvider });
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));
    await act(async () => {
      await result.current.refreshFeatured();
    });
    expect(result.current.featured).toHaveLength(1);

    // The empty-state Editor's pick branch is removed: a thin studio stays clear.
    expect(result.current.connectorSuggestion).toBeNull();
  });

  it("persists a dismissed agent suggestion and stays dismissed across provider recreation", async () => {
    featuredListings = [EXA_LISTING];
    chatStream = 'event: connector\ndata: {"preset":"exa"}\n\n';
    const { result } = renderHook(() => useStudio(), { wrapper: StudioProvider });
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    await act(async () => {
      await result.current.sendMessage("add exa");
    });
    await waitFor(() =>
      expect(result.current.connectorSuggestion).toMatchObject({ id: "exa", reason: "agent" }),
    );

    act(() => {
      result.current.dismissConnectorSuggestion("exa");
    });
    expect(localStorage.getItem("studio.connectorSuggestionsDismissed")).toBe('["exa"]');
    expect(result.current.connectorSuggestion).toBeNull();

    // A fresh provider re-reads the dismissal from localStorage.
    const { result: next } = renderHook(() => useStudio(), { wrapper: StudioProvider });
    await waitFor(() => expect(next.current.conversationId).toBe("c-1"));

    await act(async () => {
      await next.current.sendMessage("add exa");
    });
    // The agent re-suggests exa, but it stays dismissed.
    expect(next.current.connectorSuggestion).toBeNull();
    expect(localStorage.getItem("studio.connectorSuggestionsDismissed")).toBe('["exa"]');
  });

  it("re-arms suggestions when Customize is opened", async () => {
    featuredListings = [EXA_LISTING];
    chatStream = 'event: connector\ndata: {"preset":"exa"}\n\n';
    const { result } = renderHook(() => useStudio(), { wrapper: StudioProvider });
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    await act(async () => {
      await result.current.sendMessage("add exa");
    });
    await waitFor(() =>
      expect(result.current.connectorSuggestion).toMatchObject({ id: "exa", reason: "agent" }),
    );

    act(() => {
      result.current.dismissConnectorSuggestion("exa");
    });
    expect(localStorage.getItem("studio.connectorSuggestionsDismissed")).toBe('["exa"]');

    act(() => {
      result.current.openCustomize();
    });
    expect(localStorage.getItem("studio.connectorSuggestionsDismissed")).toBeNull();

    // Closing Customize re-arms the suggestion: the agent's pick shows again.
    act(() => {
      result.current.closeCustomize();
    });
    await act(async () => {
      await result.current.sendMessage("add exa");
    });
    await waitFor(() =>
      expect(result.current.connectorSuggestion).toMatchObject({ id: "exa", reason: "agent" }),
    );
  });

  it("qualifies the install toast when a listing is missing env vars", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    const listing = {
      id: "exa",
      missing_env_vars: ["EXA_API_KEY"],
    } as MarketplaceListing;

    await act(async () => {
      await result.current.installFromMarketplace(listing);
    });

    const messages = result.current.toasts.map((toast) => toast.message);
    expect(messages).toEqual(
      expect.arrayContaining([expect.stringContaining("EXA_API_KEY")]),
    );
    expect(messages).toEqual(
      expect.arrayContaining([expect.stringContaining("environment where the Studio's local service runs")]),
    );
  });
});

describe("StudioContext failures", () => {
  beforeEach(() => {
    localStorage.clear();
    chatBody = null;
    chatStream = null;
    chatFailure = null;
    chatAttempts = 0;
    chatAborts = false;
    canvasFails = false;
    bootCorrupt = false;
    connectorFetches = 0;
    llmTransportFails = false;
    llmHealthFetches = 0;
    approvalCalls = [];
    headPatches = [];
    renamePatches = [];
    renameFails = false;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => route(input, init)));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps the last known capabilities when a later probe fails (#516)", async () => {
    const known: Capability[] = [
      {
        id: "local-data",
        label: "Local canvas data",
        description: "Jobs, steps, and outcomes stored in your browser.",
        status: "available",
      },
      {
        id: "sidecar-mcp",
        label: "Sidecar MCP",
        description: "Runs MCP servers through the sidecar.",
        status: "available",
      },
    ];
    const statuses = vi.spyOn(capabilityRegistry, "statuses").mockResolvedValue(known);
    try {
      const { result } = renderHook(
        () => {
          const studio = useStudio();
          const toasts = useToasts();
          return { ...studio, toasts };
        },
        { wrapper: StudioProvider },
      );

      await act(async () => {
        await result.current.refreshCapabilities();
      });
      expect(result.current.capabilities).toEqual(known);
      const checkedAt = result.current.deviceStatus.checkedAt;
      expect(checkedAt).not.toBeNull();

      statuses.mockRejectedValue(new Error("probe exploded"));
      await act(async () => {
        await result.current.refreshCapabilities();
      });

      expect(result.current.capabilities).toEqual(known);
      expect(result.current.deviceStatus.checkedAt).toBe(checkedAt);
    } finally {
      statuses.mockRestore();
    }
  });

  it("reads unknown, not absent, when the first capability probe fails (#516)", async () => {
    const statuses = vi
      .spyOn(capabilityRegistry, "statuses")
      .mockRejectedValue(new Error("probe exploded"));
    try {
      const { result } = renderHook(
        () => {
          const studio = useStudio();
          const toasts = useToasts();
          return { ...studio, toasts };
        },
        { wrapper: StudioProvider },
      );

      await act(async () => {
        await result.current.refreshCapabilities();
      });

      expect(result.current.capabilities).toEqual([]);
      expect(result.current.deviceStatus.checkedAt).toBeNull();
      expect(result.current.deviceStatus.local).toBe("unknown");
      expect(result.current.deviceStatus.model).toBe("unknown");
      expect(result.current.deviceStatus.sidecar).toBe("unknown");
    } finally {
      statuses.mockRestore();
    }
  });

  it("keeps the question and the failed turn when the stream reports an error", async () => {
    chatStream =
      'event: error\ndata: {"error":{"code":"mcp_unreachable","message":"MCP server unreachable","retryable":true,"request_id":"req-1"}}\n\n';
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    await act(async () => {
      await result.current.sendMessage("list the jobs");
    });

    const messages = result.current.messages;
    expect(messages.some((message) => message.role === "user" && message.content === "list the jobs")).toBe(true);
    const last = messages.at(-1);
    expect(last?.role).toBe("assistant");
    expect(last?.error?.code).toBe("mcp_unreachable");
    expect(last?.retryText).toBe("list the jobs");
  });

  it("keeps the question when the request itself fails", async () => {
    chatFailure = new Error("network down");
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    await act(async () => {
      await result.current.sendMessage("list the jobs");
    });

    const messages = result.current.messages;
    expect(messages.some((message) => message.role === "user" && message.content === "list the jobs")).toBe(true);
    expect(messages.at(-1)?.error?.code).toBe("internal");
  });

  it("drops a failed send and its question when the row is dismissed (#405)", async () => {
    chatFailure = new Error("network down");
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    await act(async () => {
      await result.current.sendMessage("list the jobs");
    });

    const before = result.current.messages;
    const failed = before.at(-1);
    const question = before.at(-2);
    expect(question?.role).toBe("user");
    expect(question?.content).toBe("list the jobs");
    expect(failed?.role).toBe("assistant");
    expect(failed?.error).toBeDefined();

    await act(async () => {
      result.current.dismissFailedTurn(failed?.id ?? null);
    });

    // Both the question and the dead reply leave together: the pair is one send.
    // The earlier, answered turns stay.
    const after = result.current.messages;
    expect(after.map((message) => message.id)).not.toContain(failed?.id);
    expect(after.map((message) => message.id)).not.toContain(question?.id);
    expect(after).toHaveLength(before.length - 2);
  });

  it("never dismisses a turn that did not fail (#405)", async () => {
    chatStream = 'event: message\ndata: {"content":"Here you go."}\n\n';
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    await act(async () => {
      await result.current.sendMessage("list the jobs");
    });

    const answered = result.current.messages.at(-1);
    expect(answered?.role).toBe("assistant");
    expect(answered?.error).toBeUndefined();
    const before = result.current.messages.length;

    await act(async () => {
      result.current.dismissFailedTurn(answered?.id ?? null);
    });

    expect(result.current.messages).toHaveLength(before);
  });

  it("reports a stream that ends without a message as an internal failure", async () => {
    chatStream = 'event: status\ndata: {"phase":"model"}\n\n';
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    await act(async () => {
      await result.current.sendMessage("list the jobs");
    });

    expect(result.current.messages.at(-1)?.error?.code).toBe("internal");
  });

  it("keeps a connector failure as a notice and refreshes the connectors", async () => {
    chatStream =
      'event: connector\ndata: {"status":"error","error":"preset not found"}\n\n' +
      'event: message\ndata: {"content":"Sorry."}\n\n';
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));
    const before = connectorFetches;

    await act(async () => {
      await result.current.sendMessage("add the connector");
    });

    expect(result.current.messages.some((message) => message.role === "notice")).toBe(true);
    expect(connectorFetches).toBeGreaterThan(before);
  });
});

describe("StudioContext first run in a browser with no server", () => {
  let configFails: boolean;

  beforeEach(() => {
    configFails = true;
    configHangs = false;
    configUnauthorized = false;
    llmUnhealthy = false;
    localStorage.clear();
    chatBody = null;
    chatStream = null;
    chatFailure = null;
    chatAttempts = 0;
    chatAborts = false;
    canvasFails = false;
    bootCorrupt = false;
    connectorFetches = 0;
    llmTransportFails = false;
    configAborts = 0;
    catalogFetches = 0;
    featuredFetches = 0;
    capabilityProbes = 0;
    llmHealthFetches = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => route(input, init, configFails)),
    );
  });

  afterEach(() => {
    configHangs = false;
    configUnauthorized = false;
    llmUnhealthy = false;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("bounds the config request so a black-holing proxy cannot freeze the shell", async () => {
    // A proxy that accepts the connection and never answers. Without a bound the
    // request stays in the air forever and the person waits on it. Boot must let
    // it go at 1,200 ms and carry on with the defaults it already has.
    configHangs = true;
    vi.useFakeTimers();
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );

    // Just before the bound the request is still ours to wait on.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_199);
    });
    expect(configAborts).toBe(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });

    // At 1,200 ms the request was given up rather than left hanging.
    expect(configAborts).toBe(1);
    // Boot completed: the person's own work is on screen, the shell is usable, and
    // the sidecar stays unknown because config never answered.
    expect(result.current.canvas).not.toBeNull();
    expect(result.current.sidecarReachable).toBeNull();
    expect(typeof result.current.sendMessage).toBe("function");
  });

  it("paints the canvas, memory, and the shell while the sidecar has not answered", async () => {
    // A cold laptop, a sidecar still starting: the request is in the air. The
    // person's own work is on screen from local storage, not behind that answer.
    // Boot order: local data first (canvas, memory, the latest conversation),
    // the config request alongside it and never a gate, and the off-screen reads
    // last — so nothing on the first screen waits on /api/config.
    configHangs = true;
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );

    await waitFor(() => expect(result.current.canvas).not.toBeNull());
    await waitFor(() => expect(result.current.memory).toHaveLength(1));
    // The shell is up and usable, and the sidecar is still unknown.
    expect(typeof result.current.sendMessage).toBe("function");
    expect(result.current.settings).toBeDefined();
    expect(result.current.sidecarReachable).toBeNull();
  });

  it("recovers from a 401 with a token seed and shows the refused state first", async () => {
    // #1711: a 401 means the browser has no usable sidecar token. The shell
    // must say so (not "restore failed") and Retry must re-probe after the
    // desktop shell seeds the token.
    configUnauthorized = true;
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );

    await waitFor(() => expect(result.current.sidecarAuthRefused).toBe(true));
    expect(result.current.restoreFailed).toBe(false);

    // The desktop shell has now seeded the token; the same probe succeeds.
    configUnauthorized = false;
    const beforeConnectors = connectorFetches;
    await act(async () => {
      await result.current.retrySidecarAuth();
    });

    expect(result.current.sidecarAuthRefused).toBe(false);
    expect(result.current.restoreFailed).toBe(false);
    expect(connectorFetches).toBeGreaterThan(beforeConnectors);
  });

  it("answers the first message instead of refusing it", async () => {
    chatFailure = new TypeError("fetch failed");
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.canvas).not.toBeNull());

    await act(async () => {
      await result.current.sendMessage("what should I work on first?");
    });

    // sendMessage settles when the send enters the queue (#410), not when the
    // turn answers, so the offline reply is awaited where it actually lands.
    await waitFor(() => {
      expect((result.current.messages.at(-1)?.content ?? "").trim().length).toBeGreaterThan(0);
    });

    const last = result.current.messages.at(-1);
    expect(last?.role).toBe("assistant");
    expect(last?.error).toBeUndefined();
    expect(last?.content.trim().length).toBeGreaterThan(0);
    // The reply says where it came from, on the reply — not in a strip above.
    expect(result.current.offlineReplyFor).toBe(last?.id);
    expect(result.current.messages.some((message) => message.role === "notice")).toBe(false);
  });

  it("surfaces a real application error instead of falling back", async () => {
    // A 401 from the sidecar is an application error, not a transport failure:
    // the local assistant must not answer for it.
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/chat") {
        chatAttempts += 1;
        return new Response(
          JSON.stringify({ error: { code: "unauthorized", message: "Bad token.", retryable: false } }),
          { status: 401, headers: { "Content-Type": "application/json" } },
        );
      }
      return route(input, init);
    });
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.canvas).not.toBeNull());

    await act(async () => {
      await result.current.sendMessage("what should I work on first?");
    });
    // The error surfaces on the assistant message; no local-served marker.
    await waitFor(() => {
      const last = result.current.messages.at(-1);
      expect(last?.role).toBe("assistant");
      expect(last?.error).toBeDefined();
    });
    const last = result.current.messages.at(-1);
    expect(last?.error).toBeDefined();
    expect(result.current.offlineReplyFor).toBeNull();
    // Only one attempt at /api/chat — no fall-through to the browser BFF.
    expect(chatAttempts).toBe(1);
  });

  it("falls back to the built-in assistant on transport failure (503)", async () => {
    // A sidecar that answers 503 (service unavailable) is a transport failure.
    // The request falls through to the local BFF, which answers deterministically.
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/chat") {
        return new Response(
          JSON.stringify({ detail: "Service unavailable" }),
          { status: 503, headers: { "Content-Type": "application/json" } },
        );
      }
      return route(input, init, configFails);
    });
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.canvas).not.toBeNull());
    await act(async () => {
      await result.current.sendMessage("what should I work on first?");
    });
    await waitFor(() => {
      expect((result.current.messages.at(-1)?.content ?? "").trim().length).toBeGreaterThan(0);
    });
    const last = result.current.messages.at(-1);
    expect(last?.role).toBe("assistant");
    expect(last?.error).toBeUndefined();
    expect(last?.content.trim().length).toBeGreaterThan(0);
    expect(result.current.offlineReplyFor).toBe(last?.id);
    expect(result.current.messages.some((message) => message.role === "notice")).toBe(false);
  });

  it("calls nothing broken until the person asks", async () => {
    vi.useFakeTimers();
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_500);
    });

    // The idle survey ran and found nothing — and a server that was never there
    // is not an outage, so the banner bridge still has nothing to raise.
    expect(llmHealthFetches).toBeGreaterThan(0);
    expect(result.current.sidecarReachable).toBeNull();

    await act(async () => {
      await result.current.recheckConnections();
    });
    expect(result.current.sidecarReachable).toBe(false);
  });

  it("gives up the survey when the person starts talking", async () => {
    vi.useFakeTimers();
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(llmHealthFetches).toBe(0);

    await act(async () => {
      await result.current.sendMessage("hello");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(chatAttempts).toBe(1);
    expect(llmHealthFetches).toBe(0);
  });

  it("says nothing about a model the sidecar never got to speak for", async () => {
    // A hosted studio cannot reach a sidecar, so its health probe cannot reach the
    // model either. That refusal says nothing about the model, and must not be
    // recorded as one — otherwise the amber "model offline" strip appears on a page
    // that is working exactly as designed.
    llmUnhealthy = true;
    vi.useFakeTimers();
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_500);
    });

    expect(llmHealthFetches).toBeGreaterThan(0);
    expect(result.current.llmHealth.healthy).toBeNull();

    await act(async () => {
      await result.current.recheckConnections();
    });
    expect(result.current.llmHealth.healthy).toBe(false);
  });

  it("stops probing a dead endpoint and counts down to the next try (#536)", async () => {
    // A proxy that answers 502 is dead, not flaky: after three transport failures
    // the breaker opens, the scheduled probe stops spending requests, and the
    // status the bar reads turns into a countdown.
    llmTransportFails = true;
    vi.useFakeTimers();
    const { result, unmount } = renderHook(() => useStudio(), { wrapper: StudioProvider });

    // Step until the breaker opens, so the assertion below sits at the start of a
    // fresh window rather than somewhere unknown inside it.
    for (let i = 0; i < 300 && result.current.probeRetry.state !== "open"; i += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
    }
    expect(result.current.probeRetry.state).toBe("open");
    expect(result.current.probeRetry.retryInMs).toBeGreaterThan(0);
    const spent = llmHealthFetches;

    // Well inside the window the cadence keeps ticking, but the breaker forbids
    // every request, so nothing is spent.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(result.current.probeRetry.state).toBe("open");
    expect(llmHealthFetches).toBe(spent);

    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  });

  it("lets a person asking through an open breaker (#536)", async () => {
    llmTransportFails = true;
    vi.useFakeTimers();
    const { result, unmount } = renderHook(() => useStudio(), { wrapper: StudioProvider });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(200_000);
    });
    expect(result.current.probeRetry.state).toBe("open");
    const spent = llmHealthFetches;

    // "Check now" is the person overruling the breaker: it resets and probes.
    await act(async () => {
      await result.current.checkConnections();
    });
    expect(llmHealthFetches).toBeGreaterThan(spent);

    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  });


  it("asks the browser for idle time, and gives it up when the person types", async () => {
    // The branch every real browser takes — jsdom has no requestIdleCallback, so the
    // timer fallback above is the one those tests exercise. The survey is scheduled for
    // idle time with a deadline, and a person who starts talking ends it.
    const requestIdle = vi.fn(() => 7);
    const cancelIdle = vi.fn();
    vi.stubGlobal("requestIdleCallback", requestIdle);
    vi.stubGlobal("cancelIdleCallback", cancelIdle);
    vi.useFakeTimers();
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    expect(requestIdle).toHaveBeenCalledWith(expect.any(Function), { timeout: 2_000 });
    expect(llmHealthFetches).toBe(0);

    await act(async () => {
      await result.current.sendMessage("hello");
    });

    expect(cancelIdle).toHaveBeenCalledWith(7);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(llmHealthFetches).toBe(0);
  });

  it("keeps the shell usable and the off-screen reads unrequested while the browser stays busy", async () => {
    // Idle never comes: a browser under load, a background tab. The shell must
    // still be interactive — canvas, memory, and the composer — and the reads for
    // surfaces nobody opened (connectors, presets, featured, capabilities) must
    // stay unrequested until there is idle time to spend on them.
    const requestIdle = vi.fn(() => 7);
    vi.stubGlobal("requestIdleCallback", requestIdle);
    vi.stubGlobal("cancelIdleCallback", vi.fn());
    vi.useFakeTimers();
    const { result, unmount } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    // The idle callback was asked for and never fired, so the fallback timer did
    // not run either — the deferred reads are still owed, not spent.
    expect(requestIdle).toHaveBeenCalled();
    expect(catalogFetches).toBe(0);
    expect(featuredFetches).toBe(0);
    expect(connectorFetches).toBe(0);
    expect(capabilityProbes).toBe(0);
    expect(llmHealthFetches).toBe(0);

    // Usable regardless: the person's own work is painted and the composer is live.
    expect(result.current.canvas).not.toBeNull();
    expect(result.current.memory).toHaveLength(1);
    expect(typeof result.current.sendMessage).toBe("function");

    // Unmount while the idle stub is still installed: the effect cleanup hands the
    // scheduled idle time back.
    unmount();
  });
});

describe("StudioContext writes with no sidecar (#523)", () => {
  beforeEach(async () => {
    writeFails = true;
    localStorage.clear();
    chatBody = null;
    chatStream = null;
    chatFailure = null;
    chatAttempts = 0;
    chatAborts = false;
    canvasFails = false;
    bootCorrupt = false;
    canvasRecords = {};
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => route(input, init)));
    // Each test starts from an empty store: a leftover optimistic record from the
    // previous test would be overlaid on this one's board.
    const bff = await getStudioBff();
    await bff.store.clearAll();
  });

  afterEach(async () => {
    writeFails = false;
    setDataPort("sidecar");
    vi.unstubAllGlobals();
    const bff = await getStudioBff();
    await bff.store.clearAll();
  });

  it("saves through the local store with no API data calls or outbox row when the local port is chosen", async () => {
    const statuses = vi.spyOn(capabilityRegistry, "statuses").mockResolvedValue(
      (["sidecar-llm", "sidecar-connectors", "sidecar-mcp", "sidecar-import"] as const).map((id) => ({
        id,
        label: id,
        description: id,
        status: "unavailable" as const,
      })),
    );
    try {
      const { result } = renderHook(
        () => {
          const studio = useStudio();
          const toasts = useToasts();
          return { ...studio, toasts };
        },
        { wrapper: StudioProvider },
      );
      await waitFor(() => expect(result.current.canvas).not.toBeNull());
      await act(async () => {
        await result.current.refreshCapabilities();
      });
      expect(currentDataPort()).toBe("local");
      await act(async () => {
        await result.current.refreshCanvas();
      });
      expect(result.current.boardStoredLocally).toBe(true);

      vi.mocked(fetch).mockClear();
      await act(async () => {
        await result.current.createJob({ name: "Local first" });
      });

      expect(result.current.toasts.map((toast) => toast.message)).toContain(
        "Job created: Local first. Saved on this device.",
      );
      const urls = vi.mocked(fetch).mock.calls.map(([input]) => String(input));
      expect(
        urls.some(
          (url) =>
            url.startsWith("/api/jobs") ||
            url.startsWith("/api/canvas") ||
            url.startsWith("/api/signals") ||
            url.startsWith("/api/segments") ||
            url.startsWith("/api/strategy"),
        ),
      ).toBe(false);
      const bff = await getStudioBff();
      expect(await bff.listOutbox()).toHaveLength(0);
    } finally {
      statuses.mockRestore();
      setDataPort("sidecar");
    }
  });

  it("derives segments and reads strategy from the local store with no /api calls when the local port is chosen", async () => {
    const bff = await getStudioBff();
    const job = await bff.data.createJob({ name: "Renew customer contracts" });
    const step = await bff.data.addStep({ job_id: job.id, name: "Complete renewal", order: 1 });
    await bff.data.addOutcome({
      job_id: job.id,
      step_id: step.id,
      statement: "Minimize time to complete renewal at contract end",
      importance: 9,
      satisfaction: 2,
    });
    await bff.data.addOutcome({
      job_id: job.id,
      step_id: step.id,
      statement: "Minimize time to complete renewal while team is remote",
      importance: 6,
      satisfaction: 5,
    });
    await bff.data.proposeStrategy(job.id);

    const statuses = vi.spyOn(capabilityRegistry, "statuses").mockResolvedValue(
      (["sidecar-llm", "sidecar-connectors", "sidecar-mcp", "sidecar-import"] as const).map((id) => ({
        id,
        label: id,
        description: id,
        status: "unavailable" as const,
      })),
    );
    try {
      const { result } = renderHook(() => useStudio(), { wrapper: StudioProvider });
      await waitFor(() => expect(result.current.canvas).not.toBeNull());
      await act(async () => {
        await result.current.refreshCapabilities();
      });
      expect(currentDataPort()).toBe("local");

      vi.mocked(fetch).mockClear();
      await act(async () => {
        await result.current.refreshSegments();
      });

      expect(result.current.segments.length).toBeGreaterThan(0);
      expect(result.current.strategy).not.toBeNull();
      const urls = vi.mocked(fetch).mock.calls.map(([input]) => String(input));
      expect(urls.some((url) => url.startsWith("/api/segments") || url.startsWith("/api/strategy"))).toBe(
        false,
      );
    } finally {
      statuses.mockRestore();
      setDataPort("sidecar");
    }
  });

  it("keeps the latched local data port stable across later capability refreshes without stranding local jobs", async () => {
    const statuses = vi.spyOn(capabilityRegistry, "statuses").mockResolvedValue(
      (["sidecar-llm", "sidecar-connectors", "sidecar-mcp", "sidecar-import"] as const).map((id) => ({
        id,
        label: id,
        description: id,
        status: "unavailable" as const,
      })),
    );
    try {
      const { result } = renderHook(() => useStudio(), { wrapper: StudioProvider });
      await waitFor(() => expect(result.current.canvas).not.toBeNull());
      await act(async () => {
        await result.current.refreshCapabilities();
      });
      expect(currentDataPort()).toBe("local");

      await act(async () => {
        await result.current.createJob({ name: "Saved locally" });
      });

      statuses.mockResolvedValue(
        (["sidecar-llm", "sidecar-connectors", "sidecar-mcp", "sidecar-import"] as const).map((id) => ({
          id,
          label: id,
          description: id,
          status: "available" as const,
        })),
      );
      await act(async () => {
        await result.current.refreshCapabilities();
      });
      expect(currentDataPort()).toBe("local");

      await act(async () => {
        await result.current.refreshCanvas();
      });
      expect(result.current.canvas?.jobs.map((job) => job.name)).toContain("Saved locally");
    } finally {
      statuses.mockRestore();
      setDataPort("sidecar");
    }
  });

  it("discards in-flight refreshSignals results that settle after the port becomes local", async () => {
    let resolveSignals!: (value: Response) => void;
    const baseFetch = vi.mocked(fetch).getMockImplementation()!;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith("/api/signals?")) {
          return new Promise<Response>((resolve) => {
            resolveSignals = resolve;
          });
        }
        return baseFetch(input, init);
      }),
    );

    const { result } = renderHook(() => useStudio(), { wrapper: StudioProvider });
    await waitFor(() => expect(result.current.canvas).not.toBeNull());

    let pendingRefresh!: Promise<void>;
    await act(async () => {
      pendingRefresh = result.current.refreshSignals();
    });

    setDataPort("local");
    await act(async () => {
      resolveSignals(
        new Response(
          JSON.stringify([
            {
              id: "sig-late",
              kind: "outcome_scored",
              title: "Stale sidecar signal",
              summary: "Should be discarded",
              created_at: "2026-01-01T00:00:00Z",
              read: false,
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
      await pendingRefresh;
    });

    expect(result.current.signals).toEqual([]);
    expect(result.current.unreadSignalCount).toBe(0);
    expect(result.current.signalsError).toBeNull();
  });

  it("fills the local signal inbox, updates the unread badge, and marks/dismisses locally without /api/signals calls", async () => {
    const statuses = vi.spyOn(capabilityRegistry, "statuses").mockResolvedValue(
      (["sidecar-llm", "sidecar-connectors", "sidecar-mcp", "sidecar-import"] as const).map((id) => ({
        id,
        label: id,
        description: id,
        status: "unavailable" as const,
      })),
    );
    try {
      const { result } = renderHook(() => useStudio(), { wrapper: StudioProvider });
      await waitFor(() => expect(result.current.canvas).not.toBeNull());
      await act(async () => {
        await result.current.refreshCapabilities();
      });
      expect(currentDataPort()).toBe("local");

      vi.mocked(fetch).mockClear();
      await act(async () => {
        await result.current.createJob({ name: "Ship local inbox" });
      });

      await waitFor(() => expect(result.current.unreadSignalCount).toBe(1));
      expect(result.current.signals).toHaveLength(1);
      expect(result.current.signals[0]).toMatchObject({
        kind: "job_added",
        title: 'Job added: "Ship local inbox"',
        read_at: null,
      });

      const signalId = result.current.signals[0].id;
      await act(async () => {
        result.current.markSignalAsRead(signalId);
      });

      await waitFor(() => expect(result.current.unreadSignalCount).toBe(0));
      expect(result.current.signals[0].read_at).not.toBeNull();

      await act(async () => {
        result.current.dismissSignal(signalId);
      });

      await waitFor(() => expect(result.current.signals).toEqual([]));
      const urls = vi.mocked(fetch).mock.calls.map(([input]) => String(input));
      expect(urls.some((url) => url.startsWith("/api/signals"))).toBe(false);
    } finally {
      statuses.mockRestore();
      setDataPort("sidecar");
    }
  });

  it("saves an outcome on this device and says where it lives, never 'Error'", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.canvas).not.toBeNull());

    let jobId = "";
    await act(async () => {
      jobId = (await result.current.createJob({ name: "Get a service to production" })) ?? "";
    });
    await act(async () => {
      await result.current.addOutcome({
        job_id: jobId,
        statement: "Minimize the time from merge to production",
        importance: 9,
        satisfaction: 3,
      });
    });

    // The outcome is on the board with its score, and the receipt says where the
    // change lives instead of reporting a lost edit.
    await waitFor(() =>
      expect(
        (result.current.canvas?.outcomes ?? []).map((outcome) => outcome.statement),
      ).toContain("Minimize the time from merge to production"),
    );
    const messages = result.current.toasts.map((toast) => toast.message);
    expect(messages).toContain("Saved on this device · will sync");
    expect(messages.some((message) => message.startsWith("Error"))).toBe(false);
    expect(messages.some((message) => message.startsWith("Could not"))).toBe(false);

    const receipts = await (await getStudioBff()).receipts.list();
    expect(receipts.map((receipt) => `${receipt.kind}:${receipt.state}`)).toEqual(
      expect.arrayContaining(["job:saved", "outcome:saved"]),
    );
  });

  it("marks the optimistic outcome pending", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.canvas).not.toBeNull());

    let jobId = "";
    await act(async () => {
      jobId = (await result.current.createJob({ name: "Job" })) ?? "";
    });
    await act(async () => {
      await result.current.addOutcome({
        job_id: jobId,
        statement: "Minimize the time",
        importance: 8,
        satisfaction: 3,
      });
    });

    await waitFor(() => {
      const outcome = (result.current.canvas?.outcomes ?? []).find(
        (candidate) => candidate.statement === "Minimize the time",
      );
      expect(outcome?.pending).toBe(true);
    });
  });

  it("keeps the pending outcome through a refresh that answers without it", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.canvas).not.toBeNull());

    let jobId = "";
    await act(async () => {
      jobId = (await result.current.createJob({ name: "Job" })) ?? "";
    });
    await act(async () => {
      await result.current.addOutcome({
        job_id: jobId,
        statement: "Minimize the time",
        importance: 8,
        satisfaction: 3,
      });
    });

    // The sidecar answers a refresh with a canvas that predates the queued write.
    await act(async () => {
      await result.current.refreshCanvas();
    });

    const outcome = (result.current.canvas?.outcomes ?? []).find(
      (candidate) => candidate.statement === "Minimize the time",
    );
    expect(outcome).toBeDefined();
    expect(outcome?.pending).toBe(true);
  });

  it("rehydrates a queued write as pending after a reload", async () => {
    const first = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(first.result.current.canvas).not.toBeNull());
    let jobId = "";
    await act(async () => {
      jobId = (await first.result.current.createJob({ name: "Job" })) ?? "";
    });
    await act(async () => {
      await first.result.current.addOutcome({
        job_id: jobId,
        statement: "Minimize the time",
        importance: 8,
        satisfaction: 3,
      });
    });
    first.unmount();

    // A reload: fresh providers, same IndexedDB. The write is still queued, so the
    // board must show it pending rather than lose it.
    const second = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => {
      const outcome = (second.result.current.canvas?.outcomes ?? []).find(
        (candidate) => candidate.statement === "Minimize the time",
      );
      expect(outcome?.pending).toBe(true);
    });
  });

  it("reports the server acknowledgement, not a local save, when the sidecar answers", async () => {
    writeFails = false;
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.canvas).not.toBeNull());

    await act(async () => {
      await result.current.addOutcome({
        job_id: "JOB-1",
        statement: "Minimize the time",
        importance: 8,
        satisfaction: 3,
      });
    });

    expect(result.current.toasts.map((toast) => toast.message)).toContain(
      "Outcome captured successfully!",
    );
    expect(result.current.toasts.map((toast) => toast.message)).not.toContain(
      "Saved on this device · will sync",
    );
  });

  it("still reports a sidecar's own refusal as an error", async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/outcomes" && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            error: { code: "validation", message: "Not an ODI statement.", retryable: false },
          }),
          { status: 422, headers: { "Content-Type": "application/json" } },
        );
      }
      return route(input, init);
    });
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.canvas).not.toBeNull());

    let thrown: unknown = null;
    await act(async () => {
      try {
        await result.current.addOutcome({
          job_id: "JOB-1",
          statement: "faster",
          importance: 8,
          satisfaction: 3,
        });
      } catch (error) {
        thrown = error;
      }
    });
    expect((thrown as Error)?.message).toBe("Not an ODI statement.");

    // A refused write is a real failure: nothing was queued, so no receipt claims
    // it was saved on this device.
    expect(result.current.toasts.map((toast) => toast.message)).not.toContain(
      "Saved on this device · will sync",
    );
    const bff = await getStudioBff();
    expect(await bff.listOutbox()).toHaveLength(0);
  });
});


describe("StudioContext on a desktop install whose model is down", () => {
  beforeEach(() => {
    llmUnhealthy = true;
    localStorage.clear();
    chatBody = null;
    chatStream = null;
    chatFailure = null;
    chatAttempts = 0;
    chatAborts = false;
    canvasFails = false;
    connectorFetches = 0;
    llmTransportFails = false;
    llmHealthFetches = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => route(input, init)));
  });

  afterEach(() => {
    llmUnhealthy = false;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("believes the sidecar when it reports the model is not there", async () => {
    // The bar, the composer, and the offline panels all read this value. The shipped
    // desktop default is the sidecar's own proxy address, which no setting can judge —
    // so a refusal the sidecar witnessed has to be what lands. Without it a laptop with
    // Ollama switched off sits at "not checked" forever and never reaches the offline
    // path that is designed for exactly this.
    localStorage.setItem(
      "studio.settings",
      JSON.stringify({
        base_url: "http://localhost:8001/v1",
        api_key: "local",
        model_name: "local-tools-model",
        mcp_url: "http://localhost:8000/mcp",
        theme: "dark",
      }),
    );
    vi.useFakeTimers();
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_500);
    });

    expect(result.current.sidecarReachable).toBe(true);
    expect(result.current.llmHealth.healthy).toBe(false);
    expect(result.current.llmHealth.message).toBe("connection refused");
  });
});

describe("StudioContext probe scheduling", () => {
  beforeEach(() => {
    localStorage.clear();
    chatBody = null;
    chatStream = null;
    chatFailure = null;
    chatAborts = false;
    canvasFails = false;
    bootCorrupt = false;
    connectorFetches = 0;
    llmTransportFails = false;
    llmHealthFetches = 0;
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => route(input, init)));
  });

  afterEach(() => {
    llmUnhealthy = false;
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** Drive `document.visibilityState`, which jsdom reports as a static getter. */
  function driveVisibility(initial: DocumentVisibilityState = "visible") {
    let state = initial;
    const spy = vi
      .spyOn(document, "visibilityState", "get")
      .mockImplementation(() => state);
    return {
      hide() {
        state = "hidden";
      },
      show() {
        state = "visible";
      },
      restore() {
        spy.mockRestore();
      },
    };
  }

  it("probes on a jittered cadence while the window is visible", async () => {
    renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_500);
    });
    const afterBoot = llmHealthFetches;
    expect(afterBoot).toBeGreaterThan(0);

    // The scheduler armed at mount for PROBE_BASE_MS ±20%, so from mount nothing
    // fires before the shortest wait. The boot's own probe has already run.
    const shortest = PROBE_BASE_MS * (1 - PROBE_JITTER);
    const longest = PROBE_BASE_MS * (1 + PROBE_JITTER);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(shortest - 2_500 - 1_000);
    });
    expect(llmHealthFetches).toBe(afterBoot);

    // ...and one has fired by the longest. The margin covers the boot settle:
    // the timer can be armed after the mount (a boot report re-arms it), so the
    // wait is anchored on the longest delay plus the boot's own 2.5 s.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(longest - shortest + 5_000);
    });
    expect(llmHealthFetches).toBeGreaterThan(afterBoot);
  });

  it("makes no request at all while the window is hidden", async () => {
    const visibility = driveVisibility("hidden");
    renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_500);
    });
    const afterBoot = llmHealthFetches;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    expect(llmHealthFetches).toBe(afterBoot);
    visibility.restore();
  });

  it("probes once when the window comes back after the answer has gone stale", async () => {
    const visibility = driveVisibility("visible");
    renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_500);
    });

    visibility.hide();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
    });
    const whileHidden = llmHealthFetches;

    visibility.show();
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(llmHealthFetches).toBe(whileHidden + 1);
    visibility.restore();
  });

  it("backs off when the model keeps refusing instead of hammering it", async () => {
    llmUnhealthy = true;
    renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_500);
    });
    const start = llmHealthFetches;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000);
    });
    const refused = llmHealthFetches - start;
    // Ten minutes at the base cadence is about twenty probes; the ladder asks
    // fewer than a third of that, and jitter cannot move a count across that gap.
    expect(refused).toBeGreaterThan(0);
    expect(refused).toBeLessThan(8);
  });

  it("collapses a burst of endpoint edits into one debounced probe", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_500);
    });
    const before = llmHealthFetches;

    act(() => {
      result.current.saveSettings({ ...result.current.settings, base_url: "http://localhost:8001/v1" });
      result.current.saveSettings({ ...result.current.settings, base_url: "http://localhost:8002/v1" });
      result.current.saveSettings({ ...result.current.settings, base_url: "http://localhost:8003/v1" });
    });
    // Typing a URL is many saves in a row; none of them probes yet.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PROBE_SETTINGS_DEBOUNCE_MS - 1);
    });
    expect(llmHealthFetches).toBe(before);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(llmHealthFetches).toBe(before + 1);
  });

  it("does not probe when an edit leaves the endpoints alone", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_500);
    });
    const before = llmHealthFetches;

    act(() => {
      result.current.saveSettings({ ...result.current.settings, theme: "light" });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PROBE_SETTINGS_DEBOUNCE_MS + 1_000);
    });
    expect(llmHealthFetches).toBe(before);
  });
});

describe("StudioContext signal inbox", () => {
  beforeEach(() => {
    localStorage.clear();
    signalFetches = 0;
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => route(input, init)),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("loads the inbox on boot and keeps polling while the window is visible", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(signalFetches).toBeGreaterThan(0);
    expect(result.current.signals).toEqual([]);
    expect(result.current.signalsError).toBeNull();

    const afterBoot = signalFetches;
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(signalFetches).toBeGreaterThan(afterBoot);

    const afterInterval = signalFetches;
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(signalFetches).toBeGreaterThan(afterInterval);
  });
});

describe("StudioContext theme", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = "";
    chatBody = null;
    chatStream = null;
    chatFailure = null;
    chatAborts = false;
    canvasFails = false;
    bootCorrupt = false;
    connectorFetches = 0;
    llmTransportFails = false;
    llmHealthFetches = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => route(input, init)));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.documentElement.className = "";
  });

  it("applies the stored theme and persists a change", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    expect(document.documentElement.classList.contains("theme-dark")).toBe(true);

    act(() => {
      result.current.saveSettings({ ...result.current.settings, theme: "light" });
    });

    expect(document.documentElement.classList.contains("theme-light")).toBe(true);
    expect(JSON.parse(localStorage.getItem("studio.settings") ?? "{}").theme).toBe("light");
  });

  it("cross-fades a theme change and clears the class when it ends", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(document.documentElement.classList.contains("theme-dark")).toBe(true));

    act(() => {
      result.current.saveSettings({ ...result.current.settings, theme: "light" });
    });

    expect(document.documentElement.classList.contains("theme-fading")).toBe(true);
    await waitFor(() =>
      expect(document.documentElement.classList.contains("theme-fading")).toBe(false),
    );
  });

  it("swaps the theme instantly when reduced motion is requested", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    }));

    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(document.documentElement.classList.contains("theme-dark")).toBe(true));

    act(() => {
      result.current.saveSettings({ ...result.current.settings, theme: "light" });
    });

    expect(document.documentElement.classList.contains("theme-light")).toBe(true);
    expect(document.documentElement.classList.contains("theme-fading")).toBe(false);
  });

  it("keeps the chosen theme across a remount", async () => {
    localStorage.setItem("studio.settings", JSON.stringify({ theme: "light" }));
    const { unmount } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(document.documentElement.classList.contains("theme-light")).toBe(true));

    unmount();
    document.documentElement.className = "";

    const second = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(second.result.current.settings.theme).toBe("light"));
    expect(document.documentElement.classList.contains("theme-light")).toBe(true);
  });
});

describe("StudioContext canvas state", () => {
  beforeEach(() => {
    localStorage.clear();
    chatBody = null;
    chatStream = null;
    chatFailure = null;
    chatAborts = false;
    canvasFails = false;
    bootCorrupt = false;
    connectorFetches = 0;
    llmTransportFails = false;
    llmHealthFetches = 0;
    approvalCalls = [];
    headPatches = [];
    renamePatches = [];
    renameFails = false;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => route(input, init)));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reports a failed canvas as an error state, not as an empty canvas", async () => {
    canvasFails = true;
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );

    await waitFor(() => expect(result.current.canvasState.kind).toBe("error"));
    expect(result.current.canvasError?.code).toBe("mcp_unreachable");
    expect(result.current.canvasLoading).toBe(false);
  });

  it("reports a canvas with no work as empty, not as ready", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );

    await waitFor(() => expect(result.current.canvasState.kind).toBe("empty"));
    expect(result.current.canvasError).toBeNull();
  });
});

describe("StudioContext stopped turns", () => {
  beforeEach(() => {
    localStorage.clear();
    chatBody = null;
    chatStream = null;
    chatFailure = null;
    chatAborts = false;
    canvasFails = false;
    bootCorrupt = false;
    connectorFetches = 0;
    llmTransportFails = false;
    llmHealthFetches = 0;
    approvalCalls = [];
    headPatches = [];
    renamePatches = [];
    renameFails = false;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => route(input, init)));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps the question but shows no failure when the user stops the turn", async () => {
    chatAborts = true;
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    await act(async () => {
      await result.current.sendMessage("list the jobs");
    });

    const messages = result.current.messages;
    expect(messages.some((message) => message.role === "user" && message.content === "list the jobs")).toBe(true);
    expect(messages.at(-1)?.error).toBeUndefined();
  });
});

describe("StudioContext write approval and branches", () => {
  beforeEach(() => {
    localStorage.clear();
    chatBody = null;
    chatStream = null;
    chatFailure = null;
    chatAborts = false;
    canvasFails = false;
    bootCorrupt = false;
    connectorFetches = 0;
    llmTransportFails = false;
    llmHealthFetches = 0;
    approvalCalls = [];
    headPatches = [];
    renamePatches = [];
    renameFails = false;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => route(input, init)));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("holds a write as a question until the person answers it", async () => {
    chatStream =
      'event: approval\ndata: {"id":"apv_1","tool_call_id":"call-1","name":"add_job","prompt":"Allow the assistant to add job?"}\n\n' +
      'event: message\ndata: {"content":"Added."}\n\n';

    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    await act(async () => {
      await result.current.sendMessage("add a job for Retention");
    });

    const part = result.current.messages
      .flatMap((message) => message.parts ?? [])
      .find((candidate) => candidate.kind === "tool" && candidate.name === "add_job");
    expect(part).toBeDefined();

    await act(async () => {
      await result.current.respondToApproval("apv_1", true, "yes please");
    });

    expect(approvalCalls).toEqual([{ approved: true, reason: "yes please" }]);
  });

  it("keeps a streamed score plan and posts the person's answers", async () => {
    chatStream =
      'event: score_plan\ndata: {"id":"plan-1","conversation_id":"c-1","statement":"Minimize the time it takes to file a claim","job_id":"JOB-1","importance":8.6,"satisfaction":4.9,"questions":["Who feels it?","What workaround?","What does it cost?"],"status":"open","answers":[],"skips":[],"skip_reason":null,"created_at":"2026-12-22T10:00:00+00:00","updated_at":"2026-12-22T10:00:00+00:00","expires_at":"2026-12-23T10:00:00+00:00"}\n\n' +
      'event: message\ndata: {"content":"Answer the questions first."}\n\n';
    scorePlanCalls = [];
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    await act(async () => {
      await result.current.sendMessage("score this claim");
    });

    expect(result.current.scorePlans).toHaveLength(1);
    expect(result.current.scorePlans[0].status).toBe("open");

    await act(async () => {
      await result.current.resolveScorePlan("plan-1", { answers: ["a", "b", "c"] });
    });

    expect(scorePlanCalls).toEqual([
      { url: "/api/score-plans/plan-1", body: { answers: ["a", "b", "c"] } },
    ]);
    expect(result.current.scorePlans[0].status).toBe("answered");
  });

  it("asks the server for approval before any write", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    await act(async () => {
      await result.current.sendMessage("hello");
    });

    expect(chatBody).toMatchObject({ approvals: true });
    expect(typeof chatBody?.assistant_id).toBe("string");
  });

  it("persists the branch a person switched to", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    await act(async () => {
      result.current.switchBranch([
        { id: "b-1", parentId: null, role: "user", content: "first" },
        { id: "b-2", parentId: "b-1", role: "assistant", content: "answer" },
      ]);
    });

    expect(result.current.messages.map((message) => message.id)).toEqual(["b-1", "b-2"]);
    await waitFor(() => expect(headPatches).toEqual([{ head_id: "b-2" }]));
  });
});

describe("StudioContext boot failure", () => {
  beforeEach(() => {
    bootCorrupt = true;
    localStorage.clear();
    chatBody = null;
    chatStream = null;
    chatFailure = null;
    chatAttempts = 0;
    chatAborts = false;
    canvasFails = false;
    connectorFetches = 0;
    llmTransportFails = false;
    llmHealthFetches = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => route(input, init)),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("surfaces a store-corrupt failure as bootError, not as a down sidecar", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );

    await waitFor(() => expect(result.current.bootError).not.toBeNull());

    expect(result.current.bootError?.code).toBe("store_corrupt");
    expect(result.current.bootError?.message).toContain("/home/me/.odi.db");
    // The sidecar answered, so it is reachable; the database is the problem.
    expect(result.current.sidecarReachable).toBe(true);
  });

  it("clears the failure page once a restored store answers cleanly", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );

    await waitFor(() => expect(result.current.bootError).not.toBeNull());

    // The person restored a backup; the next probe answers cleanly.
    bootCorrupt = false;
    await act(async () => {
      await result.current.recheckBoot();
    });

    expect(result.current.bootError).toBeNull();
    expect(result.current.sidecarReachable).toBe(true);
  });
});

describe("StudioContext startNewThread (#319)", () => {
  // A turn that leaves a tool call, an offline flag, and its own conversation
  // id behind — everything the Undo snapshot has to carry back.
  const RICH_STREAM =
    'event: conversation\ndata: {"id":"c-9","title":"thread"}\n\n' +
    'event: status\ndata: {"phase":"offline"}\n\n' +
    'event: tool\ndata: {"name":"list_jobs","status":"ok","preview":"3 jobs"}\n\n' +
    'event: delta\ndata: {"text":"Three jobs."}\n\n' +
    'event: message\ndata: {"content":"Three jobs."}\n\n';

  beforeEach(() => {
    localStorage.clear();
    chatBody = null;
    chatStream = RICH_STREAM;
    chatFailure = null;
    chatAttempts = 0;
    chatAborts = false;
    chatHangs = false;
    releaseChat = null;
    canvasFails = false;
    bootCorrupt = false;
    connectorFetches = 0;
    llmTransportFails = false;
    llmHealthFetches = 0;
    approvalCalls = [];
    headPatches = [];
    renamePatches = [];
    renameFails = false;
    conversationCreates = 0;
    conversationDeleteHangs = false;
    releaseConversationDelete = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => route(input, init)),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    chatStream = null;
    chatHangs = false;
    releaseChat = null;
    document.body.innerHTML = "";
  });

  async function booted() {
    const harness = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(harness.result.current.conversationId).toBe("c-1"));
    return harness;
  }

  async function threadWithOneTurn() {
    const harness = await booted();
    await act(async () => {
      await harness.result.current.sendMessage("How many jobs?");
    });
    expect(harness.result.current.messages.length).toBeGreaterThan(1);
    expect(harness.result.current.conversationId).toBe("c-9");
    return harness;
  }

  it("refuses to start a new thread while a reply is still coming", async () => {
    const harness = await booted();
    chatHangs = true;
    await act(async () => {
      void harness.result.current.sendMessage("How many jobs?");
    });
    expect(harness.result.current.streaming).toBe(true);
    const before = harness.result.current.messages;

    const handle = harness.result.current.startNewThread();

    expect(handle).toBeNull();
    expect(harness.result.current.messages).toEqual(before);
    expect(harness.result.current.streaming).toBe(true);

    await act(async () => {
      releaseChat?.();
    });
  });

  it("stops the reply before it asks the sidecar to delete the thread", async () => {
    const harness = await booted();
    chatHangs = true;
    await act(async () => {
      void harness.result.current.sendMessage("How many jobs?");
    });
    expect(harness.result.current.streaming).toBe(true);

    conversationDeleteHangs = true;
    let deleting: Promise<boolean>;
    await act(async () => {
      deleting = harness.result.current.deleteConversation("c-1");
    });

    // The delete is still in flight, and the reply is already stopped: a turn
    // that arrived now would land in a conversation that is about to be gone.
    expect(releaseConversationDelete).not.toBeNull();
    expect(harness.result.current.streaming).toBe(false);

    await act(async () => {
      releaseConversationDelete?.();
      await deleting;
    });
    expect(harness.result.current.conversationId).toBeNull();

    await act(async () => {
      releaseChat?.();
    });
  });

  it("aborts the reply when told to stop it", async () => {
    const harness = await booted();
    chatHangs = true;
    await act(async () => {
      void harness.result.current.sendMessage("How many jobs?");
    });

    await act(async () => {
      harness.result.current.startNewThread({ stop: true });
      releaseChat?.();
    });

    expect(harness.result.current.streaming).toBe(false);
    expect(harness.result.current.messages).toEqual([]);
  });

  it("creates no conversation until the first message", async () => {
    const harness = await threadWithOneTurn();
    expect(conversationCreates).toBe(0);

    await act(async () => {
      harness.result.current.startNewThread();
    });

    expect(conversationCreates).toBe(0);
    expect(harness.result.current.conversationId).toBeNull();
    expect(harness.result.current.messages).toEqual([]);

    chatStream = null;
    await act(async () => {
      await harness.result.current.sendMessage("A new question.");
    });

    expect(harness.result.current.conversationId).toBe("c-2");
    expect(chatBody?.conversation_id).toBeNull();
  });

  it("restores the thread exactly when Undo runs inside the ten seconds", async () => {
    const viewport = document.createElement("div");
    viewport.className = "chat__scroll";
    Object.defineProperty(viewport, "scrollTop", {
      configurable: true,
      writable: true,
      value: 812,
    });
    document.body.append(viewport);

    const harness = await threadWithOneTurn();
    const before = harness.result.current.messages;
    const beforeToolActivity = harness.result.current.toolActivity;
    const beforeOfflineReply = harness.result.current.offlineReplyFor;
    // The undo has to bring something back, not compare two empties.
    expect(beforeToolActivity.length).toBeGreaterThan(0);

    let handle!: ReturnType<typeof harness.result.current.startNewThread>;
    await act(async () => {
      handle = harness.result.current.startNewThread();
    });
    expect(handle).not.toBeNull();

    viewport.scrollTop = 0;
    await act(async () => {
      handle?.undo();
    });

    expect(harness.result.current.messages).toEqual(before);
    expect(harness.result.current.messages.map((message) => message.id)).toEqual(
      before.map((message) => message.id),
    );
    expect(harness.result.current.messages.map((message) => message.parentId)).toEqual(
      before.map((message) => message.parentId),
    );
    expect(harness.result.current.conversationId).toBe("c-9");
    expect(harness.result.current.toolActivity).toEqual(beforeToolActivity);
    expect(harness.result.current.offlineReplyFor).toBe(beforeOfflineReply);
    expect(viewport.scrollTop).toBe(812);
  });

  it("offers a ten-second Undo and stops offering it once a message is sent", async () => {
    const harness = await threadWithOneTurn();

    let handle!: ReturnType<typeof harness.result.current.startNewThread>;
    await act(async () => {
      handle = harness.result.current.startNewThread();
    });

    const undoToast = harness.result.current.toasts.at(-1);
    expect(undoToast?.message).toBe("New thread. Your last one is still saved.");
    expect(undoToast?.action?.label).toBe("Undo");
    expect(undoToast?.durationMs).toBe(10_000);

    chatStream = null;
    await act(async () => {
      await harness.result.current.sendMessage("A new question.");
    });

    expect(harness.result.current.toasts.some((toast) => toast.action?.label === "Undo")).toBe(false);
    expect(harness.result.current.toasts.at(-1)?.message).toBe("New thread started.");

    const messagesAfter = harness.result.current.messages;
    await act(async () => {
      handle?.undo();
    });
    expect(harness.result.current.messages).toBe(messagesAfter);
    expect(harness.result.current.conversationId).toBe("c-2");
  });

  it("keeps a failed tool call's full error in the transcript", async () => {
    const message = "Error: the job service did not respond. ".repeat(12) + "x".repeat(20);
    expect(message).toHaveLength(500);
    chatStream =
      'event: tool\ndata: {"name":"get_jobs","status":"error","preview":"truncated","error":{"code":"mcp_tool_failed","message":"' +
      message +
      '","retryable":true}}\n\n' +
      'event: delta\ndata: {"text":"I could not list the jobs."}\n\n' +
      'event: message\ndata: {"content":"I could not list the jobs."}\n\n';

    const harness = await booted();
    await act(async () => {
      await harness.result.current.sendMessage("How many jobs?");
    });

    // The conversation can carry earlier turns; the streamed reply is the last one.
    const assistant = [...harness.result.current.messages]
      .reverse()
      .find((m) => m.role === "assistant");
    const toolPart = assistant?.parts?.find((part) => part.kind === "tool");
    expect(toolPart).toMatchObject({
      name: "get_jobs",
      status: "error",
      preview: "truncated",
    });
    expect((toolPart as { error?: { message: string } }).error?.message).toBe(message);
  });

  it("leaves the canvas, brief, memory, and connectors where they were", async () => {
    const harness = await threadWithOneTurn();
    await waitFor(() => expect(harness.result.current.connectors.length).toBeGreaterThanOrEqual(0));
    const before = JSON.stringify({
      canvas: harness.result.current.canvas,
      brief: harness.result.current.brief,
      memory: harness.result.current.memory,
      connectors: harness.result.current.connectors,
      settings: harness.result.current.settings,
    });

    await act(async () => {
      harness.result.current.startNewThread();
    });

    const after = JSON.stringify({
      canvas: harness.result.current.canvas,
      brief: harness.result.current.brief,
      memory: harness.result.current.memory,
      connectors: harness.result.current.connectors,
      settings: harness.result.current.settings,
    });
    expect(after).toBe(before);
  });
});

describe("StudioContext follow-up queue (#410)", () => {
  beforeEach(() => {
    localStorage.clear();
    chatBody = null;
    chatAttempts = 0;
    chatStream = null;
    chatFailure = null;
    chatAborts = false;
    canvasFails = false;
    gateChats = true;
    gatedTurns = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => route(input, init)),
    );
  });

  afterEach(() => {
    gateChats = false;
    vi.unstubAllGlobals();
  });

  async function openStudio() {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));
    await waitFor(() => expect(result.current.queue).not.toBeNull());
    return result;
  }

  /** The question the sidecar was actually asked on one gated turn. */
  function turnText(turn: GatedTurn): string {
    const history = (turn.body.messages ?? []) as { content: string }[];
    return history[history.length - 1]?.content ?? "";
  }

  function laneTexts(items: readonly { parts: readonly { type: string; text?: string }[] }[]): string[] {
    return items.map((item) =>
      item.parts.flatMap((part) => (part.type === "text" ? [part.text ?? ""] : [])).join(" "),
    );
  }

  // The adapter mounts on the first effect, so it is present once openStudio
  // resolves; this narrows the nullable context field for the assertions below.
  type StudioResult = Awaited<ReturnType<typeof openStudio>>;
  function lane(
    result: StudioResult,
  ): NonNullable<StudioResult["current"]["queue"]> {
    const queue = result.current.queue;
    if (!queue) {
      throw new Error("queue adapter missing");
    }
    return queue;
  }

  it("holds follow-ups typed during an answer and sends them in order", async () => {
    const result = await openStudio();

    await act(async () => {
      await result.current.sendMessage("first question?");
    });
    await waitFor(() => expect(gatedTurns).toHaveLength(1));
    expect(result.current.streaming).toBe(true);

    await act(async () => {
      await result.current.sendMessage("second question?");
      await result.current.sendMessage("third question?");
    });

    // Never two streams for one conversation: the follow-ups wait in the lane.
    expect(gatedTurns).toHaveLength(1);
    expect(laneTexts(lane(result).items)).toEqual([
      "second question?",
      "third question?",
    ]);

    await act(async () => {
      gatedTurns[0].respond(DEFAULT_CHAT_STREAM);
    });
    await waitFor(() => expect(gatedTurns).toHaveLength(2));
    await act(async () => {
      gatedTurns[1].respond(DEFAULT_CHAT_STREAM);
    });
    await waitFor(() => expect(gatedTurns).toHaveLength(3));
    await act(async () => {
      gatedTurns[2].respond(DEFAULT_CHAT_STREAM);
    });
    await waitFor(() => expect(result.current.streaming).toBe(false));

    expect(gatedTurns.map(turnText)).toEqual([
      "first question?",
      "second question?",
      "third question?",
    ]);
  });

  it("a steered follow-up cuts in, cancelling the live answer exactly once", async () => {
    const result = await openStudio();

    await act(async () => {
      await result.current.sendMessage("long question?");
    });
    await waitFor(() => expect(gatedTurns).toHaveLength(1));

    await act(async () => {
      lane(result).steer(queuedUserMessage("urgent correction"));
    });

    // The live stream aborts and the steer is dispatched at once — a cut-in,
    // not a second stream: exactly one new request was made.
    await waitFor(() => expect(gatedTurns).toHaveLength(2));
    await waitFor(() => expect(gatedTurns[0].aborted).toBe(true));
    expect(gatedTurns[1].aborted).toBe(false);
    expect(chatAttempts).toBe(2);

    await act(async () => {
      gatedTurns[1].respond(DEFAULT_CHAT_STREAM);
    });
    await waitFor(() => expect(result.current.streaming).toBe(false));
    expect(turnText(gatedTurns[1])).toBe("urgent correction");
    // The interrupted question stays in the transcript; only its empty
    // answer is dropped.
    expect(result.current.messages.some((message) => message.content === "long question?")).toBe(true);
  });

  it("a follow-up removed from the lane is never fetched", async () => {
    const result = await openStudio();

    await act(async () => {
      await result.current.sendMessage("running question?");
    });
    await waitFor(() => expect(gatedTurns).toHaveLength(1));
    await act(async () => {
      await result.current.sendMessage("withdrawn question?");
    });
    const [item] = lane(result).items;
    await act(async () => {
      lane(result).remove(item.id);
    });
    expect(lane(result).items).toHaveLength(0);

    await act(async () => {
      gatedTurns[0].respond(DEFAULT_CHAT_STREAM);
    });
    await waitFor(() => expect(result.current.streaming).toBe(false));
    expect(gatedTurns).toHaveLength(1);
    expect(
      result.current.messages.some((message) => message.content === "withdrawn question?"),
    ).toBe(false);
  });

  it("stopping the answer keeps the lane waiting for the next send", async () => {
    const result = await openStudio();

    await act(async () => {
      await result.current.sendMessage("first?");
    });
    await waitFor(() => expect(gatedTurns).toHaveLength(1));
    await act(async () => {
      await result.current.sendMessage("second?");
    });

    await act(async () => {
      result.current.stopStreaming();
    });
    await waitFor(() => expect(result.current.streaming).toBe(false));
    // Stop takes down the turn, not the person's follow-ups (#410): the lane
    // keeps "second?" and waits — nothing fires off behind the stop.
    expect(gatedTurns).toHaveLength(1);
    expect(laneTexts(lane(result).items)).toEqual(["second?"]);

    await act(async () => {
      await result.current.sendMessage("third?");
    });
    // The next send re-arms the lane, and the older follow-up answers first.
    await waitFor(() => expect(gatedTurns).toHaveLength(2));
    expect(turnText(gatedTurns[1])).toBe("second?");
    await act(async () => {
      gatedTurns[1].respond(DEFAULT_CHAT_STREAM);
    });
    await waitFor(() => expect(gatedTurns).toHaveLength(3));
    expect(turnText(gatedTurns[2])).toBe("third?");
    await act(async () => {
      gatedTurns[2].respond(DEFAULT_CHAT_STREAM);
    });
    await waitFor(() => expect(result.current.streaming).toBe(false));
  });
});

describe("StudioContext agent focus", () => {
  beforeEach(() => {
    localStorage.clear();
    chatBody = null;
    chatStream = null;
    chatFailure = null;
    chatAttempts = 0;
    bootCorrupt = false;
    chatAborts = false;
    canvasFails = false;
    canvasRecords = {};
    connectorFetches = 0;
    llmTransportFails = false;
    llmHealthFetches = 0;
    approvalCalls = [];
    headPatches = [];
    renamePatches = [];
    renameFails = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => route(input, init)),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends the selected record as a pointer the sidecar can verify", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    act(() => {
      result.current.focusSubject("outcome", "O-9");
    });
    await act(async () => {
      await result.current.sendMessage("what would have to be true?");
    });

    expect(chatBody?.focus).toEqual({ kind: "outcome", id: "O-9" });
  });

  it("sends no focus when the screen has nothing selected", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    await act(async () => {
      await result.current.sendMessage("what would have to be true?");
    });

    expect(chatBody?.focus ?? null).toBeNull();
  });

  it("does not point at a record the sidecar cannot read", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    act(() => {
      result.current.focusSubject("strategy", "S-1");
    });
    await act(async () => {
      await result.current.sendMessage("what would have to be true?");
    });

    expect(chatBody?.focus ?? null).toBeNull();
  });

  it("opens a detail on the lens that holds its subject, not the panel it named", async () => {
    canvasRecords = {
      jobs: [{ id: "J-1", name: "Reconcile invoices" }],
      steps: [{ id: "S-2", job_id: "J-1", name: "Match each line", order: 2 }],
    };
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.canvasState.data?.steps).toHaveLength(1));

    act(() => {
      result.current.openDetail("landscape", { kind: "step", id: "S-2" });
    });

    // The subject decides the lens: a step lives in the job map (#739).
    expect(result.current.activePanel).toBeNull();
    expect(result.current.detail).toEqual({
      panel: "jobmap",
      subject: { kind: "step", id: "S-2" },
    });
    expect(result.current.focusedSubject).toEqual({ kind: "step", id: "S-2" });
    expect(result.current.focusedJobId).toBe("J-1");
  });

  it("keeps the panel a detail named when its subject names no lens", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    act(() => {
      result.current.openDetail("evidence", { kind: "finding", id: "F-1" });
    });

    // An unwired subject is not guessed at: the panel the action named stands,
    // and no focus is recorded for a kind the lenses do not know.
    expect(result.current.activePanel).toBeNull();
    expect(result.current.detail).toEqual({
      panel: "evidence",
      subject: { kind: "finding", id: "F-1" },
    });
    expect(result.current.focusedSubject).toBeNull();
  });

  it("opens the panel a detail named when it has no subject", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    act(() => {
      result.current.openDetail("catchup");
    });

    expect(result.current.activePanel).toBeNull();
    expect(result.current.detail).toEqual({ panel: "catchup" });
  });

  it("stops pointing at the screen once the person clears the focus", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    act(() => {
      result.current.focusSubject("outcome", "O-9");
    });
    expect(result.current.focusedSubject).toEqual({ kind: "outcome", id: "O-9" });
    // Focusing a record is remembered for the next visit, so clearing must undo it.
    expect(localStorage.getItem("studio.session")).toContain("O-9");

    act(() => {
      result.current.clearFocus();
    });

    expect(result.current.focusedSubject).toBeNull();
    expect(localStorage.getItem("studio.session")).toBeNull();

    await act(async () => {
      await result.current.sendMessage("what would have to be true?");
    });

    expect(chatBody?.focus ?? null).toBeNull();
  });

  it("names the focused record with the words the snapshot holds", async () => {
    canvasRecords = {
      outcomes: [{ id: "O-9", statement: "Reduce the time to reconcile a failed payment" }],
    };
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    act(() => {
      result.current.focusSubject("outcome", "O-9");
    });

    await waitFor(() =>
      expect(result.current.focusedSubjectLabel).toBe(
        "Reduce the time to reconcile a failed payment",
      ),
    );
  });

  it("names nothing for a selection this snapshot does not hold", async () => {
    canvasRecords = {
      outcomes: [{ id: "O-9", statement: "An outcome that is still on the board" }],
    };
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    act(() => {
      result.current.focusSubject("outcome", "deleted-yesterday");
    });

    // The pointer still travels — the sidecar answers nothing it cannot read —
    // but the composer has no words to claim, so no chip may appear.
    expect(result.current.focusedSubject).toEqual({ kind: "outcome", id: "deleted-yesterday" });
    expect(result.current.focusedSubjectLabel).toBeNull();
  });
});

describe("Studio render budget (#502)", () => {
  // The boot fires a health probe, a canvas read, and a connector list, and
  // their answers land whenever the microtask queue feels like it. A scenario
  // that started before they did would be counting that race, not the
  // interaction, so the stub below tracks how many calls are still open.
  let inFlight = 0;

  beforeEach(() => {
    localStorage.clear();
    chatBody = null;
    chatStream = null;
    chatFailure = null;
    chatAborts = false;
    canvasFails = false;
    canvasRecords = {};
    bootCorrupt = false;
    llmUnhealthy = false;
    cancelCalls = [];
    inFlight = 0;
    resetCounts();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      inFlight += 1;
      try {
        return await route(input, init);
      } finally {
        inFlight -= 1;
      }
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function countedStudio(): Promise<StudioContextValue> {
    let studio: StudioContextValue | null = null;
    render(<CountedStudio onStudio={(value) => { studio = value; }} />);
    await waitFor(() => expect(studio).not.toBeNull());
    // Let the boot's own answers arrive and commit before the count starts: a
    // budget measures one interaction, and nothing else.
    await act(async () => {
      for (let tick = 0; tick < 10; tick += 1) {
        await new Promise((settleTick) => { setTimeout(settleTick, 0); });
      }
    });
    expect(inFlight, "the boot never went quiet").toBe(0);
    resetCounts();
    return studio as unknown as StudioContextValue;
  }

  it("counts each of the four pinned surfaces while a reply streams", async () => {
    chatStream = streamOfDeltas(40);
    const studio = await countedStudio();

    await act(async () => {
      await studio.sendMessage("hello");
    });

    expect(Object.keys(getCounts()).sort()).toEqual([
      "banners",
      "composer",
      "landscape",
      "rail",
    ]);
  });

  // Baseline measured on 2026-11-05 at commit c403ba17: the commits each pinned
  // surface makes for one interaction, counted from a boot that has gone quiet.
  // Exact on purpose — the state splits (#503, #504, #505) may only lower a
  // number here, and a rise has to be argued with, surface by surface.
  //
  // What they say: a keystroke renders the composer twice and nothing else; a
  // streamed reply renders the composer five times and the rest of the screen
  // twice; one health flip reaches every surface, and turns a single boolean
  // into five renders of the banner area. The composer's health number stays
  // 1: the local-AI status pill mounts its Radix Popover.Root on the first
  // open and keeps it mounted after that, so a health flip still commits the
  // composer once while the pill has never been opened.
  const STREAM_BUDGET = { banners: 2, composer: 5, landscape: 2, rail: 2 };
  const TYPING_BUDGET = { banners: 0, composer: 40, landscape: 0, rail: 0 };
  // An unhealthy model raises no banner (#507), so a health poll no longer
  // repaints the banner surface; the 5 it used to record were that strip.
  const HEALTH_BUDGET = { banners: 1, composer: 1, landscape: 1, rail: 1 };

  it("streams forty deltas within its budget", async () => {
    chatStream = streamOfDeltas(40);
    const studio = await countedStudio();

    await act(async () => {
      await studio.sendMessage("hello");
    });

    expectRenderBudget(STREAM_BUDGET);
  });

  it("batches a chunked reply into a frame's worth of renders, not one per delta", async () => {
    // The network delivers one event per macrotask. Forty deltas that each
    // published their own render would land as roughly forty renders of every
    // surface; batching to one frame brings the transcript-only surfaces back
    // to their quiet baseline.
    chatChunked = true;
    chatStream = streamOfDeltas(40);
    const studio = await countedStudio();

    await act(async () => {
      await studio.sendMessage("hello");
    });

    const counts = getCounts();
    expect(counts.landscape ?? 0, "the landscape rendered per delta").toBeLessThanOrEqual(3);
    expect(counts.rail ?? 0, "the rail rendered per delta").toBeLessThanOrEqual(3);
    expect(counts.banners ?? 0, "the banners rendered per delta").toBeLessThanOrEqual(3);
    chatChunked = false;
  });

  it("renders the streamed prose exactly as the deltas arrived", async () => {
    // A turn held open on the wire, then released with forty deltas and the
    // frame that closes it: the accumulated text must be every delta, in order,
    // even though the frames batched them.
    gateChats = true;
    gatedTurns = [];
    const live: { current: StudioContextValue | null } = { current: null };
    render(<CountedStudio onStudio={(value) => { live.current = value; }} />);
    await waitFor(() => expect(live.current).not.toBeNull());

    await act(async () => {
      await live.current!.sendMessage("hello");
    });
    await waitFor(() => expect(gatedTurns).toHaveLength(1));

    await act(async () => {
      gatedTurns[0].respond(streamOfProse(40));
    });

    const expected = Array.from({ length: 40 }, (_unused, index) => `w${index} `).join("");
    await waitFor(() => expect(live.current!.messages.at(-1)?.content).toBe(expected));
    gateChats = false;
    gatedTurns = [];
  });

  it("keeps the settled messages identical while the reply streams", async () => {
    // The assistant message is replaced on every flush; every message before it
    // keeps its identity, so a reader of the settled transcript is not asked to
    // render again.
    const live: { current: StudioContextValue | null } = { current: null };
    render(<CountedStudio onStudio={(value) => { live.current = value; }} />);
    await waitFor(() => expect(live.current).not.toBeNull());
    const settled = live.current!.messages.slice();

    await act(async () => {
      await live.current!.sendMessage("hello");
    });

    settled.forEach((message, index) => {
      expect(live.current!.messages[index]).toBe(message);
    });
  });

  it("keeps the text that arrived before a cancel, and drops only the placeholder", async () => {
    // A stop mid-reply: the deltas already received are flushed before the
    // empty placeholder is removed, so the person keeps what they had read.
    gateChats = true;
    gatedTurns = [];
    const live: { current: StudioContextValue | null } = { current: null };
    render(<CountedStudio onStudio={(value) => { live.current = value; }} />);
    await waitFor(() => expect(live.current).not.toBeNull());

    await act(async () => {
      await live.current!.sendMessage("hello");
    });
    await waitFor(() => expect(gatedTurns).toHaveLength(1));

    await act(async () => {
      gatedTurns[0].emit('event: delta\ndata: {"text":"half an "}\n\nevent: delta\ndata: {"text":"answer"}\n\n');
    });

    await act(async () => {
      live.current!.stopStreaming();
    });
    await waitFor(() => expect(live.current!.streaming).toBe(false));

    expect(live.current!.messages.at(-1)?.content).toBe("half an answer");
    expect(cancelCalls).toEqual([
      `/api/chat/streams/${encodeURIComponent(String(gatedTurns[0].body.assistant_id))}/cancel`,
    ]);
    gateChats = false;
    gatedTurns = [];
  });

  it("lands a mid-stream approval after the prose that preceded it", async () => {
    // Batching prose must not reorder a surface: a tool row that arrives
    // between two deltas stays between them, not above or below the flush.
    gateChats = true;
    gatedTurns = [];
    const live: { current: StudioContextValue | null } = { current: null };
    render(<CountedStudio onStudio={(value) => { live.current = value; }} />);
    await waitFor(() => expect(live.current).not.toBeNull());

    await act(async () => {
      await live.current!.sendMessage("add a job");
    });
    await waitFor(() => expect(gatedTurns).toHaveLength(1));

    await act(async () => {
      gatedTurns[0].respond(
        'event: delta\ndata: {"text":"Let me add "}\n\n' +
          'event: approval\ndata: {"id":"apv_9","tool_call_id":"call-9","name":"add_job","prompt":"Allow the assistant to add job?"}\n\n' +
          'event: delta\ndata: {"text":"it now."}\n\n' +
          'event: message\ndata: {"content":"Let me add it now."}\n\n',
      );
    });
    await waitFor(() => expect(live.current!.streaming).toBe(false));

    const parts = live.current!.messages.at(-1)?.parts ?? [];
    const kinds = parts.map((part) => part.kind);
    const approvalAt = kinds.indexOf("tool");
    const lastTextAt = kinds.lastIndexOf("text");
    expect(approvalAt).toBeGreaterThan(-1);
    expect(approvalAt).toBeLessThan(lastTextAt);
    gateChats = false;
    gatedTurns = [];
  });

  it("takes twenty keystrokes within its budget", async () => {
    await countedStudio();
    const input = screen.getByRole("textbox", { name: "Message the studio" });

    await act(async () => {
      typeIntoComposer(input as HTMLTextAreaElement, 20);
    });

    expectRenderBudget(TYPING_BUDGET);
  });

  it("answers one health poll turning unhealthy within its budget", async () => {
    await countedStudio();
    llmUnhealthy = true;

    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expectRenderBudget(HEALTH_BUDGET);
  });
});

describe("StudioContext when the browser is out of space", () => {
  beforeEach(() => {
    localStorage.clear();
    chatBody = null;
    chatStream = null;
    chatFailure = null;
    chatAttempts = 0;
    chatAborts = false;
    canvasFails = false;
    bootCorrupt = false;
    connectorFetches = 0;
    llmTransportFails = false;
    llmHealthFetches = 0;
    approvalCalls = [];
    headPatches = [];
    memoryWriteFails = false;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => route(input, init)));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reports a full disk once, pauses writes, and keeps the export path open", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    // The origin is out of space: every IndexedDB write is refused the way a
    // browser refuses one. The first failure must pause the rest.
    const quota = new Error("The quota has been exceeded.");
    quota.name = "QuotaExceededError";
    const put = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => {
      throw quota;
    });
    // No sidecar answers this write, so it falls to the browser's own store —
    // which is where the quota failure happens.
    memoryWriteFails = true;

    try {
      await act(async () => {
        await result.current.addObservation({ category: "career", text: "Owns activation." });
      });

      expect(result.current.storageFull).toBe(true);
      const messages = result.current.toasts.map((toast) => toast.message);
      const full = messages.find((message) => /out of space/i.test(message));
      expect(full).toBeDefined();
      expect(full).toMatch(/existing work is safe/i);
      // Nothing suggests clearing data to make room.
      expect(full).not.toMatch(/clear|delete|remove/i);

      // The pause holds: a second write is rejected without touching the store.
      expect(put).toHaveBeenCalledTimes(1);
      await act(async () => {
        await result.current.addObservation({ category: "career", text: "Another." });
      });
      expect(put).toHaveBeenCalledTimes(1);
    } finally {
      memoryWriteFails = false;
      put.mockRestore();
    }
  });
});


describe("StudioContext rename conversation (#642)", () => {
  beforeEach(() => {
    localStorage.clear();
    chatBody = null;
    chatStream = null;
    chatFailure = null;
    chatAttempts = 0;
    chatAborts = false;
    canvasFails = false;
    bootCorrupt = false;
    connectorFetches = 0;
    llmTransportFails = false;
    llmHealthFetches = 0;
    approvalCalls = [];
    headPatches = [];
    renamePatches = [];
    renameFails = false;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => route(input, init)));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function booted() {
    const harness = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(harness.result.current.conversations).toHaveLength(2));
    return harness;
  }

  it("renames a thread and re-reads the history", async () => {
    const { result } = await booted();

    await act(async () => {
      await result.current.renameConversation("c-1", "Renamed thread");
    });

    expect(renamePatches).toEqual([{ url: "/api/conversations/c-1", title: "Renamed thread" }]);
    // The list is re-read from the store, not patched by hand.
    expect(result.current.conversations).toHaveLength(2);
  });

  it("reports a failed rename and leaves the history as it was", async () => {
    const { result } = await booted();
    renameFails = true;
    const before = result.current.conversations;

    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.renameConversation("c-1", "Renamed thread");
    });

    expect(ok).toBe(false);
    expect(result.current.conversations).toEqual(before);
    expect(result.current.toasts.map((toast) => toast.message)).toContain(
      "I couldn't rename that conversation.",
    );
  });
});

describe("legacy model-key migration", () => {
  beforeEach(() => {
    localStorage.removeItem(SETTINGS_KEY);
    modelKeySaveFails = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => route(input, init)),
    );
  });

  afterEach(() => {
    modelKeySaveFails = false;
    vi.unstubAllGlobals();
  });

  it("keeps the browser copy when the sidecar refuses the key, then retries", async () => {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({
        base_url: "http://localhost:8001/v1",
        api_key: "sk-legacy-DO-NOT-LOSE",
        model_name: "local-tools-model",
      }),
    );

    const { result } = renderHook(() => useStudio(), { wrapper: StudioProvider });

    // The sidecar is unreachable or its store is unwritable: the key is not
    // saved, so it must not be deleted from the browser either.
    await waitFor(() => expect(result.current.migrationError).not.toBeNull());
    expect(localStorage.getItem(SETTINGS_KEY)).toContain("sk-legacy-DO-NOT-LOSE");

    // The sidecar comes back; the retry saves the key and only then drops it.
    modelKeySaveFails = false;
    await act(async () => {
      await result.current.retryLegacyMigration();
    });

    expect(result.current.migrationError).toBeNull();
    expect(localStorage.getItem(SETTINGS_KEY)).not.toContain("sk-legacy-DO-NOT-LOSE");
  });
});

describe("conversation switching race guard", () => {
  beforeEach(() => {
    localStorage.clear();
    activeConversationPreference = null;
    window.history.replaceState({}, "", "/");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    window.history.replaceState({}, "", "/");
  });

  it("discards a stale conversation load when a newer switch resolves first or fails", async () => {
    let resolveFirst!: (value: Response) => void;
    let resolveSecond!: (value: Response) => void;
    let rejectThird!: (reason?: unknown) => void;

    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === "/api/conversations/c-slow-a/tree") {
          return new Promise<Response>((resolve) => {
            resolveFirst = resolve;
          });
        }
        if (url === "/api/conversations/c-fast-b/tree") {
          return new Promise<Response>((resolve) => {
            resolveSecond = resolve;
          });
        }
        if (url === "/api/conversations/c-fail-c/tree") {
          return new Promise<Response>((_resolve, reject) => {
            rejectThird = reject;
          });
        }
        return route(input, init);
      }),
    );

    const { result } = renderHook(() => useStudio(), { wrapper: StudioProvider });
    await waitFor(() => expect(result.current.conversations).toHaveLength(2));

    let slowPromise!: Promise<void>;
    let fastPromise!: Promise<void>;
    await act(async () => {
      slowPromise = result.current.openConversation("c-slow-a");
      fastPromise = result.current.openConversation("c-fast-b");
    });

    // Latest switch (c-fast-b) resolves first.
    await act(async () => {
      resolveSecond(
        json({
          conversation: { ...CONVERSATION, id: "c-fast-b", title: "Fast B" },
          messages: [
            {
              id: "tb-1",
              parent_id: null,
              role: "user",
              content: "Fast B message",
              created_at: "2026-10-22T10:01:00+00:00",
            },
          ],
          head_id: "tb-1",
        }),
      );
      await fastPromise;
    });

    expect(result.current.conversationId).toBe("c-fast-b");
    expect(result.current.messages.map((m) => m.content)).toEqual(["Fast B message"]);
    expect(window.location.pathname).toBe("/t/c-fast-b");

    // Earlier stale switch (c-slow-a) resolves afterwards and must be ignored.
    await act(async () => {
      resolveFirst(
        json({
          conversation: { ...CONVERSATION, id: "c-slow-a", title: "Slow A" },
          messages: [
            {
              id: "ta-1",
              parent_id: null,
              role: "user",
              content: "Stale A message",
              created_at: "2026-10-22T10:00:00+00:00",
            },
          ],
          head_id: "ta-1",
        }),
      );
      await slowPromise;
    });

    expect(result.current.conversationId).toBe("c-fast-b");
    expect(result.current.messages.map((m) => m.content)).toEqual(["Fast B message"]);
    expect(window.location.pathname).toBe("/t/c-fast-b");

    // Even if a newer request fails, an even older pending request must still be ignored.
    let staleBeforeFail!: Promise<void>;
    let failingLatest!: Promise<void>;
    await act(async () => {
      staleBeforeFail = result.current.openConversation("c-slow-a");
      failingLatest = result.current.openConversation("c-fail-c");
    });

    await act(async () => {
      rejectThird(new Error("network failed"));
      await failingLatest.catch(() => undefined);
    });

    await act(async () => {
      resolveFirst(
        json({
          conversation: { ...CONVERSATION, id: "c-slow-a", title: "Slow A" },
          messages: [
            {
              id: "ta-2",
              parent_id: null,
              role: "user",
              content: "Should still stay discarded",
              created_at: "2026-10-22T10:02:00+00:00",
            },
          ],
          head_id: "ta-2",
        }),
      );
      await staleBeforeFail;
    });

    expect(result.current.conversationId).toBe("c-fast-b");
    expect(result.current.messages.map((m) => m.content)).toEqual(["Fast B message"]);
    expect(window.location.pathname).toBe("/t/c-fast-b");
  });

  it("restores the historical thread transcript on popstate without pushing duplicate history", async () => {
    window.history.replaceState({}, "", "/");
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === "/api/conversations/c-a/tree") {
          return Promise.resolve(
            json({
              conversation: { ...CONVERSATION, id: "c-a", title: "Thread A" },
              messages: [
                {
                  id: "ta-1",
                  parent_id: null,
                  role: "user",
                  content: "Transcript A",
                  created_at: "2026-10-22T10:00:00+00:00",
                },
              ],
              head_id: "ta-1",
            }),
          );
        }
        if (url === "/api/conversations/c-b/tree") {
          return Promise.resolve(
            json({
              conversation: { ...CONVERSATION, id: "c-b", title: "Thread B" },
              messages: [
                {
                  id: "tb-1",
                  parent_id: null,
                  role: "user",
                  content: "Transcript B",
                  created_at: "2026-10-22T10:01:00+00:00",
                },
              ],
              head_id: "tb-1",
            }),
          );
        }
        return route(input, init);
      }),
    );

    const { result } = renderHook(() => useStudio(), { wrapper: StudioProvider });
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    await act(async () => {
      await result.current.openConversation("c-a");
    });
    expect(result.current.conversationId).toBe("c-a");
    expect(result.current.messages.map((m) => m.content)).toEqual(["Transcript A"]);
    expect(window.location.pathname).toBe("/t/c-a");

    await act(async () => {
      await result.current.openConversation("c-b");
    });
    expect(result.current.conversationId).toBe("c-b");
    expect(result.current.messages.map((m) => m.content)).toEqual(["Transcript B"]);
    expect(window.location.pathname).toBe("/t/c-b");

    const pushSpy = vi.spyOn(window.history, "pushState");
    try {
      act(() => {
        window.history.replaceState({}, "", "/t/c-a");
        window.dispatchEvent(new PopStateEvent("popstate"));
      });

      await waitFor(() => {
        expect(result.current.conversationId).toBe("c-a");
        expect(result.current.messages.map((m) => m.content)).toEqual(["Transcript A"]);
      });
      expect(pushSpy).not.toHaveBeenCalled();
    } finally {
      pushSpy.mockRestore();
      window.history.replaceState({}, "", "/");
    }
  });

  it("ignores a slow popstate transcript load superseded by forward traversal", async () => {
    window.history.replaceState({}, "", "/");
    let resolveSlowA!: (value: Response) => void;
    let aFetchCount = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === "/api/conversations/c-a/tree") {
          aFetchCount += 1;
          if (aFetchCount === 1) {
            return Promise.resolve(
              json({
                conversation: { ...CONVERSATION, id: "c-a", title: "Thread A" },
                messages: [
                  {
                    id: "ta-1",
                    parent_id: null,
                    role: "user",
                    content: "Transcript A",
                    created_at: "2026-10-22T10:00:00+00:00",
                  },
                ],
                head_id: "ta-1",
              }),
            );
          }
          return new Promise<Response>((resolve) => {
            resolveSlowA = resolve;
          });
        }
        if (url === "/api/conversations/c-b/tree") {
          return Promise.resolve(
            json({
              conversation: { ...CONVERSATION, id: "c-b", title: "Thread B" },
              messages: [
                {
                  id: "tb-1",
                  parent_id: null,
                  role: "user",
                  content: "Transcript B",
                  created_at: "2026-10-22T10:01:00+00:00",
                },
              ],
              head_id: "tb-1",
            }),
          );
        }
        return route(input, init);
      }),
    );

    const { result } = renderHook(() => useStudio(), { wrapper: StudioProvider });
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    await act(async () => {
      await result.current.openConversation("c-a");
      await result.current.openConversation("c-b");
    });
    expect(result.current.conversationId).toBe("c-b");
    expect(result.current.messages.map((m) => m.content)).toEqual(["Transcript B"]);

    // Back to A (slow fetch starts), then immediately Forward back to B before A resolves.
    act(() => {
      window.history.replaceState({}, "", "/t/c-a");
      window.dispatchEvent(new PopStateEvent("popstate"));
      window.history.replaceState({}, "", "/t/c-b");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });

    await act(async () => {
      resolveSlowA(
        json({
          conversation: { ...CONVERSATION, id: "c-a", title: "Thread A" },
          messages: [
            {
              id: "ta-stale",
              parent_id: null,
              role: "user",
              content: "Stale Transcript A",
              created_at: "2026-10-22T10:00:00+00:00",
            },
          ],
          head_id: "ta-stale",
        }),
      );
      await Promise.resolve();
    });

    expect(result.current.conversationId).toBe("c-b");
    expect(result.current.messages.map((m) => m.content)).toEqual(["Transcript B"]);
    window.history.replaceState({}, "", "/");
  });

  it("ignores a stale conversation load when its feedback fetch finishes after another thread opens", async () => {
    window.history.replaceState({}, "", "/");
    let resolveFeedbackA!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/conversations/c-a/tree") {
          return json({
            conversation: { ...CONVERSATION, id: "c-a", title: "Thread A" },
            messages: [
              {
                id: "ta-1",
                parent_id: null,
                role: "user",
                content: "Transcript A",
                created_at: "2026-10-22T10:00:00+00:00",
              },
            ],
            head_id: "ta-1",
          });
        }
        if (url === "/api/conversations/c-a/feedback") {
          return new Promise<Response>((resolve) => {
            resolveFeedbackA = resolve;
          });
        }
        if (url === "/api/conversations/c-b/tree") {
          return json({
            conversation: { ...CONVERSATION, id: "c-b", title: "Thread B" },
            messages: [
              {
                id: "tb-1",
                parent_id: null,
                role: "user",
                content: "Transcript B",
                created_at: "2026-10-22T10:01:00+00:00",
              },
            ],
            head_id: "tb-1",
          });
        }
        if (url === "/api/conversations/c-b/feedback") {
          return json({ feedback: [] });
        }
        return route(input, init);
      }),
    );

    const { result } = renderHook(() => useStudio(), { wrapper: StudioProvider });
    await waitFor(() => expect(result.current.conversationId).toBe("c-1"));

    let openA!: Promise<void>;
    act(() => {
      openA = result.current.openConversation("c-a");
    });
    await waitFor(() => expect(resolveFeedbackA).toBeTypeOf("function"));

    await act(async () => {
      await result.current.openConversation("c-b");
    });
    expect(result.current.conversationId).toBe("c-b");
    expect(result.current.messages.map((m) => m.content)).toEqual(["Transcript B"]);

    await act(async () => {
      resolveFeedbackA(json({ feedback: [] }));
      await openA;
    });
    expect(result.current.conversationId).toBe("c-b");
    expect(result.current.messages.map((m) => m.content)).toEqual(["Transcript B"]);
    window.history.replaceState({}, "", "/");
  });
});

describe("turnsToMessages restores a reply's rating", () => {
  it("attaches the stored verdict to the message it belongs to", () => {
    const nodes = [
      { id: "m-1", parent_id: null, role: "user", content: "hi", created_at: "2026-01-01T00:00:00Z" },
      { id: "m-2", parent_id: "m-1", role: "assistant", content: "hello", created_at: "2026-01-01T00:00:01Z" },
    ];
    const ratings = new Map<string, "positive" | "negative">([["m-2", "positive"]]);

    const messages = turnsToMessages(nodes, "m-2", ratings);
    expect(messages.map((message) => message.rating)).toEqual([undefined, "positive"]);
  });

  it("leaves every reply unrated when nothing was stored", () => {
    const nodes = [
      { id: "m-1", parent_id: null, role: "user", content: "hi", created_at: "2026-01-01T00:00:00Z" },
      { id: "m-2", parent_id: "m-1", role: "assistant", content: "hello", created_at: "2026-01-01T00:00:01Z" },
    ];
    const messages = turnsToMessages(nodes, "m-2");
    expect(messages.every((message) => message.rating === undefined)).toBe(true);
  });
});

describe("StudioContext scoring", () => {
  beforeEach(() => {
    bootCorrupt = false;
    localStorage.clear();
    chatBody = null;
    chatStream = null;
    chatFailure = null;
    chatAttempts = 0;
    chatAborts = false;
    canvasFails = false;
    connectorFetches = 0;
    llmTransportFails = false;
    llmHealthFetches = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => route(input, init)),
    );
    scoreCalls = [];
    approvalCalls = [];
    headPatches = [];
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("scores one outcome through the shared batch endpoint", async () => {
    const { result } = renderHook(() => useStudio(), { wrapper: StudioProvider });
    await waitFor(() => expect(result.current.canvas).not.toBeNull());

    let item: Awaited<ReturnType<typeof result.current.scoreOutcome>> | undefined;
    await act(async () => {
      item = await result.current.scoreOutcome({
        outcome_id: "O-101",
        importance: 9,
        satisfaction: 3,
      });
    });

    expect(item?.ok).toBe(true);
    // One item per call: the same endpoint the CLI's `odi score` writes through.
    expect(scoreCalls).toEqual([
      [{ outcome_id: "O-101", importance: 9, satisfaction: 3 }],
    ]);
  });

  it("carries a null pair so an unscored outcome can be restored", async () => {
    const { result } = renderHook(() => useStudio(), { wrapper: StudioProvider });
    await waitFor(() => expect(result.current.canvas).not.toBeNull());

    await act(async () => {
      await result.current.scoreOutcome({
        outcome_id: "O-101",
        importance: null,
        satisfaction: null,
      });
    });

    expect(scoreCalls).toEqual([[{ outcome_id: "O-101", importance: null, satisfaction: null }]]);
  });
});

describe("writeReceipt (#519)", () => {
  afterEach(() => {
    setDataPort("sidecar");
  });

  it("repeats the session-only warning on an acknowledged write", () => {
    expect(writeReceipt({ id: "j-1" }, "Job created: X", true)).toBe(
      "Job created: X (This session only — export before closing.)",
    );
  });

  it("repeats the session-only warning on a pending write", () => {
    expect(writeReceipt({ pending: true }, "Job created: X", true)).toBe(
      "Saved on this device · will sync (This session only — export before closing.)",
    );
  });

  it("leaves receipts unchanged when the store is durable", () => {
    expect(writeReceipt({ id: "j-1" }, "Job created: X")).toBe("Job created: X");
    expect(writeReceipt({ pending: true }, "Job created: X")).toBe(
      "Saved on this device · will sync",
    );
  });

  it("names the local store when the local data port saved the write", () => {
    setDataPort("local");
    expect(writeReceipt({ id: "j-1" }, "Job created: X")).toBe(
      "Job created: X · saved on this device",
    );
    expect(writeReceipt({ id: "j-1" }, `Job created: X. ${LOCAL_BOARD_NOTE}`)).toBe(
      "Job created: X. Saved on this device.",
    );
    expect(writeReceipt({ id: "j-1" }, "Job created: X", true)).toBe(
      "Job created: X · saved on this device (This session only — export before closing.)",
    );
    expect(writeReceipt({ pending: true }, "Job created: X")).toBe(
      "Job created: X · saved on this device",
    );
    const sidecarWrite = recordWriteDestination({ id: "j-sidecar" }, "sidecar");
    expect(writeReceipt(sidecarWrite, "Job created: X")).toBe("Job created: X");
  });
});

describe("StudioContext when the board is kept in this browser", () => {
  /**
   * The board reports where it lives through `source`. The local BFF answers
   * "browser"; the sidecar answers "mcp", or "local" for its own repository. A
   * receipt that just says "saved" promises a server that isn't there, so the
   * browser-kept case must name the store — and every other case must keep its
   * old, truthful copy.
   */
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith("/api/canvas")) {
          return json({ jobs: [], steps: [], outcomes: [], source: "browser" });
        }
        return route(input, init);
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("tells the visitor which store kept their write", async () => {
    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.canvas).not.toBeNull());
    expect(result.current.boardStoredLocally).toBe(true);

    let jobId = "";
    await act(async () => {
      jobId =
        (await result.current.createJob({
          name: "Get a service from commit to production",
        })) ?? "";
    });
    await act(async () => {
      await result.current.addOutcome({
        job_id: jobId,
        statement: "Minimize the time from merge to production",
        importance: 9,
        satisfaction: 3,
      });
    });

    const receipts = result.current.toasts.map((toast) => toast.message).join("\n");
    // "Saved" is not enough on a deployment with no server: a person who later
    // opens the studio on another machine needs to know the board they wrote is
    // the one they are standing at.
    expect(receipts).toContain("Job created: Get a service from commit to production");
    expect(receipts).toContain(LOCAL_BOARD_NOTE);
    expect((receipts.match(/Saved in this browser\./g) ?? []).length).toBe(2);
  });
});

describe("StudioContext starter canvases (#1393)", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("loads the labelled starter canvas into Studio state and preserves it across refresh when store is empty", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith("/api/canvas")) {
          return json({
            jobs: [],
            steps: [],
            outcomes: [],
            evidence: [],
            source: "browser",
            provenance: { kind: "empty", reason: "local_store_empty", generated_at: "2027-01-01T00:00:00.000Z" },
          });
        }
        return route(input, init);
      }),
    );

    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.canvas).not.toBeNull());
    expect(result.current.canvas?.jobs).toEqual([]);

    act(() => {
      result.current.saveBrief({
        product_name: "Hourly expert",
        target_user: "New rep",
        job_statement: "Turn an ordinary worker into an expert with AI.",
        core_problem: "Credentials are the bottleneck",
        job_id: "REF-yc-rfs-hourly-expert-JOB",
        starter_reference: {
          id: "REF-yc-rfs-hourly-expert",
          title: "The $15-an-Hour Expert",
          source_label: "YC Requests for Startups",
          source_url: "https://www.ycombinator.com/rfs",
          batch: "Winter 2027",
        },
      });
    });

    expect(result.current.canvas?.source).toBe("seed");
    expect(result.current.canvas?.provenance?.reason).toBe("starter_reference");
    expect(isSimulatedCanvas(result.current.canvas)).toBe(true);
    expect(result.current.canvas?.jobs).toHaveLength(1);
    expect(result.current.canvas?.jobs[0].id).toBe("REF-yc-rfs-hourly-expert-JOB");
    expect(result.current.canvas?.steps).toHaveLength(8);
    expect(result.current.canvas?.outcomes).toHaveLength(6);
    expect(result.current.canvas?.evidence).toHaveLength(3);

    await act(async () => {
      await result.current.refreshCanvas();
    });
    expect(result.current.canvas?.jobs[0].id).toBe("REF-yc-rfs-hourly-expert-JOB");
    expect(isSimulatedCanvas(result.current.canvas)).toBe(true);

    // Removing starter records and clearing starter_reference restores the store canvas without errors.
    await act(async () => {
      await result.current.deleteJob("REF-yc-rfs-hourly-expert-JOB");
    });
    expect(result.current.canvas?.jobs).toEqual([]);

    await act(async () => {
      result.current.saveBrief({
        product_name: "My product",
        target_user: "User",
        job_statement: "My job",
        core_problem: "My problem",
        starter_reference: undefined,
      });
    });
    await waitFor(() => expect(result.current.canvas?.source).toBe("browser"));
    expect(result.current.toasts.some((t) => t.kind === "error")).toBe(false);
  });

  it("never overwrites a live canvas that already holds user-created jobs", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith("/api/canvas")) {
          return json({
            jobs: [{ id: "JOB-USER-1", name: "My real job" }],
            steps: [],
            outcomes: [],
            evidence: [],
            source: "mcp",
            provenance: { kind: "live", reason: "mcp", generated_at: "2027-01-01T00:00:00.000Z" },
          });
        }
        return route(input, init);
      }),
    );

    const { result } = renderHook(() => useStudio(), { wrapper: StudioProvider });
    await waitFor(() => expect(result.current.canvas?.jobs).toHaveLength(1));
    expect(result.current.canvas?.jobs[0].id).toBe("JOB-USER-1");

    act(() => {
      result.current.saveBrief({
        product_name: "Hourly expert",
        target_user: "New rep",
        job_statement: "Turn an ordinary worker into an expert with AI.",
        core_problem: "Credentials are the bottleneck",
        starter_reference: {
          id: "REF-yc-rfs-hourly-expert",
          title: "The $15-an-Hour Expert",
          source_label: "YC Requests for Startups",
          source_url: "https://www.ycombinator.com/rfs",
          batch: "Winter 2027",
        },
      });
    });

    expect(result.current.canvas?.jobs).toHaveLength(1);
    expect(result.current.canvas?.jobs[0].id).toBe("JOB-USER-1");
    expect(isSimulatedCanvas(result.current.canvas)).toBe(false);

    await act(async () => {
      await result.current.refreshCanvas();
    });
    expect(result.current.canvas?.jobs[0].id).toBe("JOB-USER-1");
    expect(isSimulatedCanvas(result.current.canvas)).toBe(false);
  });

  it("handles starter record mutations locally in state and localStorage while preserving seed provenance", async () => {
    const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/canvas")) {
        return json({
          jobs: [],
          steps: [],
          outcomes: [],
          evidence: [],
          source: "browser",
          provenance: { kind: "empty", reason: "local_store_empty", generated_at: "2027-01-01T00:00:00.000Z" },
        });
      }
      return route(input, init);
    });
    vi.stubGlobal("fetch", fetchSpy);

    const { result } = renderHook(
      () => {
        const studio = useStudio();
        const toasts = useToasts();
        return { ...studio, toasts };
      },
      { wrapper: StudioProvider },
    );
    await waitFor(() => expect(result.current.canvas).not.toBeNull());

    act(() => {
      result.current.saveBrief({
        product_name: "Hourly expert",
        target_user: "New rep",
        job_statement: "Turn an ordinary worker into an expert with AI.",
        core_problem: "Credentials are the bottleneck",
        job_id: "REF-yc-rfs-hourly-expert-JOB",
        starter_reference: {
          id: "REF-yc-rfs-hourly-expert",
          title: "The $15-an-Hour Expert",
          source_label: "YC Requests for Startups",
          source_url: "https://www.ycombinator.com/rfs",
          batch: "Winter 2027",
        },
      });
    });

    const starterJobId = result.current.canvas!.jobs[0].id;
    const starterStepId = result.current.canvas!.steps[0].id!;
    const starterOutcomeId = result.current.canvas!.outcomes[0].id!;
    const starterEvidenceId = result.current.canvas!.evidence![0].id;

    fetchSpy.mockClear();

    await act(async () => {
      await result.current.updateJob(starterJobId, { name: "Edited starter job" });
      await result.current.updateStep(starterStepId, { name: "Edited starter step", order: 2 });
      await result.current.addStep({ job_id: starterJobId, name: "Added starter step", order: 9 });
      await result.current.addOutcome({
        job_id: starterJobId,
        statement: "Minimize the time to onboard when urgent",
        importance: 9,
        satisfaction: 3,
      });
      await result.current.updateOutcome(starterOutcomeId, {
        statement: "Updated starter outcome",
        importance: 8,
        satisfaction: 4,
      });
      await result.current.scoreOutcome({
        outcome_id: starterOutcomeId,
        importance: 7,
        satisfaction: 2,
      });
      await result.current.promoteEvidence(starterEvidenceId, {
        target: "outcome",
        job_id: starterJobId,
        statement: "Promoted starter evidence",
        importance: 8,
        satisfaction: 4,
      });
    });

    expect(result.current.canvas?.jobs[0].name).toBe("Edited starter job");
    expect(result.current.canvas?.steps.some((s) => s.name === "Edited starter step")).toBe(true);
    expect(result.current.canvas?.steps.some((s) => s.name === "Added starter step")).toBe(true);
    expect(result.current.canvas?.outcomes).toHaveLength(8);
    expect(result.current.canvas?.outcomes[0]).toMatchObject({
      id: starterOutcomeId,
      statement: "Updated starter outcome",
      importance: 7,
      satisfaction: 2,
      opportunity_score: 12,
    });
    expect(result.current.canvas?.source).toBe("seed");
    expect(result.current.canvas?.provenance?.reason).toBe("starter_reference");
    expect(result.current.toasts.some((t) => t.kind === "error")).toBe(false);

    const stored = JSON.parse(localStorage.getItem("studio.canvas") ?? "{}") as {
      source?: string;
      jobs?: Array<{ name?: string }>;
      outcomes?: unknown[];
    };
    expect(stored.source).toBe("seed");
    expect(stored.jobs?.[0]?.name).toBe("Edited starter job");
    expect(stored.outcomes).toHaveLength(8);

    const writeUrls = fetchSpy.mock.calls.map(([input]) => String(input));
    expect(writeUrls.some((url) => url.includes("/api/jobs") || url.includes("/api/steps") || url.includes("/api/outcomes") || url.includes("/api/evidence"))).toBe(false);
  });

  it("preserves deleted and edited starter records across refreshCanvas when store is empty", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith("/api/canvas")) {
          return json({
            jobs: [],
            steps: [],
            outcomes: [],
            evidence: [],
            source: "browser",
            provenance: { kind: "empty", reason: "local_store_empty", generated_at: "2027-01-01T00:00:00.000Z" },
          });
        }
        return route(input, init);
      }),
    );

    const { result } = renderHook(() => useStudio(), { wrapper: StudioProvider });
    await waitFor(() => expect(result.current.canvas).not.toBeNull());

    act(() => {
      result.current.saveBrief({
        product_name: "Hourly expert",
        target_user: "New rep",
        job_statement: "Turn an ordinary worker into an expert with AI.",
        core_problem: "Credentials are the bottleneck",
        job_id: "REF-yc-rfs-hourly-expert-JOB",
        starter_reference: {
          id: "REF-yc-rfs-hourly-expert",
          title: "The $15-an-Hour Expert",
          source_label: "YC Requests for Startups",
          source_url: "https://www.ycombinator.com/rfs",
          batch: "Winter 2027",
        },
      });
    });

    const deletedOutcomeId = result.current.canvas!.outcomes[0].id!;
    await act(async () => {
      await result.current.deleteOutcome(deletedOutcomeId);
      await result.current.updateJob("REF-yc-rfs-hourly-expert-JOB", { name: "Kept across refresh" });
    });
    expect(result.current.canvas?.outcomes).toHaveLength(5);

    await act(async () => {
      await result.current.refreshCanvas();
    });

    expect(result.current.canvas?.outcomes).toHaveLength(5);
    expect(result.current.canvas?.outcomes.some((o) => o.id === deletedOutcomeId)).toBe(false);
    expect(result.current.canvas?.jobs[0].name).toBe("Kept across refresh");
  });

  it("clearMemory erases brief, conversations, theses, and starter canvas without touching a live canvas", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith("/api/canvas")) {
          return json({
            jobs: [],
            steps: [],
            outcomes: [],
            evidence: [],
            source: "browser",
            provenance: { kind: "empty", reason: "local_store_empty", generated_at: "2027-01-01T00:00:00.000Z" },
          });
        }
        return route(input, init);
      }),
    );

    const { result } = renderHook(() => useStudio(), { wrapper: StudioProvider });
    await waitFor(() => expect(result.current.messages.length).toBeGreaterThan(0));
    await waitFor(() => expect(result.current.conversations.length).toBeGreaterThan(0));
    await waitFor(() => expect(result.current.memory.length).toBeGreaterThan(0));

    act(() => {
      result.current.saveBrief({
        product_name: "SecretProduct",
        target_user: "New rep",
        job_statement: "Turn an ordinary worker into an expert with AI.",
        core_problem: "Credentials are the bottleneck",
        job_id: "REF-yc-rfs-hourly-expert-JOB",
        starter_reference: {
          id: "REF-yc-rfs-hourly-expert",
          title: "The $15-an-Hour Expert",
          source_label: "YC Requests for Startups",
          source_url: "https://www.ycombinator.com/rfs",
          batch: "Winter 2027",
        },
      });
      result.current.saveThesis({
        outcome_id: "O-1",
        statement: "Saved thesis",
        rationale: "Why",
        importance: 8,
        satisfaction: 3,
        opportunity_score: 13,
      });
    });

    expect(result.current.brief?.product_name).toBe("SecretProduct");
    expect(result.current.theses).toHaveLength(1);
    expect(localStorage.getItem("studio.brief")).not.toBeNull();
    expect(localStorage.getItem("studio.theses")).not.toBeNull();
    expect(isSimulatedCanvas(result.current.canvas)).toBe(true);

    await act(async () => {
      await result.current.clearMemory();
    });

    expect(result.current.memory).toEqual([]);
    expect(result.current.conversations).toEqual([]);
    expect(result.current.conversationId).toBeNull();
    expect(result.current.messages).toEqual([]);
    expect(result.current.brief).toBeNull();
    expect(result.current.theses).toEqual([]);
    expect(localStorage.getItem("studio.brief")).toBeNull();
    expect(localStorage.getItem("studio.theses")).toBeNull();
    await waitFor(() => expect(result.current.canvas?.source).toBe("browser"));
    expect(result.current.canvas?.jobs).toEqual([]);
  });

  it("clearMemory preserves a live canvas holding user-created jobs", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith("/api/canvas")) {
          return json({
            jobs: [{ id: "JOB-USER-1", name: "My real job" }],
            steps: [],
            outcomes: [],
            evidence: [],
            source: "mcp",
            provenance: { kind: "live", reason: "mcp", generated_at: "2027-01-01T00:00:00.000Z" },
          });
        }
        return route(input, init);
      }),
    );

    const { result } = renderHook(() => useStudio(), { wrapper: StudioProvider });
    await waitFor(() => expect(result.current.canvas?.jobs).toHaveLength(1));

    act(() => {
      result.current.saveBrief({
        product_name: "SecretProduct",
        target_user: "User",
        job_statement: "My job",
        core_problem: "My problem",
      });
    });

    await act(async () => {
      await result.current.clearMemory();
    });

    expect(result.current.brief).toBeNull();
    expect(result.current.canvas?.jobs.map((j) => j.id)).toEqual(["JOB-USER-1"]);
  });
});

describe("StudioContext durable write receipts (#307)", () => {
  beforeEach(async () => {
    localStorage.clear();
    document.body.innerHTML = "";
    resetAnnouncer();
    setDataPort("sidecar");
    await resetStudioBffForTests();
    const bff = await getStudioBff();
    await bff.store.clearAll();
  });

  afterEach(async () => {
    setDataPort("sidecar");
    vi.unstubAllGlobals();
    resetAnnouncer();
    await resetStudioBffForTests();
  });

  it("records a pending receipt before known-ID updates and increments attempts across retries", async () => {
    let failUpdate = true;
    let sawPendingDuringCall = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/outcomes/OUT-1" && init?.method === "PATCH") {
          const inFlight = await (await getStudioBff()).receipts.get("OUT-1");
          sawPendingDuringCall = inFlight?.state === "pending" && inFlight?.attempts === 1;
          if (failUpdate) {
            return new Response(
              JSON.stringify({
                error: { code: "validation", message: "Score out of range", retryable: false },
              }),
              { status: 422, headers: { "Content-Type": "application/json" } },
            );
          }
          return json({
            id: "OUT-1",
            job_id: "JOB-1",
            statement: "Updated statement",
            importance: 9,
            satisfaction: 3,
            opportunity_score: 15,
          });
        }
        return route(input, init);
      }),
    );

    const { result } = renderHook(() => useStudio(), { wrapper: StudioProvider });
    await waitFor(() => expect(result.current.canvas).not.toBeNull());

    await act(async () => {
      await result.current.updateOutcome("OUT-1", { statement: "Updated statement" });
    });

    expect(sawPendingDuringCall).toBe(true);
    const failed = await (await getStudioBff()).receipts.get("OUT-1");
    expect(failed?.state).toBe("failed");
    expect(failed?.attempts).toBe(1);
    expect(failed?.error).toContain("Score out of range");

    failUpdate = false;
    await act(async () => {
      await result.current.updateOutcome("OUT-1", { statement: "Updated statement" });
    });

    const saved = await (await getStudioBff()).receipts.get("OUT-1");
    expect(saved?.state).toBe("saved");
    expect(saved?.attempts).toBe(2);
  });

  it("records saved receipts on promoteEvidence and a failed receipt while propagating errors", async () => {
    let failPromote = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/evidence/EV-1/promote" && init?.method === "POST") {
          if (failPromote) {
            return new Response(
              JSON.stringify({
                error: { code: "validation", message: "Missing job", retryable: false },
              }),
              { status: 422, headers: { "Content-Type": "application/json" } },
            );
          }
          return json({
            ok: true,
            result: {
              id: "OUT-PROMOTED",
              job_id: "JOB-1",
              statement: "Promoted outcome",
              importance: 8,
              satisfaction: 2,
              opportunity_score: 14,
            },
          });
        }
        return route(input, init);
      }),
    );

    const { result } = renderHook(() => useStudio(), { wrapper: StudioProvider });
    await waitFor(() => expect(result.current.canvas).not.toBeNull());

    await act(async () => {
      await result.current.promoteEvidence("EV-1", {
        target: "outcome",
        job_id: "JOB-1",
        statement: "Promoted outcome",
        importance: 8,
        satisfaction: 2,
      });
    });

    const bff = await getStudioBff();
    expect((await bff.receipts.get("EV-1"))?.state).toBe("saved");
    expect((await bff.receipts.get("OUT-PROMOTED"))?.state).toBe("saved");
    expect((await bff.receipts.get("OUT-PROMOTED"))?.kind).toBe("outcome");

    failPromote = true;
    await expect(
      act(async () => {
        await result.current.promoteEvidence("EV-1", {
          target: "outcome",
          job_id: "JOB-1",
          statement: "Promoted outcome",
          importance: 8,
          satisfaction: 2,
        });
      }),
    ).rejects.toThrow("Missing job");

    const failed = await bff.receipts.get("EV-1");
    expect(failed?.state).toBe("failed");
    expect(failed?.error).toContain("Missing job");
  });

  it("includes the session-only limit in the spoken receipt when memory fallback is active", async () => {
    const statuses = vi.spyOn(capabilityRegistry, "statuses").mockResolvedValue([
      {
        id: "local-data",
        label: "Local board",
        description: "Session only",
        status: "unknown",
      },
      ...(["sidecar-llm", "sidecar-connectors", "sidecar-mcp", "sidecar-import"] as const).map(
        (id) => ({
          id,
          label: id,
          description: id,
          status: "unavailable" as const,
        }),
      ),
    ]);

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith("/api/canvas")) {
          return json({ jobs: [], steps: [], outcomes: [], evidence: [], source: "browser" });
        }
        return route(input, init);
      }),
    );

    try {
      const { result } = renderHook(() => useStudio(), { wrapper: StudioProvider });
      await waitFor(() => expect(result.current.canvas).not.toBeNull());
      await act(async () => {
        await result.current.refreshCapabilities();
      });
      expect(result.current.boardStoredLocally).toBe(true);

      await act(async () => {
        await result.current.createJob({ name: "Session job" });
      });

      await waitFor(() => {
        expect(document.querySelector("#studio-announcer")?.textContent).toBe(
          "Job saved on this device. (This session only — export before closing.)",
        );
      });
    } finally {
      statuses.mockRestore();
    }
  });
});
