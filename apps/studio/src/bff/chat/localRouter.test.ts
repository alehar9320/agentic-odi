import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BrowserLlmRouter } from "./localRouter";
import { WEBGPU_STANDARD_MODEL, WEBGPU_STARTER_MODEL, type WebGpuEligibility } from "./webLlmAdapter";

function makeDeps(overrides?: {
  browserAvailability?: "available" | "downloadable" | "downloading" | "unavailable";
  eligibility?: WebGpuEligibility;
  cachedModels?: string[];
  loadImpl?: (modelId: string, onProgress?: (p: { fraction: number; text: string }) => void) => Promise<void>;
  streamImpl?: (opts: { onDelta: (d: string) => void }) => Promise<string>;
}) {
  let loaded: string | null = null;
  const cached = new Set(overrides?.cachedModels ?? []);
  const eligibility: WebGpuEligibility = overrides?.eligibility ?? {
    supported: true,
    autoEligible: true,
    saveData: false,
    lowMemory: false,
    lowQuota: false,
  };

  return {
    detectBrowserModel: vi.fn(async () => overrides?.browserAvailability ?? "unavailable"),
    warmBrowserModel: vi.fn(async () => "available" as const),
    streamBrowserModelPrompt: vi.fn(async (opts: { onDelta?: (d: string) => void }) => {
      opts.onDelta?.("Chrome reply");
      return "Chrome reply";
    }),
    probeWebGpuEligibility: vi.fn(async () => eligibility),
    webLlm: {
      loadedModelId: () => loaded,
      isCached: vi.fn(async (id: string) => cached.has(id)),
      load: vi.fn(async (id: string, onProgress?: (p: { fraction: number; text: string }) => void) => {
        if (overrides?.loadImpl) {
          await overrides.loadImpl(id, onProgress);
        } else {
          onProgress?.({ fraction: 0.5, text: "loading" });
          onProgress?.({ fraction: 1, text: "ready" });
        }
        loaded = id;
      }),
      streamPrompt: vi.fn(async (opts: { onDelta: (d: string) => void }) => {
        if (overrides?.streamImpl) {
          return overrides.streamImpl(opts);
        }
        opts.onDelta("WebGPU reply");
        return "WebGPU reply";
      }),
      unload: vi.fn(async () => {
        loaded = null;
      }),
    },
  };
}

