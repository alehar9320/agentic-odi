import "fake-indexeddb/auto";
import { afterEach, describe, expect, it, vi } from "vitest";

import { StorageFullError } from "../bff/errors";
import { getStudioBff } from "../bff/index";
import { setDataPort, writeDestination } from "./dataPort";

import {
  addConnector,
  addObservation,
  addOutcome,
  addStep,
  checkConnectorHealth,
  clearMemory,
  createConversation,
  deleteConnector,
  deleteConversation,
  fetchBrief,
  fetchConversationTree,
  fetchConversations,
  fetchSettings,
  renameConversation,
  saveBrief,
  saveSettings,
  deleteObservation,
  dismissSignal,
  fetchLatestConversation,
  fetchMemory,
  fetchOutcomeEvidence,
  fetchSignals,
  fetchUnreadSignalCount,
  markSignalRead,
  resetSidecarPresenceForTests,
  scoreOutcomes,
  updateObservation,
  fetchCanvas,
  fetchChangelog,
  fetchConfig,
  fetchConnectorCatalog,
  fetchConnectors,
  healthLlm,
  healthMcp,
  cancelChatStream,
  resumeChatStream,
  streamChat,
  asStudioError,
  StudioApiError,
} from "./studioApi";

afterEach(async () => {
  vi.unstubAllGlobals();
  resetSidecarPresenceForTests();
  setDataPort("sidecar");
  const bff = await getStudioBff();
  await bff.store.clearAll();
});

function mockJson(body: unknown): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    ),
  );
}

describe("fetchConfig", () => {
  it("returns the env-derived defaults", async () => {
    mockJson({
      defaults: { base_url: "http://llm", api_key: "k", model_name: "m", mcp_url: "u" },
    });

    await expect(fetchConfig()).resolves.toMatchObject({
      base_url: "http://llm",
      model_name: "m",
    });
  });

  it("gives up on a request that never answers instead of hanging forever", async () => {
    // A proxy that accepts the connection and never replies. Boot cannot wait on
    // that; the request is bounded so the caller can fall back to its defaults.
    let aborted = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              aborted = true;
              const error = new Error("The operation was aborted.");
              error.name = "AbortError";
              reject(error);
            });
          }),
      ),
    );
    vi.useFakeTimers();
    const pending = fetchConfig();
    const assertion = expect(pending).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(1_200);
    await assertion;
    expect(aborted).toBe(true);
    vi.useRealTimers();
  });
});

describe("fetchChangelog", () => {
  it("returns the parsed changelog data", async () => {
    mockJson({ releases: [{ version: "0.8.0", date: "2026-10-20", categories: [] }] });

    const data = await fetchChangelog();
    expect(data.releases[0].version).toBe("0.8.0");
  });
});

describe("fetchCanvas", () => {
  it("returns jobs/steps/outcomes with the source label", async () => {
    mockJson({ jobs: [{ id: "JOB-402" }], steps: [], outcomes: [], source: "seed" });

    const canvas = await fetchCanvas("http://mcp/mcp");

    expect(canvas.source).toBe("seed");
    expect(canvas.jobs[0].id).toBe("JOB-402");
  });
});

describe("health probes", () => {
  it("returns mcp reachability", async () => {
    mockJson({ reachable: false });
    await expect(healthMcp("http://mcp/mcp")).resolves.toEqual({ reachable: false });
  });

  it("returns llm health", async () => {
    mockJson({ healthy: true, message: "ok" });
    await expect(
      healthLlm({ base_url: "u", api_key: "k", model: "m" }),
    ).resolves.toEqual({ healthy: true, message: "ok" });
  });
});

describe("mcp passthrough writes", () => {
  it("adds a step", async () => {
    mockJson({ id: "STEP-1", job_id: "JOB-402", name: "9. Ship", order: 9 });
    await expect(
      addStep({ mcp_url: "u", job_id: "JOB-402", name: "9. Ship", order: 9 }),
    ).resolves.toMatchObject({ id: "STEP-1" });
  });

  it("adds an outcome", async () => {
    mockJson({ id: "O-1", statement: "Minimize time", opportunity_score: 12 });
    await expect(
      addOutcome({
        mcp_url: "u",
        job_id: "JOB-402",
        statement: "Minimize time",
        importance: 8.5,
        satisfaction: 3.5,
      }),
    ).resolves.toMatchObject({ id: "O-1" });
  });
});


/** A stream that delivers one chunk, then drops like a dead socket. */
function droppingStream(encoder: TextEncoder, chunk: string): ReadableStream<Uint8Array> {
  let pulls = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls += 1;
      if (pulls === 1) {
        controller.enqueue(encoder.encode(chunk));
      } else {
        controller.error(new TypeError("socket dropped"));
      }
    },
  });
}

