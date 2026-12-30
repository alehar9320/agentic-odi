import "fake-indexeddb/auto";

import { deleteDB } from "idb";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MemoryLocalStore } from "../store/memoryStore";
import { LocalDataService } from "../data/localDataService";
import { LocalMemoryService } from "../memory/localMemoryService";
import { DB_NAME } from "../store/migrations";
import { BrowserSecretStore, resetBrowserSecretStoreForTests } from "../secrets";
import { ChatOrchestrator } from "./orchestrator";
import type { ChatMessage } from "../../types";
import type { RawSseEvent } from "../../api/sse";

function makeBffWithMemory() {
  const store = new MemoryLocalStore();
  const data = new LocalDataService(store);
  const memory = new LocalMemoryService(store);
  return { orchestrator: new ChatOrchestrator(store, data, memory), store, memory };
}

function makeBff() {
  return makeBffWithMemory().orchestrator;
}

function collectEvents() {
  const events: RawSseEvent[] = [];
  return { events, onEvent: (event: RawSseEvent) => events.push(event) };
}

function lastUserMessage(content: string, id = "u-1"): ChatMessage {
  return { id, parentId: null, role: "user", content };
}

function streamRequest(content: string, id = "u-1") {
  return {
    base_url: "http://localhost:8001/v1",
    api_key: "local",
    model: "local",
    mcp_url: "http://localhost:8000/mcp",
    messages: [lastUserMessage(content, id)],
  };
}

