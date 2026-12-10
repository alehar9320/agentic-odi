/**
 * Lazy WebGPU in-browser LLM adapter over `@mlc-ai/web-llm`.
 *
 * `@mlc-ai/web-llm` is ONLY ever loaded via dynamic `import()` inside `load()`
 * or `isCached()` (and `isCached()` short-circuits on `caches.keys()` when no
 * WebLLM cache exists), so zero bytes are added to the cold bundle or initial
 * Service Worker precache.
 */

import type { PromptHistoryTurn } from "./browserModel";

export interface LocalWebGpuModelSpec {
  id: string;
  label: string;
  tier: "webgpu-starter" | "webgpu-standard";
  approxMb: number;
  minMemoryGb: number;
}

export const WEBGPU_STARTER_MODEL: LocalWebGpuModelSpec = {
  id: "SmolLM2-360M-Instruct-q4f16_1-MLC",
  label: "SmolLM2 360M",
  tier: "webgpu-starter",
  approxMb: 220,
  minMemoryGb: 4,
};

export const WEBGPU_STANDARD_MODEL: LocalWebGpuModelSpec = {
  id: "Qwen2.5-0.5B-Instruct-q4f16_1-MLC",
  label: "Qwen2.5 0.5B",
  tier: "webgpu-standard",
  approxMb: 380,
  minMemoryGb: 4,
};

export interface WebGpuEligibility {
  supported: boolean;
  autoEligible: boolean;
  saveData: boolean;
  lowMemory: boolean;
  lowQuota: boolean;
  reason?: string;
}

const MIN_AUTO_MEMORY_GB = 4;
const MIN_FREE_QUOTA_BYTES = 512 * 1024 * 1024;

export async function probeWebGpuEligibility(): Promise<WebGpuEligibility> {
  const nav =
    typeof navigator !== "undefined"
      ? (navigator as Navigator & {
          gpu?: { requestAdapter?: () => Promise<unknown> };
          connection?: { saveData?: boolean; effectiveType?: string };
          deviceMemory?: number;
        })
      : undefined;

  if (!nav?.gpu || typeof nav.gpu.requestAdapter !== "function") {
    return {
      supported: false,
      autoEligible: false,
      saveData: false,
      lowMemory: false,
      lowQuota: false,
      reason: "WebGPU is not available in this browser.",
    };
  }

  let adapter: unknown;
  try {
    adapter = await nav.gpu.requestAdapter();
  } catch {
    adapter = null;
  }
  if (!adapter) {
    return {
      supported: false,
      autoEligible: false,
      saveData: false,
      lowMemory: false,
      lowQuota: false,
      reason: "No WebGPU graphics adapter is available on this device.",
    };
  }

  const saveData = Boolean(
    nav.connection?.saveData ||
      nav.connection?.effectiveType === "slow-2g" ||
      nav.connection?.effectiveType === "2g",
  );
  const lowMemory =
    typeof nav.deviceMemory === "number" && nav.deviceMemory < MIN_AUTO_MEMORY_GB;

  let lowQuota = false;
  if (typeof nav.storage?.estimate === "function") {
    try {
      const est = await nav.storage.estimate();
      if (typeof est.quota === "number") {
        const free = est.quota - (est.usage ?? 0);
        if (free < MIN_FREE_QUOTA_BYTES) {
          lowQuota = true;
        }
      }
    } catch {
      /* ignore estimate failures */
    }
  }

  const autoEligible = !saveData && !lowMemory && !lowQuota;
  const reason = saveData
    ? "Data Saver is enabled."
    : lowMemory
      ? "Device memory is below 4 GB."
      : lowQuota
        ? "Available browser storage is below 512 MB."
        : undefined;

  return {
    supported: true,
    autoEligible,
    saveData,
    lowMemory,
    lowQuota,
    ...(reason ? { reason } : {}),
  };
}