describe("streamChat", () => {
  const frame =
    'event: status\ndata: {"phase":"health_check"}\n\n' +
    'event: delta\ndata: {"text":"Hel"}\n\n' +
    'event: delta\ndata: {"text":"lo"}\n\n' +
    'event: message\ndata: {"content":"Hello"}\n\n';

  it("serializes visible messages and attachments to the sidecar request schema", async () => {
    const requestBodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        requestBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return new Response("", {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }),
    );

    await streamChat(
      {
        base_url: "http://llm/v1",
        api_key: "key",
        model: "model",
        mcp_url: "http://mcp",
        messages: [
          { id: "t-1", parentId: null, role: "user", content: "First" },
          { id: "n-1", parentId: "t-1", role: "notice", content: "Local note" },
          { id: "t-2", parentId: "t-1", role: "assistant", content: "Answer" },
          { id: "t-3", parentId: "t-2", role: "user", content: "Follow-up" },
        ],
        attachments: [
          {
            id: "file-1",
            name: "notes.md",
            contentType: "text/markdown",
            size: 15,
            text: "file contents",
            dataUrl: "data:image/png;base64,AAAA",
          },
        ],
      },
      () => {},
    );

    expect(requestBodies[0]?.messages).toEqual([
      { id: "t-1", role: "user", content: "First", parent_id: null },
      { id: "t-2", role: "assistant", content: "Answer", parent_id: "t-1" },
      { id: "t-3", role: "user", content: "Follow-up", parent_id: "t-2" },
    ]);
    expect(requestBodies[0]?.attachments).toEqual([
      {
        name: "notes.md",
        content_type: "text/markdown",
        size: 15,
        text: "file contents",
        data_url: "data:image/png;base64,AAAA",
      },
    ]);
  });

  it("forwards parsed SSE events to the handler in order", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(frame, { status: 200, headers: { "Content-Type": "text/event-stream" } }),
      ),
    );

    const seen: string[] = [];
    await streamChat(
      { base_url: "", api_key: "", model: "", mcp_url: "", messages: [] },
      (event) => seen.push(event.event),
    );

    expect(seen).toEqual(["status", "delta", "delta", "message"]);
  });

  it("flushes a final unterminated frame when the stream ends", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response('event: message\ndata: {"content":"tail"}', {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          }),
      ),
    );

    const seen: string[] = [];
    await streamChat(
      { base_url: "", api_key: "", model: "", mcp_url: "", messages: [] },
      (event) => seen.push(`${event.event}:${String(event.data.content ?? "")}`),
    );

    expect(seen).toEqual(["message:tail"]);
  });

  it("resumes after the sidecar stream drops, delivering each frame once", async () => {
    const encoder = new TextEncoder();
    const first =
      'retry: 1\nid: a1:1\nevent: status\ndata: {"phase":"model"}\n\n' +
      'id: a1:2\nevent: delta\ndata: {"text":"Hel"}\n\n';
    const rest =
      'id: a1:3\nevent: delta\ndata: {"text":"lo"}\n\n' +
      'id: a1:4\nevent: message\ndata: {"content":"Hello"}\n\n';
    const calls: { url: string; lastEventId: unknown }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({
          url: String(input),
          lastEventId: (init?.headers as Record<string, string> | undefined)?.["Last-Event-ID"],
        });
        if (calls.length === 1) {
          const body = droppingStream(encoder, first);
          return new Response(body, {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          });
        }
        return new Response(rest, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }),
    );

    const seen: string[] = [];
    await streamChat(
      { base_url: "", api_key: "", model: "", mcp_url: "", messages: [], assistant_id: "a1" },
      (event) => seen.push(`${event.event}:${event.id ?? ""}`),
    );

    expect(seen).toEqual(["status:a1:1", "delta:a1:2", "delta:a1:3", "message:a1:4"]);
    expect(calls).toHaveLength(2);
    expect(calls[1].url).toContain("/api/chat/streams/a1");
    expect(calls[1].lastEventId).toBe("a1:2");
  });

  it("rejoins by hand from a known event id without posting a second turn", async () => {
    const rest =
      'id: a1:6\nevent: delta\ndata: {"text":"lo"}\n\n' +
      'id: a1:7\nevent: message\ndata: {"content":"Hello"}\n\n';
    const calls: { url: string; method: string; lastEventId: unknown }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({
          url: String(input),
          method: String(init?.method ?? "GET"),
          lastEventId: (init?.headers as Record<string, string> | undefined)?.["Last-Event-ID"],
        });
        return new Response(rest, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }),
    );

    const seen: string[] = [];
    await resumeChatStream("a1", "a1:5", (event) =>
      seen.push(`${event.event}:${String(event.data.text ?? event.data.content ?? "")}`),
    );

    expect(seen).toEqual(["delta:lo", "message:Hello"]);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("/api/chat/streams/a1");
    expect(calls[0].method).toBe("GET");
    expect(calls[0].lastEventId).toBe("a1:5");
  });

  it("keeps a completed resume successful if the transport fails after a terminal frame", async () => {
    const encoder = new TextEncoder();
    const rest =
      'id: a1:6\nevent: delta\ndata: {"text":"lo"}\n\n' +
      'id: a1:7\nevent: message\ndata: {"content":"Hello"}\n\n';
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(droppingStream(encoder, rest), {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        }),
      ),
    );

    const seen: string[] = [];
    await expect(
      resumeChatStream("a1", "a1:5", (event) =>
        seen.push(`${event.event}:${String(event.data.text ?? event.data.content ?? "")}`),
      ),
    ).resolves.toBeUndefined();
    expect(seen).toEqual(["delta:lo", "message:Hello"]);
  });

  it("still rejects when the transport fails before a terminal frame on resume", async () => {
    const encoder = new TextEncoder();
    const partial = 'id: a1:6\nevent: delta\ndata: {"text":"lo"}\n\n';
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(droppingStream(encoder, partial), {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        }),
      ),
    );

    const seen: string[] = [];
    await expect(
      resumeChatStream("a1", "a1:5", (event) =>
        seen.push(`${event.event}:${String(event.data.text ?? "")}`),
      ),
    ).rejects.toThrow("socket dropped");
    expect(seen).toEqual(["delta:lo"]);
  });

  it("resumes from the last complete frame when the drop splits a frame", async () => {
    const encoder = new TextEncoder();
    // The socket dies inside frame 2, after its `id:` line. Frame 2 must be
    // replayed in full (not skipped as already seen) and its partial data must
    // not be merged into the replay, which would emit a spurious error.
    const first =
      'retry: 1\nid: a1:1\nevent: delta\ndata: {"text":"Hel"}\n\n' +
      'id: a1:2\nevent: delta\ndata: {"te';
    const rest =
      'id: a1:2\nevent: delta\ndata: {"text":"llo"}\n\n' +
      'id: a1:3\nevent: message\ndata: {"content":"Hello"}\n\n';
    const calls: { url: string; lastEventId: unknown }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({
          url: String(input),
          lastEventId: (init?.headers as Record<string, string> | undefined)?.["Last-Event-ID"],
        });
        if (calls.length === 1) {
          return new Response(droppingStream(encoder, first), {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          });
        }
        return new Response(rest, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }),
    );

    const seen: string[] = [];
    await streamChat(
      { base_url: "", api_key: "", model: "", mcp_url: "", messages: [], assistant_id: "a1" },
      (event) => seen.push(`${event.event}:${event.id ?? ""}`),
    );

    expect(seen).toEqual(["delta:a1:1", "delta:a1:2", "message:a1:3"]);
    expect(calls[1].lastEventId).toBe("a1:1");
  });

  it("reports one error instead of resuming forever when the sidecar stays down", async () => {
    const encoder = new TextEncoder();
    const first = 'retry: 1\nid: a1:1\nevent: delta\ndata: {"text":"Hel"}\n\n';
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls += 1;
        if (calls === 1) {
          const body = droppingStream(encoder, first);
          return new Response(body, {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          });
        }
        throw new TypeError("sidecar down");
      }),
    );

    const seen: string[] = [];
    await streamChat(
      { base_url: "", api_key: "", model: "", mcp_url: "", messages: [], assistant_id: "a1" },
      (event) => seen.push(event.event),
    );

    expect(seen).toEqual(["delta", "error"]);
    expect(calls).toBe(4);
  });

  it("uses a fresh UTF-8 decoder per response so partial bytes do not corrupt the replay", async () => {
    const encoder = new TextEncoder();
    const prefix = encoder.encode('retry: 1\nid: a1:1\nevent: delta\ndata: {"text":"Hel"}\n\n');
    const danglingUtf8 = new Uint8Array([...prefix, 0xf0, 0x9f]);
    let pulls = 0;
    const droppedWithUtf8 = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls === 1) {
          controller.enqueue(danglingUtf8);
        } else {
          controller.error(new TypeError("socket dropped"));
        }
      },
    });
    const rest =
      'id: a1:2\nevent: delta\ndata: {"text":"llo"}\n\n' +
      'id: a1:3\nevent: message\ndata: {"content":"Hello"}\n\n';
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls += 1;
        if (calls === 1) {
          return new Response(droppedWithUtf8, {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          });
        }
        return new Response(rest, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }),
    );

    const seen: string[] = [];
    await streamChat(
      { base_url: "", api_key: "", model: "", mcp_url: "", messages: [], assistant_id: "a1" },
      (event) => seen.push(`${event.event}:${event.id ?? ""}`),
    );

    expect(seen).toEqual(["delta:a1:1", "delta:a1:2", "message:a1:3"]);
  });

  it("resets the parser and advances Last-Event-ID across multiple resume drops", async () => {
    const encoder = new TextEncoder();
    const first = 'retry: 1\nid: a1:1\nevent: delta\ndata: {"text":"A"}\n\nid: a1:2\nevent: delta\ndata: {"te';
    const second =
      'id: a1:2\nevent: delta\ndata: {"text":"B"}\n\nid: a1:3\nevent: delta\ndata: {"te';
    const third =
      'id: a1:3\nevent: delta\ndata: {"text":"C"}\n\nid: a1:4\nevent: message\ndata: {"content":"ABC"}\n\n';
    const calls: { lastEventId: unknown }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({
          lastEventId: (init?.headers as Record<string, string> | undefined)?.["Last-Event-ID"],
        });
        if (calls.length === 1) {
          return new Response(droppingStream(encoder, first), {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          });
        }
        if (calls.length === 2) {
          return new Response(droppingStream(encoder, second), {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          });
        }
        return new Response(third, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }),
    );

    const seen: string[] = [];
    await streamChat(
      { base_url: "", api_key: "", model: "", mcp_url: "", messages: [], assistant_id: "a1" },
      (event) => seen.push(`${event.event}:${event.id ?? ""}`),
    );

    expect(seen).toEqual(["delta:a1:1", "delta:a1:2", "delta:a1:3", "message:a1:4"]);
    expect(calls[1].lastEventId).toBe("a1:1");
    expect(calls[2].lastEventId).toBe("a1:2");
  });

  it("retries a resume response that closes cleanly before a terminal frame", async () => {
    const encoder = new TextEncoder();
    const first = 'retry: 1\nid: a1:1\nevent: delta\ndata: {"text":"A"}\n\n';
    const second = 'id: a1:2\nevent: delta\ndata: {"text":"B"}\n\n';
    const third = 'id: a1:3\nevent: message\ndata: {"content":"AB"}\n\n';
    const calls: { lastEventId: unknown }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({
          lastEventId: (init?.headers as Record<string, string> | undefined)?.["Last-Event-ID"],
        });
        if (calls.length === 1) {
          return new Response(droppingStream(encoder, first), {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          });
        }
        if (calls.length === 2) {
          return new Response(second, {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          });
        }
        return new Response(third, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }),
    );

    const seen: string[] = [];
    await streamChat(
      { base_url: "", api_key: "", model: "", mcp_url: "", messages: [], assistant_id: "a1" },
      (event) => seen.push(`${event.event}:${event.id ?? ""}`),
    );

    expect(seen).toEqual(["delta:a1:1", "delta:a1:2", "message:a1:3"]);
    expect(calls).toHaveLength(3);
    expect(calls[2].lastEventId).toBe("a1:2");
  });

  it("skips resume and BFF fallback when a transport drop follows a terminal frame", async () => {
    const encoder = new TextEncoder();
    const completedThenDropped =
      'retry: 1\nid: a1:1\nevent: delta\ndata: {"text":"Hello"}\n\n' +
      'id: a1:2\nevent: message\ndata: {"content":"Hello"}\n\n';
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls += 1;
        return new Response(droppingStream(encoder, completedThenDropped), {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }),
    );

    const seen: string[] = [];
    await streamChat(
      { base_url: "", api_key: "", model: "", mcp_url: "", messages: [], assistant_id: "a1" },
      (event) => seen.push(`${event.event}:${event.id ?? ""}`),
    );

    expect(seen).toEqual(["delta:a1:1", "message:a1:2"]);
    expect(calls).toBe(1);
  });

  it("cancelChatStream posts to the stream cancel route", async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ ok: true, assistant_id: "a1", cancelled: true }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await cancelChatStream("a1");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/chat/streams/a1/cancel",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("displays the server-provided message verbatim (no client-side fallback)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(frame, { status: 200, headers: { "Content-Type": "text/event-stream" } }),
      ),
    );

    let content = "";
    await streamChat(
      { base_url: "", api_key: "", model: "", mcp_url: "", messages: [] },
      (event) => {
        if (event.event === "message") {
          content = String((event.data as { content: string }).content);
        }
      },
    );

    expect(content).toBe("Hello");
  });

  it("raises on a non-ok response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("boom", { status: 500 })),
    );

    await expect(
      streamChat(
        { base_url: "", api_key: "", model: "", mcp_url: "", messages: [] },
        () => {},
      ),
    ).rejects.toThrow();
  });
});