describe("ChatOrchestrator deterministic mode", () => {
  it("answers about an empty canvas", async () => {
    const orchestrator = makeBff();
    const { events, onEvent } = collectEvents();
    await orchestrator.stream(streamRequest("how many jobs?"), onEvent);

    const messages = events.filter((e) => e.event === "message");
    expect(String(messages[messages.length - 1].data.content)).toContain("canvas has 0 jobs");
  });

  it("adds a job via the deterministic assistant", async () => {
    const orchestrator = makeBff();
    const { events, onEvent } = collectEvents();
    await orchestrator.stream(streamRequest("add job Onboard customers"), onEvent);

    const toolEvents = events.filter((e) => e.event === "tool");
    expect(toolEvents.some((e) => e.data.name === "create_job" && e.data.status === "running")).toBe(true);
    expect(toolEvents.some((e) => e.data.name === "create_job" && e.data.status === "ok")).toBe(true);
    const dirty = events.some((e) => e.event === "canvas_dirty");
    expect(dirty).toBe(true);
    const created = events.filter((e) => e.event === "message").map((e) => String(e.data.content));
    expect(created.some((c) => c.includes("Job \u201cOnboard customers\u201d created."))).toBe(true);
  });

  it("massages a conversational job description into a Job-to-be-Done", async () => {
    const orchestrator = makeBff();
    const { events, onEvent } = collectEvents();
    await orchestrator.stream(
      streamRequest("add job I need to reconcile supplier invoices before the close"),
      onEvent,
    );

    const created = events.filter((e) => e.event === "message").map((e) => String(e.data.content));
    expect(
      created.some((c) =>
        c.includes("Job \u201cReconcile supplier invoices before the close\u201d created."),
      ),
    ).toBe(true);
    expect(created.some((c) => c.includes("I need to"))).toBe(false);
  });

  it("adds an outcome and computes opportunity score", async () => {
    const orchestrator = makeBff();
    const { events, onEvent } = collectEvents();
    await orchestrator.stream(streamRequest("add job Onboard customers"), onEvent);
    await orchestrator.stream(streamRequest("add outcome Reduce setup time importance 8 satisfaction 3"), onEvent);

    const created = events.filter((e) => e.event === "message").map((e) => String(e.data.content));
    expect(created.some((c) => c.includes("opportunity 13"))).toBe(true);
  });

  it("saves to memory and emits a memory event", async () => {
    const orchestrator = makeBff();
    const { events, onEvent } = collectEvents();
    await orchestrator.stream(streamRequest("remember the customer hates long setup"), onEvent);

    const memoryEvents = events.filter((e) => e.event === "memory");
    expect(memoryEvents.length).toBeGreaterThan(0);
    const confirmed = events.filter((e) => e.event === "tool" && e.data.name === "remember" && e.data.status === "ok");
    expect(confirmed.length).toBe(1);
  });

  it("renders a valid opportunity board", async () => {
    const orchestrator = makeBff();
    const { events, onEvent } = collectEvents();
    await orchestrator.stream(streamRequest("add job Onboard customers"), onEvent);
    await orchestrator.stream(streamRequest("add outcome Reduce setup time importance 8 satisfaction 3"), onEvent);
    await orchestrator.stream(streamRequest("render the opportunity board"), onEvent);

    const uiEvents = events.filter((e) => e.event === "ui");
    expect(uiEvents.length).toBe(1);
    const spec = uiEvents[0].data.spec as { type: string; props: { outcomes: unknown[] } };
    expect(spec.type).toBe("opportunity-board");
    expect(spec.props.outcomes).toHaveLength(1);
    expect(spec.props.outcomes[0]).toMatchObject({
      statement: "Reduce setup time",
      importance: 8,
      satisfaction: 3,
      opportunityScore: 13,
    });
  });

  it("persists user and assistant turns with ids and parent links across reload", async () => {
    const { orchestrator, memory } = makeBffWithMemory();
    const firstTurn = collectEvents();
    await orchestrator.stream(
      { ...streamRequest("add job Onboard customers", "u-1"), assistant_id: "a-1" },
      firstTurn.onEvent,
    );

    const conversationId = String(
      firstTurn.events.find((e) => e.event === "conversation")?.data.id ?? "",
    );
    expect(conversationId).toBeTruthy();

    const secondTurn = collectEvents();
    await orchestrator.stream(
      {
        ...streamRequest("how many jobs?", "u-2"),
        conversation_id: conversationId,
        assistant_id: "a-2",
        messages: [
          { id: "u-1", parentId: null, role: "user", content: "add job Onboard customers" },
          {
            id: "a-1",
            parentId: "u-1",
            role: "assistant",
            content: "Job “Onboard customers” created.",
          },
          { id: "u-2", parentId: "a-1", role: "user", content: "how many jobs?" },
        ],
      },
      secondTurn.onEvent,
    );

    const reloaded = await memory.conversationTree(conversationId);
    expect(reloaded.head_id).toBe("a-2");
    expect(
      reloaded.messages.map((turn) => ({
        role: turn.role,
        message_id: turn.message_id,
        parent_id: turn.parent_id,
        content: turn.content,
      })),
    ).toEqual([
      {
        role: "user",
        message_id: "u-1",
        parent_id: null,
        content: "add job Onboard customers",
      },
      {
        role: "assistant",
        message_id: "a-1",
        parent_id: "u-1",
        content: "Job “Onboard customers” created.",
      },
      {
        role: "user",
        message_id: "u-2",
        parent_id: "a-1",
        content: "how many jobs?",
      },
      {
        role: "assistant",
        message_id: "a-2",
        parent_id: "u-2",
        content: expect.stringContaining("Your canvas has 1 job"),
      },
    ]);
  });

  it("persists deterministic fallback reply with user parent_id when endpoint is unreachable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );
    const { orchestrator, memory } = makeBffWithMemory();
    const { events, onEvent } = collectEvents();
    await orchestrator.stream(
      {
        ...streamRequest("how many jobs?", "u-fallback"),
        base_url: "http://127.0.0.1:11434/v1",
        api_key: "",
        model: "qwen3:8b",
        assistant_id: "a-fallback",
      },
      onEvent,
    );
    vi.unstubAllGlobals();

    const conversationId = String(
      events.find((e) => e.event === "conversation")?.data.id ?? "",
    );
    const reloaded = await memory.conversationTree(conversationId);
    const assistant = reloaded.messages.find((t) => t.role === "assistant");
    expect(assistant).toBeDefined();
    expect(assistant?.message_id).toBe("a-fallback");
    expect(assistant?.parent_id).toBe("u-fallback");
    expect(assistant?.content).toContain("Your canvas has 0 jobs");
  });
});