export interface WebLlmEngineLike {
  chat: {
    completions: {
      create: (req: {
        messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
        stream: true;
        temperature?: number;
        max_tokens?: number;
      }) => Promise<AsyncIterable<{ choices?: Array<{ delta?: { content?: string | null } }> }>>;
    };
  };
  unload?: () => Promise<void>;
}

export interface WebLlmModuleLike {
  hasModelInCache?: (modelId: string) => Promise<boolean>;
  CreateMLCEngine: (
    modelId: string,
    options?: {
      initProgressCallback?: (report: { progress: number; text: string }) => void;
    },
  ) => Promise<WebLlmEngineLike>;
}

const defaultModuleLoader = (): Promise<WebLlmModuleLike> =>
  import("@mlc-ai/web-llm") as unknown as Promise<WebLlmModuleLike>;

export class WebLlmAdapter {
  private engine: WebLlmEngineLike | null = null;
  private activeModelId: string | null = null;
  private loadingPromise: Promise<void> | null = null;

  constructor(private readonly moduleLoader: () => Promise<WebLlmModuleLike> = defaultModuleLoader) {}

  loadedModelId(): string | null {
    return this.activeModelId;
  }

  async isCached(modelId: string): Promise<boolean> {
    if (typeof caches === "undefined" || typeof caches.keys !== "function") {
      return false;
    }
    try {
      const keys = await caches.keys();
      const hasWebLlmCache = keys.some((k) => k.toLowerCase().includes("webllm"));
      if (!hasWebLlmCache) {
        return false;
      }
      const mod = await this.moduleLoader();
      if (typeof mod.hasModelInCache === "function") {
        return await mod.hasModelInCache(modelId);
      }
      return false;
    } catch {
      return false;
    }
  }

  async load(
    modelId: string,
    onProgress?: (report: { fraction: number; text: string }) => void,
  ): Promise<void> {
    if (this.engine && this.activeModelId === modelId) {
      return;
    }
    if (this.loadingPromise) {
      await this.loadingPromise;
      if (this.engine && this.activeModelId === modelId) {
        return;
      }
    }

    this.loadingPromise = (async () => {
      if (this.engine && this.activeModelId !== modelId) {
        await this.unload();
      }
      const mod = await this.moduleLoader();
      const engine = await mod.CreateMLCEngine(modelId, {
        initProgressCallback: (report) => {
          const fraction = Math.max(0, Math.min(1, Number(report.progress) || 0));
          onProgress?.({ fraction, text: report.text || "" });
        },
      });
      this.engine = engine;
      this.activeModelId = modelId;
    })();

    try {
      await this.loadingPromise;
    } finally {
      this.loadingPromise = null;
    }
  }

  async streamPrompt(options: {
    systemPrompt: string;
    history?: PromptHistoryTurn[];
    prompt: string;
    signal?: AbortSignal;
    onDelta: (delta: string) => void;
  }): Promise<string> {
    if (!this.engine) {
      throw new Error("On-device WebGPU model is not loaded.");
    }
    if (options.signal?.aborted) {
      const err = new Error("Aborted");
      err.name = "AbortError";
      throw err;
    }

    const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
      { role: "system", content: options.systemPrompt },
      ...(options.history ?? []),
      { role: "user", content: options.prompt },
    ];

    const stream = await this.engine.chat.completions.create({
      messages,
      stream: true,
      temperature: 0.4,
      max_tokens: 512,
    });

    let accumulated = "";
    for await (const chunk of stream) {
      if (options.signal?.aborted) {
        const err = new Error("Aborted");
        err.name = "AbortError";
        throw err;
      }
      const delta = chunk.choices?.[0]?.delta?.content ?? "";
      if (delta) {
        accumulated += delta;
        options.onDelta(delta);
      }
    }
    return accumulated;
  }

  async unload(): Promise<void> {
    const current = this.engine;
    this.engine = null;
    this.activeModelId = null;
    if (current?.unload) {
      try {
        await current.unload();
      } catch {
        /* ignore unload errors */
      }
    }
  }
}