describe("connectors", () => {
  it("fetchConnectorCatalog returns the preset list", async () => {
    mockJson([{ id: "notion", label: "Notion", is_recommended: true }]);

    await expect(fetchConnectorCatalog()).resolves.toMatchObject([{ id: "notion", is_recommended: true }]);
  });

  it("fetchConnectors returns registered connectors", async () => {
    mockJson([{ name: "gong", kind: "mcp", enabled: true }]);

    await expect(fetchConnectors()).resolves.toMatchObject([{ name: "gong", kind: "mcp" }]);
  });

  it("addConnector posts name and url", async () => {
    mockJson({ ok: true, name: "gong" });

    await expect(addConnector({ name: "gong", url: "http://localhost:9000/mcp" })).resolves.toEqual({
      ok: true,
      name: "gong",
    });
    expect(fetch).toHaveBeenCalledWith(
      "/api/connectors",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ name: "gong", url: "http://localhost:9000/mcp" }) }),
    );
  });

  it("deleteConnector sends a DELETE to the named route", async () => {
    mockJson({ ok: true, name: "gong" });

    await deleteConnector("gong");

    expect(fetch).toHaveBeenCalledWith("/api/connectors/gong", expect.objectContaining({ method: "DELETE" }));
  });

  it("checkConnectorHealth posts to the health route", async () => {
    mockJson({ ok: true, message: "ok" });

    await expect(checkConnectorHealth("gong")).resolves.toEqual({ ok: true, message: "ok" });
    expect(fetch).toHaveBeenCalledWith(
      "/api/connectors/gong/health",
      expect.objectContaining({ method: "POST" }),
    );
  });
});