describe("ChatOrchestrator provider choice", () => {
  afterEach(async () => {
    vi.unstubAllGlobals();
    await resetBrowserSecretStoreForTests();
    await deleteDB(DB_NAME);
  });

  const firstPhase = (events: RawSseEvent[]) =>
    events.find((event) => event.event === "status")?.data.phase;

  it("calls an answer no model produced by its real name", async () => {
    const { events, onEvent } = collectEvents();
    await makeBff().stream(streamRequest("how many jobs?"), onEvent);

    expect(firstPhase(events)).toBe("offline");
  });

  it("tries a keyless model on the local network before admitting it cannot", async () => {
    // Ollama and LM Studio answer with no key at all, so the address is a real
    // endpoint and the turn starts as a model turn. But a hosted page cannot reach a
    // laptop's LAN address, and the person who typed it still deserves an answer.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );
    const { events, onEvent } = collectEvents();
    await makeBff().stream(
      {
        ...streamRequest("how many jobs?"),
        base_url: "http://127.0.0.1:11434/v1",
        api_key: "",
        model: "qwen3:8b",
      },
      onEvent,
    );

    expect(firstPhase(events)).toBe("streaming");
    const phases = events
      .filter((event) => event.event === "status")
      .map((event) => event.data.phase);
    expect(phases).toContain("offline");
    expect(events.some((event) => event.event === "error")).toBe(false);
    const message = events.find((event) => event.event === "message");
    expect(String(message?.data.content)).toMatch(/canvas has/);
  });

  it("reports an endpoint that answered rather than hiding it in a local draft", async () => {
    // A rejected key is a thing the person can fix. Papering over it with an answer
    // that came from their device would look like the model replied.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ error: { message: "Invalid API key" } }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    const { events, onEvent } = collectEvents();
    await makeBff().stream(
      {
        ...streamRequest("how many jobs?"),
        base_url: "https://api.example.com/v1",
        api_key: "sk-wrong",
        model: "gpt",
      },
      onEvent,
    );

    expect(events.some((event) => event.event === "error")).toBe(true);
    expect(events.some((event) => event.event === "message")).toBe(false);
  });

  it("sends the key this browser remembered to a public endpoint (#1285)", async () => {
    // Persisted settings never carry the model key, so a page loaded after a
    // reload arrives with the shipped placeholder. The key written before that
    // reload is the only credential the endpoint can get, and the issue's user
    // value is exactly that this turn answers with the person's model.
    const before = await BrowserSecretStore.open();
    await before.set("model-key", "sk-browser", { remember: true });
    before.close();

    const seen: Array<Record<string, string>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        seen.push((init?.headers ?? {}) as Record<string, string>);
        return new Response(
          'data: {"choices":[{"delta":{"content":"hello"},"finish_reason":"stop"}]}\n\n',
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }),
    );

    const { events, onEvent } = collectEvents();
    await makeBff().stream(
      {
        ...streamRequest("hello"),
        base_url: "https://api.example.com/v1",
        api_key: "local",
        model: "gpt",
      },
      onEvent,
    );

    expect(seen[0]?.Authorization).toBe("Bearer sk-browser");
    const message = events.find((event) => event.event === "message");
    expect(String(message?.data.content)).toBe("hello");
  });

  it("never sends a browser-held key over cleartext non-loopback HTTP while preserving keyless LAN endpoints", async () => {
    const before = await BrowserSecretStore.open();
    await before.set("model-key", "sk-browser", { remember: true });
    before.close();

    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        seen.push({
          url,
          headers: (init?.headers ?? {}) as Record<string, string>,
        });
        return new Response(
          'data: {"choices":[{"delta":{"content":"lan-ok"},"finish_reason":"stop"}]}\n\n',
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }),
    );

    // Non-loopback cleartext HTTP with empty key: never receives the secret,
    // and is not treated as configured.
    const { events: publicHttpEvents, onEvent: onPublicHttpEvent } = collectEvents();
    await makeBff().stream(
      {
        ...streamRequest("hello"),
        base_url: "http://api.example.com/v1",
        api_key: "",
        model: "gpt",
      },
      onPublicHttpEvent,
    );
    expect(seen).toHaveLength(0);
    expect(
      publicHttpEvents.find((event) => event.event === "tier")?.data.tier,
    ).not.toBe("endpoint");

    // Keyless LAN endpoint still runs as an endpoint without carrying the secret.
    const { events: lanEvents, onEvent: onLanEvent } = collectEvents();
    await makeBff().stream(
      {
        ...streamRequest("hello"),
        base_url: "http://192.168.1.40:11434/v1",
        api_key: "",
        model: "qwen3",
      },
      onLanEvent,
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]?.headers.Authorization).toBeUndefined();
    expect(String(lanEvents.find((event) => event.event === "message")?.data.content)).toBe(
      "lan-ok",
    );
  });
});

