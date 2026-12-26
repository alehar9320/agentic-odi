import { afterEach, describe, expect, it, vi } from "vitest";

import type { RawSseEvent } from "../../api/sse";
import type { ChatMessage } from "../../types";
import { LocalDataService } from "../data/localDataService";
import { LocalMemoryService } from "../memory/localMemoryService";
import { MemoryLocalStore } from "../store/memoryStore";
import { ChatOrchestrator, isDeterministicCommand } from "./orchestrator";

function makeOrchestrator() {
  const store = new MemoryLocalStore();
  const data = new LocalDataService(store);
  const memory = new LocalMemoryService(store);
  return { orchestrator: new ChatOrchestrator(store, data, memory), store };
}

function collectEvents() {
  const events: RawSseEvent[] = [];
  return { events, onEvent: (event: RawSseEvent) => events.push(event) };
}

function requestFor(messages: ChatMessage[], assistantId = "a-1") {
  return {
    base_url: "",
    api_key: "",
    model: "",
    mcp_url: "http://localhost:8000/mcp",
    assistant_id: assistantId,
    messages,
  };
}

describe("isDeterministicCommand", () => {
  it("matches explicit canvas commands and avoids natural-language questions with show/board", () => {
    expect(isDeterministicCommand("add job Onboard customers")).toBe(true);
    expect(isDeterministicCommand("add outcome Minimize setup time importance 8 satisfaction 3")).toBe(true);
    expect(isDeterministicCommand("remember the customer hates long setup")).toBe(true);
    expect(isDeterministicCommand("render the opportunity board")).toBe(true);
    expect(isDeterministicCommand("show opportunity landscape")).toBe(true);

    expect(isDeterministicCommand("Can you show me how to frame an outcome?")).toBe(false);
    expect(isDeterministicCommand("What is on my board right now?")).toBe(false);
    expect(isDeterministicCommand("How do I prioritize underserved outcomes?")).toBe(false);
  });
});