describe("memory", () => {
  const observation = {
    id: "o-1",
    category: "career",
    text: "Owns activation.",
    data: {},
    status: "proposed",
    confidence: 0.8,
    created_at: "2026-10-22T10:00:00+00:00",
    updated_at: "2026-10-22T10:00:00+00:00",
  };

  it("fetchMemory unwraps the observations array", async () => {
    mockJson({ observations: [observation] });
    await expect(fetchMemory()).resolves.toEqual([observation]);
    expect(fetch).toHaveBeenCalledWith("/api/memory/observations", expect.objectContaining({ headers: expect.any(Object) }));
  });

  it("fetchMemory filters by subject when asked", async () => {
    mockJson({ observations: [] });
    await fetchMemory({ subject_type: "outcome", subject_id: "O-12" });
    expect(fetch).toHaveBeenCalledWith(
      "/api/memory/observations?subject_type=outcome&subject_id=O-12",
      expect.objectContaining({ headers: expect.any(Object) }),
    );
  });

  it("addObservation carries a subject when given", async () => {
    mockJson({ observation });
    await addObservation({
      category: "opportunity",
      text: "Activation is stuck.",
      confirmed: true,
      subject_type: "outcome",
      subject_id: "O-12",
    });
    expect(fetch).toHaveBeenCalledWith(
      "/api/memory/observations",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          category: "opportunity",
          text: "Activation is stuck.",
          confirmed: true,
          subject_type: "outcome",
          subject_id: "O-12",
        }),
      }),
    );
  });

  it("addObservation posts the observation", async () => {
    mockJson({ observation });
    await expect(
      addObservation({ category: "career", text: "Owns activation.", confirmed: true }),
    ).resolves.toEqual(observation);
    expect(fetch).toHaveBeenCalledWith(
      "/api/memory/observations",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ category: "career", text: "Owns activation.", confirmed: true }),
      }),
    );
  });

  it("updateObservation patches by id", async () => {
    mockJson({ observation: { ...observation, status: "confirmed" } });
    await expect(updateObservation("o-1", { status: "confirmed" })).resolves.toMatchObject({
      status: "confirmed",
    });
    expect(fetch).toHaveBeenCalledWith(
      "/api/memory/observations/o-1",
      expect.objectContaining({ method: "PATCH" }),
    );
  });



  it("a dismissed observation is written away, never re-read into a prompt", async () => {
    mockJson({ observation: { ...observation, status: "dismissed" } });
    await updateObservation("o-1", { status: "dismissed" });
    expect(fetch).toHaveBeenCalledWith(
      "/api/memory/observations/o-1",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ status: "dismissed" }),
      }),
    );
  });

  it("deleteObservation and clearMemory send DELETE", async () => {
    mockJson({ ok: true });
    await deleteObservation("o-1");
    expect(fetch).toHaveBeenCalledWith(
      "/api/memory/observations/o-1",
      expect.objectContaining({ method: "DELETE" }),
    );
    await clearMemory();
    expect(fetch).toHaveBeenCalledWith("/api/memory", expect.objectContaining({ method: "DELETE" }));
  });
});