describe("ChatOrchestrator endpoint tool approvals", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function sseResponse(chunks: string[]): Response {
    const body = chunks.map((chunk) => `data: ${chunk}\n\n`).join("") + "data: [DONE]\n\n";
    return new Response(body, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
  }

  function toolCallChunk(name: string, args: Record<string, unknown>): string {
    return JSON.stringify({
      choices: [
        {
          delta: {
            tool_calls: [
              { index: 0, id: "call_1", function: { name, arguments: JSON.stringify(args) } },
            ],
          },
        },
      ],
    });
  }

  function contentChunk(text: string): string {
    return JSON.stringify({ choices: [{ delta: { content: text } }] });
  }

  async function seededOrchestrator() {
    const store = new MemoryLocalStore();
    const data = new LocalDataService(store);
    const memory = new LocalMemoryService(store);
    const orchestrator = new ChatOrchestrator(store, data, memory);
    const job = await data.createJob({ name: "Victim job" });
    return { data, orchestrator, job };
  }

  function stubEndpointToolCall(name: string, args: Record<string, unknown>): void {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls += 1;
        if (calls === 1) {
          return sseResponse([toolCallChunk(name, args)]);
        }
        return sseResponse([contentChunk("Done.")]);
      }),
    );
  }

  it("pauses on an acting tool until the person declines", async () => {
    const { data, orchestrator, job } = await seededOrchestrator();
    stubEndpointToolCall("delete_job", { job_id: job.id });
    const { events, onEvent } = collectEvents();

    const turn = orchestrator.stream(
      {
        ...streamRequest("delete the job please"),
        base_url: "https://api.example.com/v1",
        api_key: "sk-test",
        approvals: true,
      },
      onEvent,
    );

    await vi.waitFor(() => {
      expect(events.some((event) => event.event === "approval")).toBe(true);
    });
    // The gate is announced before anything runs.
    expect((await data.fetchCanvas()).jobs.map((candidate) => candidate.id)).toEqual([job.id]);
    const approval = events.find((event) => event.event === "approval");
    expect(approval?.data.name).toBe("delete_job");
    expect(String(approval?.data.prompt)).toContain("delete the job");

    expect(orchestrator.resolveApproval(String(approval?.data.id), false, "not now").ok).toBe(true);
    await turn;

    expect((await data.fetchCanvas()).jobs.map((candidate) => candidate.id)).toEqual([job.id]);
    expect(
      events.some(
        (event) =>
          event.event === "tool" && event.data.name === "delete_job" && event.data.status === "declined",
      ),
    ).toBe(true);
    expect(events.some((event) => event.event === "canvas_dirty")).toBe(false);
  });

  it("runs the acting tool once the person approves", async () => {
    const { data, orchestrator, job } = await seededOrchestrator();
    stubEndpointToolCall("delete_job", { job_id: job.id });
    const { events, onEvent } = collectEvents();

    const turn = orchestrator.stream(
      {
        ...streamRequest("delete the job please"),
        base_url: "https://api.example.com/v1",
        api_key: "sk-test",
        approvals: true,
      },
      onEvent,
    );

    await vi.waitFor(() => {
      expect(events.some((event) => event.event === "approval")).toBe(true);
    });
    const approval = events.find((event) => event.event === "approval");
    expect(orchestrator.resolveApproval(String(approval?.data.id), true).ok).toBe(true);
    await turn;

    expect((await data.fetchCanvas()).jobs).toHaveLength(0);
    expect(events.some((event) => event.event === "canvas_dirty")).toBe(true);
  });

  it("reports an approval id that is not waiting instead of faking success", async () => {
    const { orchestrator } = await seededOrchestrator();
    expect(orchestrator.resolveApproval("ap-404", true).ok).toBe(false);
  });

  it("still executes a read tool when approvals are on", async () => {
    const { orchestrator } = await seededOrchestrator();
    stubEndpointToolCall("get_canvas", {});
    const { events, onEvent } = collectEvents();

    await orchestrator.stream(
      {
        ...streamRequest("what is on the canvas?"),
        base_url: "https://api.example.com/v1",
        api_key: "sk-test",
        approvals: true,
      },
      onEvent,
    );

    expect(
      events.some(
        (event) =>
          event.event === "tool" && event.data.name === "get_canvas" && event.data.status === "ok",
      ),
    ).toBe(true);
  });

  it("executes mutating tool calls when approvals are off (existing default)", async () => {
    const { data, orchestrator, job } = await seededOrchestrator();
    stubEndpointToolCall("delete_job", { job_id: job.id });
    const { events, onEvent } = collectEvents();

    await orchestrator.stream(
      {
        ...streamRequest("delete the job please"),
        base_url: "https://api.example.com/v1",
        api_key: "sk-test",
      },
      onEvent,
    );

    expect((await data.fetchCanvas()).jobs).toEqual([]);
    expect(
      events.some(
        (event) =>
          event.event === "tool" && event.data.name === "delete_job" && event.data.status === "ok",
      ),
    ).toBe(true);
  });
});