describe("ChatOrchestrator browser-native mode", () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).LanguageModel;
    delete (globalThis as Record<string, unknown>).ai;
  });

  it("runs deterministic commands first even when browser LanguageModel is available", async () => {
    const create = vi.fn();
    (globalThis as Record<string, unknown>).LanguageModel = {
      availability: vi.fn().mockResolvedValue("available"),
      create,
    };

    const { orchestrator } = makeOrchestrator();
    const { events, onEvent } = collectEvents();
    await orchestrator.stream(
      requestFor([{ id: "u-1", parentId: null, role: "user", content: "add job Onboard customers" }]),
      onEvent,
    );

    expect(create).not.toHaveBeenCalled();
    expect(events.some((e) => e.event === "canvas_dirty")).toBe(true);
    expect(events.some((e) => e.event === "message")).toBe(true);
  });

  it("streams delta and terminal message (never token/done) and persists assistantId/parentId", async () => {
    const destroy = vi.fn();
    (globalThis as Record<string, unknown>).LanguageModel = {
      availability: vi.fn().mockResolvedValue("available"),
      create: vi.fn().mockResolvedValue({
        promptStreaming: async function* () {
          yield "Prioritize ";
          yield "underserved outcomes.";
        },
        destroy,
      }),
    };

    const { orchestrator, store } = makeOrchestrator();
    const { events, onEvent } = collectEvents();
    await orchestrator.stream(
      requestFor(
        [
          { id: "u-1", parentId: null, role: "user", content: "Can you show me how to frame an outcome?" },
        ],
        "a-1",
      ),
      onEvent,
    );

    expect(events.some((e) => e.event === "status" && e.data.phase === "streaming")).toBe(true);
    expect(events.some((e) => e.event === "token")).toBe(false);
    expect(events.some((e) => e.event === "done")).toBe(false);
    expect(events.some((e) => e.event === "tool" || e.event === "ui" || e.event === "canvas_dirty")).toBe(false);

    const deltas = events.filter((e) => e.event === "delta").map((e) => String(e.data.text));
    expect(deltas.join("")).toBe("Prioritize underserved outcomes.");
    const msg = events.find((e) => e.event === "message");
    expect(msg?.data.content).toBe("Prioritize underserved outcomes.");
    expect(destroy).toHaveBeenCalledOnce();

    const convId = String(events.find((e) => e.event === "conversation")?.data.id);
    const turns = await store.listTurns(convId);
    expect(turns).toHaveLength(2);
    const assistantTurn = turns.find((t) => t.role === "assistant");
    expect(assistantTurn?.content).toBe("Prioritize underserved outcomes.");
  });

  it("demotes empty model output and pre-output errors to deterministic offline reply", async () => {
    (globalThis as Record<string, unknown>).LanguageModel = {
      availability: vi.fn().mockResolvedValue("available"),
      create: vi.fn().mockResolvedValue({
        promptStreaming: async function* () {
          yield "";
        },
        destroy: vi.fn(),
      }),
    };

    const { orchestrator } = makeOrchestrator();
    const { events, onEvent } = collectEvents();
    await orchestrator.stream(
      requestFor([{ id: "u-1", parentId: null, role: "user", content: "How many jobs?" }]),
      onEvent,
    );

    expect(events.some((e) => e.event === "status" && e.data.phase === "offline")).toBe(true);
    const msg = events.find((e) => e.event === "message");
    expect(String(msg?.data.content)).toContain("canvas has 0 jobs");
  });

  it("emits error when browser model fails after emitting output", async () => {
    (globalThis as Record<string, unknown>).LanguageModel = {
      availability: vi.fn().mockResolvedValue("available"),
      create: vi.fn().mockResolvedValue({
        promptStreaming: async function* () {
          yield "Partial ";
          throw new Error("context limit exceeded");
        },
        destroy: vi.fn(),
      }),
    };

    const { orchestrator } = makeOrchestrator();
    const { events, onEvent } = collectEvents();
    await orchestrator.stream(
      requestFor([{ id: "u-1", parentId: null, role: "user", content: "How many jobs?" }]),
      onEvent,
    );

    expect(events.some((e) => e.event === "error")).toBe(true);
    expect(events.some((e) => e.event === "message")).toBe(false);
  });

  it("propagates AbortError", async () => {
    const controller = new AbortController();
    (globalThis as Record<string, unknown>).LanguageModel = {
      availability: vi.fn().mockResolvedValue("available"),
      create: vi.fn().mockResolvedValue({
        promptStreaming: async function* () {
          controller.abort();
          yield "ignored";
        },
        destroy: vi.fn(),
      }),
    };

    const { orchestrator } = makeOrchestrator();
    const { onEvent } = collectEvents();
    await expect(
      orchestrator.stream(
        requestFor([{ id: "u-1", parentId: null, role: "user", content: "How many jobs?" }]),
        onEvent,
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("emits additive tier SSE event and routes to WebGPU local model when ready", async () => {
    const store = new MemoryLocalStore();
    const data = new LocalDataService(store);
    const memory = new LocalMemoryService(store);
    const { BrowserLlmRouter } = await import("./localRouter");
    const router = new BrowserLlmRouter({
      detectBrowserModel: async () => "unavailable",
      probeWebGpuEligibility: async () => ({
        supported: true,
        autoEligible: true,
        saveData: false,
        lowMemory: false,
        lowQuota: false,
      }),
      webLlm: {
        loadedModelId: () => "SmolLM2-360M-Instruct-q4f16_1-MLC",
        isCached: async (id) => id === "SmolLM2-360M-Instruct-q4f16_1-MLC",
        load: async () => undefined,
        streamPrompt: async (opts) => {
          opts.onDelta("WebGPU ");
          opts.onDelta("answer.");
          return "WebGPU answer.";
        },
        unload: async () => undefined,
      },
    });
    await router.probeIdle();

    const orchestrator = new ChatOrchestrator(store, data, memory, router);
    const { events, onEvent } = collectEvents();
    await orchestrator.stream(
      requestFor([{ id: "u-1", parentId: null, role: "user", content: "How should I frame outcomes?" }]),
      onEvent,
    );

    const tierEvent = events.find((e) => e.event === "tier");
    expect(tierEvent?.data).toMatchObject({
      tier: "webgpu-starter",
      label: "On-device AI",
    });
    const msg = events.find((e) => e.event === "message");
    expect(msg?.data.content).toBe("WebGPU answer.");
  });

  it("notifies router of user prompt intent on non-command Level 1 turns", async () => {
    const store = new MemoryLocalStore();
    const data = new LocalDataService(store);
    const memory = new LocalMemoryService(store);
    const { BrowserLlmRouter } = await import("./localRouter");
    const router = new BrowserLlmRouter({
      detectBrowserModel: async () => "unavailable",
    });
    const spy = vi.spyOn(router, "notifyUserPromptIntent");
    const orchestrator = new ChatOrchestrator(store, data, memory, router);

    const { onEvent } = collectEvents();
    await orchestrator.stream(
      requestFor([{ id: "u-1", parentId: null, role: "user", content: "How do I interview users?" }]),
      onEvent,
    );

    expect(spy).toHaveBeenCalledOnce();
  });

  it("passes prior turns in history and only the latest user turn in prompt", async () => {
    const store = new MemoryLocalStore();
    const data = new LocalDataService(store);
    const memory = new LocalMemoryService(store);
    const { BrowserLlmRouter } = await import("./localRouter");
    const streamPrompt = vi.fn(async (opts: { prompt: string; history?: Array<{ role: string; content: string }>; onDelta: (d: string) => void }) => {
      opts.onDelta("Follow-up.");
      return "Follow-up.";
    });
    const router = new BrowserLlmRouter({
      detectBrowserModel: async () => "unavailable",
      probeWebGpuEligibility: async () => ({
        supported: true,
        autoEligible: true,
        saveData: false,
        lowMemory: false,
        lowQuota: false,
      }),
      webLlm: {
        loadedModelId: () => "SmolLM2-360M-Instruct-q4f16_1-MLC",
        isCached: async () => true,
        load: async () => undefined,
        streamPrompt,
        unload: async () => undefined,
      },
    });
    await router.probeIdle();
    const orchestrator = new ChatOrchestrator(store, data, memory, router);

    const { onEvent } = collectEvents();
    await orchestrator.stream(
      requestFor([
        { id: "u-1", parentId: null, role: "user", content: "First question" },
        { id: "a-1", parentId: "u-1", role: "assistant", content: "First answer" },
        { id: "u-2", parentId: "a-1", role: "user", content: "Latest question" },
      ]),
      onEvent,
    );

    expect(streamPrompt).toHaveBeenCalledOnce();
    const call = streamPrompt.mock.calls[0]?.[0];
    expect(call?.prompt).toBe("Latest question");
    expect(call?.history).toEqual([
      { role: "user", content: "First question" },
      { role: "assistant", content: "First answer" },
    ]);
  });
});