describe("conversations", () => {
  const conversation = {
    id: "c-1",
    title: "Activation",
    created_at: "2026-10-22T10:00:00+00:00",
    updated_at: "2026-10-22T10:00:00+00:00",
  };

  it("fetchLatestConversation returns the conversation and turns", async () => {
    mockJson({ conversation, turns: [{ id: 1, conversation_id: "c-1", role: "user", content: "hi", created_at: "x" }] });
    const latest = await fetchLatestConversation();
    expect(latest.conversation).toEqual(conversation);
    expect(latest.turns).toHaveLength(1);
  });

  it("createConversation unwraps the conversation", async () => {
    mockJson({ conversation });
    await expect(createConversation()).resolves.toEqual(conversation);
    expect(fetch).toHaveBeenCalledWith(
      "/api/conversations",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("deleteConversation sends DELETE to the thread", async () => {
    mockJson({ ok: true });
    await expect(deleteConversation("c-1")).resolves.toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledWith(
      "/api/conversations/c-1",
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("streamChat forwards conversation_id", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 200, headers: { "Content-Type": "text/event-stream" } })),
    );

    await streamChat(
      {
        base_url: "",
        api_key: "",
        model: "",
        mcp_url: "",
        messages: [],
        conversation_id: "c-1",
      },
      () => {},
    );

    expect(fetch).toHaveBeenCalledWith(
      "/api/chat",
      expect.objectContaining({
        body: expect.stringContaining('"conversation_id":"c-1"'),
      }),
    );
  });
});

describe("typed failures", () => {
  function mockFailure(status: number, body: unknown): void {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify(body), {
            status,
            headers: { "Content-Type": "application/json" },
          }),
      ),
    );
  }

  it("rejects with a StudioApiError carrying the server's code and suggestion", async () => {
    mockFailure(422, {
      error: {
        code: "out_of_range",
        message: "Importance must be between 1.0 and 10.0",
        detail: "importance: 42",
        suggestion: "Use 1-10.",
        retryable: false,
        request_id: "req-1",
      },
    });

    await expect(
      addOutcome({
        mcp_url: "u",
        job_id: "JOB-402",
        statement: "Minimize time",
        importance: 42,
        satisfaction: 1,
      }),
    ).rejects.toMatchObject({
      name: "StudioApiError",
      error: {
        code: "out_of_range",
        message: "Importance must be between 1.0 and 10.0",
        suggestion: "Use 1-10.",
        request_id: "req-1",
      },
    });
  });

  it("still rejects an old-style detail body with that message", async () => {
    mockFailure(400, { detail: "nope" });

    await expect(
      addStep({ mcp_url: "u", job_id: "JOB-402", name: "9. Ship", order: 9 }),
    ).rejects.toMatchObject({ message: "nope" });
  });

  it("turns an unknown failure into an internal error", async () => {
    mockFailure(500, {});

    await expect(
      addStep({ mcp_url: "u", job_id: "JOB-402", name: "9. Ship", order: 9 }),
    ).rejects.toMatchObject({
      error: { code: "internal" },
    });
  });

  it("exposes asStudioError for non-API failures", () => {
    const problem = asStudioError(new Error("boom"));

    expect(problem.code).toBe("internal");
    expect(problem.message).toBe("boom");
  });

  it("carries a local BFF storage_full error through asStudioError", () => {
    const problem = asStudioError(new StorageFullError());

    expect(problem.code).toBe("storage_full");
    expect(problem.retryable).toBe(false);
    expect(problem.message).toMatch(/out of space/i);
    expect(problem.message).toMatch(/existing work is safe/i);
  });

  it("classifies a network failure (sidecar down) as mcp_unreachable with a suggestion", () => {
    const problem = asStudioError(new TypeError("fetch failed"));

    expect(problem.code).toBe("mcp_unreachable");
    expect(problem.retryable).toBe(true);
    expect(problem.suggestion).toContain("uv run python scripts/dev.py");
    expect(problem.message).toMatch(/local Studio service isn.t responding/);
  });

  it("classifies an empty 502 response as mcp_unreachable", async () => {
    mockFailure(502, {});

    // A canvas write now falls back to the browser store, so the classification
    // is checked on an endpoint that has no local answer.
    await expect(healthMcp("http://mcp")).rejects.toMatchObject({
      error: { code: "mcp_unreachable", retryable: true, suggestion: expect.stringContaining("uv run python scripts/dev.py") },
    });
  });

   it("classifies an empty 404 response as not_found", async () => {
    mockFailure(404, {});

    await expect(
      addOutcome({
        mcp_url: "u",
        job_id: "JOB-402",
        statement: "Minimize time",
        importance: 5,
        satisfaction: 3,
      }),
    ).rejects.toMatchObject({ error: { code: "not_found" } });
   });

   it("carries the optional field through from the server's error body", async () => {
     mockFailure(422, {
       error: {
         code: "validation",
         message: "Outcome statement does not match the ODI format.",
         field: "statement",
         suggestion: "Fix the input and try again.",
         retryable: false,
       },
     });

     let thrown: StudioApiError | null = null;
     try {
       await addOutcome({
         mcp_url: "u",
         job_id: "JOB-402",
         statement: "fast",
         importance: 8,
         satisfaction: 3,
       });
     } catch (caught) {
       thrown = caught as StudioApiError;
     }
     expect(thrown).not.toBeNull();
     expect(thrown!.error.code).toBe("validation");
     expect(thrown!.error.field).toBe("statement");
   });

   it("leaves field undefined when the server omits it", async () => {
     mockFailure(422, {
       error: {
         code: "validation",
         message: "Invalid input.",
         suggestion: "Fix the input and try again.",
         retryable: false,
       },
     });

     let thrown: StudioApiError | null = null;
     try {
       await addOutcome({
         mcp_url: "u",
         job_id: "JOB-402",
         statement: "fast",
         importance: 8,
         satisfaction: 3,
       });
     } catch (caught) {
       thrown = caught as StudioApiError;
     }
     expect(thrown).not.toBeNull();
     expect(thrown!.error.field).toBeUndefined();
   });
 });