describe("ChatOrchestrator endpoint malformed tool arguments", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function sseResponse(chunks: string[]): Response {
    const body = chunks.map((chunk) => `data: ${chunk}\n\n`).join("") + "data: [DONE]\n\n";
    return new Response(body, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
  }

  function toolCallChunk(name: string, rawArguments: string): string {
    return JSON.stringify({
      choices: [
        {
          delta: {
            tool_calls: [
              { index: 0, id: "call_1", function: { name, arguments: rawArguments } },
            ],
          },
        },
      ],
    });
  }

  function contentChunk(text: string): string {
    return JSON.stringify({ choices: [{ delta: { content: text } }] });
  }

  async function seededOrchestrator() {
    const store = new MemoryLocalStore();
    const data = new LocalDataService(store);
    const memory = new LocalMemoryService(store);
    const orchestrator = new ChatOrchestrator(store, data, memory);
    return { data, orchestrator };
  }

  function stubEndpointToolCall(name: string, rawArguments: string): void {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls += 1;
        if (calls === 1) {
          return sseResponse([toolCallChunk(name, rawArguments)]);
        }
        return sseResponse([contentChunk("Done.")]);
      }),
    );
  }

  function endpointRequest(content: string) {
    return {
      ...streamRequest(content),
      base_url: "https://api.example.com/v1",
      api_key: "sk-test",
    };
  }

  it("a truncated create_job call errors and creates nothing", async () => {
    const { data, orchestrator } = await seededOrchestrator();
    stubEndpointToolCall("create_job", '{"name": ');
    const { events, onEvent } = collectEvents();

    await orchestrator.stream(endpointRequest("create a job please"), onEvent);

    expect((await data.fetchCanvas()).jobs).toEqual([]);
    expect(events.some((event) => event.event === "canvas_dirty")).toBe(false);
    const errors = events.filter(
      (event) =>
        event.event === "tool" && event.data.name === "create_job" && event.data.status === "error",
    );
    expect(errors.length).toBe(1);
    expect(String(errors[0].data.preview)).toContain("malformed");
  });

  it("a non-object arguments payload errors and creates nothing", async () => {
    const { data, orchestrator } = await seededOrchestrator();
    stubEndpointToolCall("create_job", "[1, 2]");
    const { events, onEvent } = collectEvents();

    await orchestrator.stream(endpointRequest("create a job please"), onEvent);

    expect((await data.fetchCanvas()).jobs).toEqual([]);
    const errors = events.filter(
      (event) =>
        event.event === "tool" && event.data.name === "create_job" && event.data.status === "error",
    );
    expect(errors.length).toBe(1);
    expect(String(errors[0].data.preview)).toContain("JSON object");
  });

  it("a well-formed create_job call still executes", async () => {
    const { data, orchestrator } = await seededOrchestrator();
    stubEndpointToolCall("create_job", '{"name": "Real job"}');
    const { events, onEvent } = collectEvents();

    await orchestrator.stream(endpointRequest("create a job please"), onEvent);

    const jobs = (await data.fetchCanvas()).jobs;
    expect(jobs).toHaveLength(1);
    expect(jobs[0].name).toBe("Real job");
    expect(
      events.some(
        (event) =>
          event.event === "tool" && event.data.name === "create_job" && event.data.status === "ok",
      ),
    ).toBe(true);
  });

  it("massages a conversational create_job name before storing it", async () => {
    const { data, orchestrator } = await seededOrchestrator();
    stubEndpointToolCall(
      "create_job",
      '{"name": "We really want to ship a hotfix without breaking the rollout"}',
    );
    const { events, onEvent } = collectEvents();

    await orchestrator.stream(endpointRequest("create a job please"), onEvent);

    const jobs = (await data.fetchCanvas()).jobs;
    expect(jobs.some((job) => job.name === "Ship a hotfix without breaking the rollout")).toBe(
      true,
    );
    expect(jobs.some((job) => (job.name ?? "").includes("We really want"))).toBe(false);
    expect(
      events.some(
        (event) =>
          event.event === "tool" && event.data.name === "create_job" && event.data.status === "ok",
      ),
    ).toBe(true);
  });
});