describe("BrowserLlmRouter", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it("stays at Level 1 (Built-in assistant) on cold boot when uncached", async () => {
    const deps = makeDeps();
    const router = new BrowserLlmRouter(deps);
    const snap = await router.probeIdle();

    expect(snap.level).toBe(1);
    expect(snap.shortLabel).toBe("Built-in assistant");
    expect(snap.activeTier).toBe("deterministic");
    expect(deps.webLlm.load).not.toHaveBeenCalled();
  });

  it("auto-warms cached WebGPU model on idle without downloading", async () => {
    const deps = makeDeps({ cachedModels: [WEBGPU_STARTER_MODEL.id] });
    const router = new BrowserLlmRouter(deps);
    const snap = await router.probeIdle();

    expect(deps.webLlm.load).toHaveBeenCalledWith(WEBGPU_STARTER_MODEL.id, expect.any(Function));
    expect(snap.level).toBe(2);
    expect(snap.shortLabel).toBe("On-device AI");
    expect(snap.activeTier).toBe("webgpu-starter");
  });

  it("uses Browser AI immediately when Chrome LanguageModel is available", async () => {
    const deps = makeDeps({ browserAvailability: "available" });
    const router = new BrowserLlmRouter(deps);
    const snap = await router.probeIdle();

    expect(snap.level).toBe(2);
    expect(snap.shortLabel).toBe("Browser AI");
    expect(snap.activeTier).toBe("browser-native");
  });

  it("triggers background starter warm-up on first non-command user prompt when eligible", async () => {
    const deps = makeDeps();
    const router = new BrowserLlmRouter(deps);
    await router.probeIdle();

    router.notifyUserPromptIntent();
    await vi.waitFor(() => {
      expect(router.getSnapshot().activeTier).toBe("webgpu-starter");
    });
    expect(deps.webLlm.load).toHaveBeenCalledWith(WEBGPU_STARTER_MODEL.id, expect.any(Function));
  });

  it("does NOT auto-warm when saveData is true, but allows explicit warmStarter()", async () => {
    const deps = makeDeps({
      eligibility: {
        supported: true,
        autoEligible: false,
        saveData: true,
        lowMemory: false,
        lowQuota: false,
        reason: "Data Saver is enabled.",
      },
    });
    const router = new BrowserLlmRouter(deps);
    const snap = await router.probeIdle();
    expect(snap.blockReason).toBe("save-data");

    router.notifyUserPromptIntent();
    expect(deps.webLlm.load).not.toHaveBeenCalled();

    await router.warmStarter();
    expect(router.getSnapshot().activeTier).toBe("webgpu-starter");
  });

  it("supports explicit 1-click upgrade to On-device AI+ (Level 3)", async () => {
    const deps = makeDeps({ cachedModels: [WEBGPU_STARTER_MODEL.id] });
    const router = new BrowserLlmRouter(deps);
    await router.probeIdle();

    await router.upgradeToStandard();
    const snap = router.getSnapshot();
    expect(snap.level).toBe(3);
    expect(snap.shortLabel).toBe("On-device AI+");
    expect(snap.activeTier).toBe("webgpu-standard");
    expect(deps.webLlm.load).toHaveBeenCalledWith(WEBGPU_STANDARD_MODEL.id, expect.any(Function));
  });

  it("records honest unavailable detail and stays at Level 1 when load fails", async () => {
    const deps = makeDeps({
      loadImpl: async () => {
        throw new Error("WebGPU shader compilation failed");
      },
    });
    const router = new BrowserLlmRouter(deps);
    await router.probeIdle();
    await router.warmStarter();

    const snap = router.getSnapshot();
    expect(snap.activeTier).toBe("deterministic");
    expect(snap.warmup.phase).toBe("unavailable");
    expect(snap.warmup.detail).toContain("WebGPU shader compilation failed");
  });

  it("does not auto-download on Data Saver even when notifyUserPromptIntent runs before probeIdle", async () => {
    const deps = makeDeps({
      eligibility: {
        supported: true,
        autoEligible: false,
        saveData: true,
        lowMemory: false,
        lowQuota: false,
        reason: "Data Saver is enabled.",
      },
    });
    const router = new BrowserLlmRouter(deps);

    router.notifyUserPromptIntent();
    await new Promise((r) => setTimeout(r, 20));

    expect(deps.webLlm.load).not.toHaveBeenCalled();
    expect(router.getSnapshot().blockReason).toBe("save-data");
  });

  it("keeps phase paused and unloads late-resolving engine when Pause is clicked mid-download", async () => {
    let resolveLoad!: () => void;
    let emitProgress!: (p: { fraction: number; text: string }) => void;
    const deps = makeDeps({
      loadImpl: (_modelId, onProgress) =>
        new Promise<void>((resolve) => {
          emitProgress = onProgress!;
          resolveLoad = resolve;
        }),
    });
    const router = new BrowserLlmRouter(deps);
    await router.probeIdle();

    const warming = router.warmStarter();
    await new Promise((r) => setTimeout(r, 0));
    expect(router.getSnapshot().warmup.phase).toBe("downloading");

    router.setAutoWarmup(false);
    expect(router.getSnapshot().warmup.phase).toBe("paused");

    emitProgress({ fraction: 0.75, text: "late progress" });
    expect(router.getSnapshot().warmup.phase).toBe("paused");

    resolveLoad();
    await warming;
    expect(router.getSnapshot().warmup.phase).toBe("paused");
    expect(router.getSnapshot().activeTier).toBe("deterministic");
    expect(deps.webLlm.unload).toHaveBeenCalledTimes(2);
  });

  it("does not unload the restarted engine when Pause is followed immediately by warmStarter()", async () => {
    let resolveLoad!: () => void;
    let inFlightLoad: Promise<void> | null = null;
    const deps = makeDeps({
      loadImpl: () => {
        if (!inFlightLoad) {
          inFlightLoad = new Promise<void>((resolve) => {
            resolveLoad = resolve;
          });
        }
        return inFlightLoad;
      },
    });
    const router = new BrowserLlmRouter(deps);
    await router.probeIdle();

    const firstWarm = router.warmStarter();
    await new Promise((r) => setTimeout(r, 0));
    expect(router.getSnapshot().warmup.phase).toBe("downloading");

    router.setAutoWarmup(false);
    expect(router.getSnapshot().warmup.phase).toBe("paused");
    expect(deps.webLlm.unload).toHaveBeenCalledTimes(1);

    const restartedWarm = router.warmStarter();
    await new Promise((r) => setTimeout(r, 0));
    expect(router.getSnapshot().warmup.phase).toBe("downloading");

    resolveLoad();
    await Promise.all([firstWarm, restartedWarm]);

    expect(router.getSnapshot().warmup.phase).toBe("ready");
    expect(router.getSnapshot().activeTier).toBe("webgpu-starter");
    expect(deps.webLlm.loadedModelId()).toBe(WEBGPU_STARTER_MODEL.id);
    expect(deps.webLlm.unload).toHaveBeenCalledTimes(1);
  });
});