describe("settings, brief, and threads", () => {
  it("fetchSettings hands back a mask, never the key", async () => {
    mockJson({ base_url: "http://llm", model: "m", mcp_url: "u", has_api_key: true, masked: "sk…9320" });

    await expect(fetchSettings()).resolves.toEqual({
      base_url: "http://llm",
      model: "m",
      mcp_url: "u",
      has_api_key: true,
      masked: "sk…9320",
    });
    expect(fetch).toHaveBeenCalledWith(
      "/api/settings",
      expect.objectContaining({ headers: expect.any(Object) }),
    );
  });

  it("saveSettings sends the key only when the person typed one", async () => {
    mockJson({ base_url: "http://llm", model: "m", mcp_url: "u", has_api_key: false, masked: "" });

    await saveSettings({ base_url: "http://llm", model: "m", mcp_url: "u" });
    expect(fetch).toHaveBeenCalledWith(
      "/api/settings",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ base_url: "http://llm", model: "m", mcp_url: "u" }),
      }),
    );

    await saveSettings({ base_url: "http://llm", model: "m", mcp_url: "u", api_key: "sk-new" });
    expect(fetch).toHaveBeenLastCalledWith(
      "/api/settings",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ base_url: "http://llm", model: "m", mcp_url: "u", api_key: "sk-new" }),
      }),
    );
  });

  it("the brief round-trips without the storage columns", async () => {
    mockJson({
      brief: {
        id: "b-1",
        updated_at: "2026-10-22T10:00:00+00:00",
        product_name: "Living Studio",
        target_user: "PMs",
        job_statement: "Get to the insight.",
        core_problem: "Notes die in threads.",
      },
    });
    await expect(fetchBrief()).resolves.toEqual({
      product_name: "Living Studio",
      target_user: "PMs",
      job_statement: "Get to the insight.",
      core_problem: "Notes die in threads.",
    });

    await saveBrief({
      product_name: "Living Studio",
      target_user: "PMs",
      job_statement: "Get to the insight.",
      core_problem: "Notes die in threads.",
    });
    // The sidecar replaces the stored brief, so the call is a PUT.
    expect(fetch).toHaveBeenLastCalledWith(
      "/api/brief",
      expect.objectContaining({ method: "PUT" }),
    );
  });

  it("an empty brief is a null, not an error", async () => {
    mockJson({ brief: null });
    await expect(fetchBrief()).resolves.toBeNull();
  });

  it("lists conversations and renames one", async () => {
    mockJson({ conversations: [{ id: "c-1", title: "Activation", created_at: "x", updated_at: "y", head_id: null }] });
    const list = await fetchConversations();
    expect(list[0].title).toBe("Activation");
    expect(fetch).toHaveBeenLastCalledWith(
      "/api/conversations?limit=20",
      expect.objectContaining({ headers: expect.any(Object) }),
    );

    mockJson({ conversation: { id: "c-1", title: "New name" } });
    await renameConversation("c-1", "New name");
    expect(fetch).toHaveBeenLastCalledWith(
      "/api/conversations/c-1",
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ title: "New name" }) }),
    );
  });

  it("reads back a thread with the parts it stored", async () => {
    mockJson({
      conversation: { id: "c-1", title: "Activation", created_at: "x", updated_at: "y", head_id: "m-2" },
      messages: [
        { id: "m-1", parent_id: null, role: "user", content: "hi", created_at: "x" },
        {
          id: "m-2",
          parent_id: "m-1",
          role: "assistant",
          content: "hello",
          created_at: "y",
          parts: [{ kind: "text", text: "hello" }],
        },
      ],
      head_id: "m-2",
    });

    const tree = await fetchConversationTree("c-1");
    expect(tree.messages.map((turn) => turn.id)).toEqual(["m-1", "m-2"]);
    expect(tree.messages[1].parts).toEqual([{ kind: "text", text: "hello" }]);
    expect(tree.head_id).toBe("m-2");
  });
});