describe("ChatOrchestrator plain first sentence", () => {
  function makeBffWithData() {
    const store = new MemoryLocalStore();
    const data = new LocalDataService(store);
    const memory = new LocalMemoryService(store);
    return { orchestrator: new ChatOrchestrator(store, data, memory), data };
  }

  const assistantMessages = (events: RawSseEvent[]): string[] =>
    events.filter((e) => e.event === "message").map((e) => String(e.data.content));

  it("saves a plain first sentence as the first job", async () => {
    const { orchestrator, data } = makeBffWithData();
    const createJob = vi.spyOn(data, "createJob");
    const { events, onEvent } = collectEvents();

    await orchestrator.stream(
      streamRequest("Reconcile invoices without manual effort every Friday"),
      onEvent,
    );

    expect(createJob).toHaveBeenCalledTimes(1);
    expect(createJob).toHaveBeenCalledWith({
      name: "Reconcile invoices without manual effort every Friday",
    });
    const toolEvents = events.filter((e) => e.event === "tool");
    for (const name of ["get_canvas", "create_job"]) {
      expect(toolEvents.some((e) => e.data.name === name && e.data.status === "running")).toBe(true);
      expect(toolEvents.some((e) => e.data.name === name && e.data.status === "ok")).toBe(true);
    }
    expect(events.some((e) => e.event === "canvas_dirty")).toBe(true);
    const messages = assistantMessages(events);
    const reply = messages[messages.length - 1];
    expect(reply).toBe(
      "Saved \u201cReconcile invoices without manual effort every Friday\u201d as your first job. Next: add a step or capture an outcome when you're ready.",
    );
    expect(reply).not.toMatch(/opportunity/i);
    expect(reply).not.toMatch(/\d/);
  });

  it("keeps the canvas summary for a question", async () => {
    const { orchestrator, data } = makeBffWithData();
    const createJob = vi.spyOn(data, "createJob");
    const { events, onEvent } = collectEvents();

    await orchestrator.stream(streamRequest("What is the weather tomorrow?"), onEvent);

    expect(createJob).not.toHaveBeenCalled();
    expect(assistantMessages(events).join("\n")).toContain(
      "Your canvas has 0 jobs, 0 steps, and 0 outcomes.",
    );
  });

  it("keeps the canvas summary for a one-word message", async () => {
    const { orchestrator, data } = makeBffWithData();
    const createJob = vi.spyOn(data, "createJob");
    const { events, onEvent } = collectEvents();

    await orchestrator.stream(streamRequest("Hi"), onEvent);

    expect(createJob).not.toHaveBeenCalled();
    expect(assistantMessages(events).join("\n")).toContain("canvas has 0 jobs");
  });

  it("does not create a second job from a plain sentence", async () => {
    const { orchestrator, data } = makeBffWithData();
    await orchestrator.stream(streamRequest("add job Onboard customers"), collectEvents().onEvent);
    const createJob = vi.spyOn(data, "createJob");
    const { events, onEvent } = collectEvents();

    await orchestrator.stream(
      streamRequest("Reconcile invoices without manual effort every Friday"),
      onEvent,
    );

    expect(createJob).not.toHaveBeenCalled();
    expect(assistantMessages(events).join("\n")).toContain("canvas has 1 job");
  });

  it("caps a long first sentence at a word boundary", async () => {
    const { orchestrator, data } = makeBffWithData();
    const createJob = vi.spyOn(data, "createJob");
    const { events, onEvent } = collectEvents();

    const long =
      "Reconcile every supplier invoice before the monthly close without chasing approvers by email";
    await orchestrator.stream(streamRequest(long), onEvent);

    expect(createJob).toHaveBeenCalledTimes(1);
    const name = createJob.mock.calls[0][0].name;
    expect(name.length).toBeLessThanOrEqual(64);
    const words = long.split(/\s+/);
    expect(words).toContain(name.split(/\s+/).pop());
    expect(assistantMessages(events).join("\n")).toContain(`Saved \u201c${name}\u201d as your first job.`);
  });

  it("keeps the board reply for a show request", async () => {
    const { orchestrator, data } = makeBffWithData();
    const createJob = vi.spyOn(data, "createJob");
    const { events, onEvent } = collectEvents();

    await orchestrator.stream(streamRequest("Show me the board"), onEvent);

    expect(createJob).not.toHaveBeenCalled();
    expect(assistantMessages(events).join("\n")).toContain(
      "Add an outcome first, then I can render the opportunity board.",
    );
  });
});
