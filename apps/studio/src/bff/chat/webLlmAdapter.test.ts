import { afterEach, describe, expect, it, vi } from "vitest";

import {
  probeWebGpuEligibility,
  WEBGPU_STARTER_MODEL,
  WEBGPU_STANDARD_MODEL,
  WebLlmAdapter,
  type WebLlmModuleLike,
} from "./webLlmAdapter";

describe("probeWebGpuEligibility", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reports unsupported when navigator.gpu is missing", async () => {
    vi.stubGlobal("navigator", {});
    const res = await probeWebGpuEligibility();
    expect(res.supported).toBe(false);
    expect(res.autoEligible).toBe(false);
  });

  it("blocks auto-warmup when saveData is true", async () => {
    vi.stubGlobal("navigator", {
      gpu: { requestAdapter: vi.fn().mockResolvedValue({}) },
      connection: { saveData: true },
      deviceMemory: 8,
    });
    const res = await probeWebGpuEligibility();
    expect(res.supported).toBe(true);
    expect(res.saveData).toBe(true);
    expect(res.autoEligible).toBe(false);
  });

  it("blocks auto-warmup when deviceMemory is below 4 GB", async () => {
    vi.stubGlobal("navigator", {
      gpu: { requestAdapter: vi.fn().mockResolvedValue({}) },
      deviceMemory: 2,
    });
    const res = await probeWebGpuEligibility();
    expect(res.supported).toBe(true);
    expect(res.lowMemory).toBe(true);
    expect(res.autoEligible).toBe(false);
  });

  it("blocks auto-warmup when storage quota is below 512 MB", async () => {
    vi.stubGlobal("navigator", {
      gpu: { requestAdapter: vi.fn().mockResolvedValue({}) },
      deviceMemory: 8,
      storage: {
        estimate: vi.fn().mockResolvedValue({ quota: 300 * 1024 * 1024, usage: 0 }),
      },
    });
    const res = await probeWebGpuEligibility();
    expect(res.supported).toBe(true);
    expect(res.lowQuota).toBe(true);
    expect(res.autoEligible).toBe(false);
  });

  it("marks autoEligible true on desktop WebGPU with sufficient memory and quota", async () => {
    vi.stubGlobal("navigator", {
      gpu: { requestAdapter: vi.fn().mockResolvedValue({}) },
      deviceMemory: 8,
      storage: {
        estimate: vi.fn().mockResolvedValue({ quota: 2 * 1024 * 1024 * 1024, usage: 0 }),
      },
    });
    const res = await probeWebGpuEligibility();
    expect(res.supported).toBe(true);
    expect(res.autoEligible).toBe(true);
  });
});

describe("WebLlmAdapter", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("isCached returns false without calling moduleLoader when no webllm cache exists", async () => {
    vi.stubGlobal("caches", {
      keys: vi.fn().mockResolvedValue(["studio-shell-abc123"]),
    });
    const loader = vi.fn();
    const adapter = new WebLlmAdapter(loader);
    expect(await adapter.isCached(WEBGPU_STARTER_MODEL.id)).toBe(false);
    expect(loader).not.toHaveBeenCalled();
  });

  it("loads model with clamped progress, streams deltas, and unloads on upgrade", async () => {
    const unloadFirst = vi.fn().mockResolvedValue(undefined);
    const unloadSecond = vi.fn().mockResolvedValue(undefined);
    const createCompletion = vi.fn().mockImplementation(async () => ({
      async *[Symbol.asyncIterator]() {
        yield { choices: [{ delta: { content: "Hello " } }] };
        yield { choices: [{ delta: { content: "world" } }] };
      },
    }));

    let loadCount = 0;
    const moduleLoader = vi.fn(async (): Promise<WebLlmModuleLike> => ({
      hasModelInCache: vi.fn().mockResolvedValue(true),
      CreateMLCEngine: vi.fn(async (_modelId, opts) => {
        loadCount += 1;
        opts?.initProgressCallback?.({ progress: 1.5, text: "done" });
        return {
          chat: { completions: { create: createCompletion } },
          unload: loadCount === 1 ? unloadFirst : unloadSecond,
        };
      }),
    }));

    const adapter = new WebLlmAdapter(moduleLoader);
    const fractions: number[] = [];
    await adapter.load(WEBGPU_STARTER_MODEL.id, (p) => fractions.push(p.fraction));
    expect(fractions).toEqual([1]);
    expect(adapter.loadedModelId()).toBe(WEBGPU_STARTER_MODEL.id);

    const deltas: string[] = [];
    const full = await adapter.streamPrompt({
      systemPrompt: "ODI",
      history: [{ role: "user", content: "prev" }],
      prompt: "hi",
      onDelta: (d) => deltas.push(d),
    });
    expect(deltas).toEqual(["Hello ", "world"]);
    expect(full).toBe("Hello world");

    await adapter.load(WEBGPU_STANDARD_MODEL.id);
    expect(unloadFirst).toHaveBeenCalledOnce();
    expect(adapter.loadedModelId()).toBe(WEBGPU_STANDARD_MODEL.id);
  });
});