describe("signal inbox", () => {
  function mockStore(body: unknown): { url: string; method: string; body: string }[] {
    const calls: { url: string; method: string; body: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({
          url: String(input),
          method: init?.method ?? "GET",
          body: String(init?.body ?? ""),
        });
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );
    return calls;
  }

  it("asks for the feed by store, unread only, and budgeted to a limit", async () => {
    const calls = mockStore([]);

    await expect(fetchSignals("http://mcp", { unreadOnly: true, limit: 20 })).resolves.toEqual([]);

    expect(calls[0]?.url).toBe(
      "/api/signals?mcp_url=http%3A%2F%2Fmcp&unread_only=true&limit=20",
    );
  });

  it("serializes subjectKind and repeated subjectIds when filtering a subject history", async () => {
    const calls = mockStore([]);

    await expect(
      fetchSignals("http://mcp", {
        subjectKind: "outcome",
        subjectIds: ["O-1", "O-2"],
        limit: 1000,
      }),
    ).resolves.toEqual([]);

    expect(calls[0]?.url).toBe(
      "/api/signals?mcp_url=http%3A%2F%2Fmcp&limit=1000&subject_kind=outcome&subject_ids=O-1&subject_ids=O-2",
    );
  });

  it("returns [] without requesting the feed when subjectIds is explicitly empty", async () => {
    const calls = mockStore([{ id: "should-not-read" }]);

    await expect(
      fetchSignals("http://mcp", { subjectKind: "outcome", subjectIds: [] }),
    ).resolves.toEqual([]);

    expect(calls).toHaveLength(0);
  });

  it("reads the badge count from the unread-count route", async () => {
    const calls = mockStore({ count: 3 });

    await expect(fetchUnreadSignalCount("http://mcp")).resolves.toBe(3);

    expect(calls[0]?.url).toBe("/api/signals/unread-count?mcp_url=http%3A%2F%2Fmcp");
  });

  it("posts the store url when marking a signal read", async () => {
    const calls = mockStore({ id: "sig 1" });

    await markSignalRead("sig 1", "http://mcp");

    expect(calls[0]?.url).toBe("/api/signals/sig%201/read");
    expect(calls[0]?.method).toBe("POST");
    expect(JSON.parse(calls[0]!.body)).toEqual({ mcp_url: "http://mcp" });
  });

  it("posts the store url when dismissing a signal", async () => {
    const calls = mockStore({ id: "sig-1" });

    await dismissSignal("sig-1", "http://mcp");

    expect(calls[0]?.url).toBe("/api/signals/sig-1/dismiss");
    expect(JSON.parse(calls[0]!.body)).toEqual({ mcp_url: "http://mcp" });
  });

  it("routes locally originated signals directly to local BFF even after sidecar recovers, with pending false", async () => {
    const bff = await getStudioBff();
    await bff.data.createJob({ name: "Outage job A" });
    await bff.data.createJob({ name: "Outage job B" });

    // 1. Sidecar outage during fetchSignals records origin = "local" for returned signals.
    const fetchMock = vi.fn<() => Promise<Response>>(async () => {
      throw new TypeError("fetch failed");
    });
    vi.stubGlobal("fetch", fetchMock);
    const localFeed = await fetchSignals("http://mcp");
    expect(localFeed).toHaveLength(2);

    // 2. Sidecar recovers and would 404 on local signal IDs if called.
    fetchMock.mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            error: { code: "not_found", message: "Signal not found", retryable: false },
          }),
          { status: 404, headers: { "Content-Type": "application/json" } },
        ),
    );
    fetchMock.mockClear();

    const readResult = await markSignalRead(localFeed[0].id, "http://mcp");
    expect(readResult.read_at).not.toBeNull();
    expect(readResult.pending).toBe(false);
    expect(writeDestination(readResult)).toBe("local");
    expect(fetchMock).not.toHaveBeenCalled();

    const dismissResult = await dismissSignal(localFeed[1].id, "http://mcp");
    expect(dismissResult.dismissed_at).not.toBeNull();
    expect(dismissResult.pending).toBe(false);
    expect(writeDestination(dismissResult)).toBe("local");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not report pending: true when read or dismiss falls back to local on transport error", async () => {
    const bff = await getStudioBff();
    const signal = await bff.signals.record({
      kind: "job_added",
      title: 'Job added: "Fallback"',
      subjectKind: "job",
      subjectId: "j-1",
      discriminator: "j-1",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );

    const readResult = await markSignalRead(signal.id, "http://mcp");
    expect(readResult.pending).toBe(false);
    expect(writeDestination(readResult)).toBe("local");

    const dismissResult = await dismissSignal(signal.id, "http://mcp");
    expect(dismissResult.pending).toBe(false);
    expect(writeDestination(dismissResult)).toBe("local");
    expect(await bff.listOutbox()).toHaveLength(0);
  });

  it("keeps genuine sidecar application errors visible on markSignalRead and dismissSignal", async () => {
    const bff = await getStudioBff();
    const localSignal = await bff.signals.record({
      kind: "job_added",
      title: 'Job added: "Sidecar"',
      subjectKind: "job",
      subjectId: "j-1",
      discriminator: "j-1",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: { code: "not_found", message: "Signal not found", retryable: false },
            }),
            { status: 404, headers: { "Content-Type": "application/json" } },
          ),
      ),
    );

    await expect(markSignalRead(localSignal.id, "http://mcp")).rejects.toMatchObject({
      name: "StudioApiError",
      error: { code: "not_found", message: "Signal not found" },
    });
    await expect(dismissSignal(localSignal.id, "http://mcp")).rejects.toMatchObject({
      name: "StudioApiError",
      error: { code: "not_found", message: "Signal not found" },
    });
  });
});

describe("auth", () => {
  function captureFetch() {
    const calls: RequestInit[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        calls.push(init ?? {});
        return new Response(JSON.stringify({ defaults: {} }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );
    return calls;
  }

  it("attaches the bearer token to every fetch", async () => {
    localStorage.setItem("studio.token", "test-token");
    const calls = captureFetch();

    await fetchConfig();

    expect(calls).toHaveLength(1);
    expect(calls[0]?.headers).toMatchObject({
      Authorization: "Bearer test-token",
    });
    localStorage.removeItem("studio.token");
  });

  it("sends no authorization header when there is no token", async () => {
    localStorage.removeItem("studio.token");
    const calls = captureFetch();

    await fetchConfig();

    expect(calls).toHaveLength(1);
    expect(calls[0]?.headers).not.toHaveProperty("Authorization");
  });
});

describe("fetchOutcomeEvidence", () => {
  it("reads the evidence behind one outcome", async () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      async () =>
        new Response(
          JSON.stringify({
            ok: true,
            result: [{ id: "ev-1", source_name: "Ana", content: "Setup takes forever." }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const response = await fetchOutcomeEvidence("O-101");

    expect(response.result).toHaveLength(1);
    expect(response.result[0].content).toBe("Setup takes forever.");
    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/outcomes/O-101/evidence");
  });
});

describe("scoreOutcomes", () => {
  it("posts one item and returns its per-item result", async () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      async () =>
        new Response(
          JSON.stringify({
            ok: true,
            results: [
              {
                outcome_id: "O-101",
                importance: 9,
                satisfaction: 3,
                ok: true,
                outcome: { id: "O-101", importance: 9, satisfaction: 3, opportunity_score: 15 },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const response = await scoreOutcomes(
      [{ outcome_id: "O-101", importance: 9, satisfaction: 3 }],
      "http://mcp/mcp",
    );

    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/outcomes/score-batch");
    expect(String(fetchMock.mock.calls[0][0])).toContain("mcp_url=");
    expect(response.results[0]).toMatchObject({ outcome_id: "O-101", ok: true });
  });

  it("carries a refusal back on the item without throwing away the batch", async () => {
    mockJson({
      ok: true,
      results: [
        { outcome_id: "O-101", importance: 11, satisfaction: 3, ok: false, error: "out of range" },
      ],
    });

    const response = await scoreOutcomes(
      [{ outcome_id: "O-101", importance: 11, satisfaction: 3 }],
      "http://mcp/mcp",
    );

    expect(response.results[0].ok).toBe(false);
    expect(response.results[0].error).toBe("out of range");
  });

  it("sends a null pair so an unscored outcome can be restored", async () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      async () => new Response(JSON.stringify({ ok: true, results: [] }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await scoreOutcomes(
      [{ outcome_id: "O-101", importance: null, satisfaction: null }],
      "http://mcp/mcp",
    );

    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body).toEqual([{ outcome_id: "O-101", importance: null, satisfaction: null }]);
  });
});
