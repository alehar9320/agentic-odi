/**
 * Progressive Browser-Local LLM Router.
 *
 * Manages the local intelligence ladder on any device with zero API keys or sidecar:
 *   Level 1: deterministic ("Built-in assistant") — instant ODI commands & structured help
 *   Level 2: browser-native ("Browser AI") or webgpu-starter ("On-device AI", ~220 MB)
 *   Level 3: webgpu-standard ("On-device AI+", ~380 MB, 1-click user opt-in)
 *   Level 4: endpoint (configured OpenAI-compatible API or reachable sidecar)
 */

import {
  detectBrowserModel,
  streamBrowserModelPrompt,
  warmBrowserModel,
  type BrowserModelAvailability,
  type PromptHistoryTurn,
} from "./browserModel";
import {
  probeWebGpuEligibility,
  WEBGPU_STANDARD_MODEL,
  WEBGPU_STARTER_MODEL,
  WebLlmAdapter,
  type WebGpuEligibility,
} from "./webLlmAdapter";

export type IntelligenceTierId =
  | "deterministic"
  | "browser-native"
  | "webgpu-starter"
  | "webgpu-standard"
  | "endpoint";

export type WarmupPhase =
  | "idle"
  | "checking"
  | "downloading"
  | "ready"
  | "paused"
  | "unavailable";

export type AutoBlockReason = "save-data" | "low-memory" | "low-quota" | "no-webgpu" | null;

export interface RouterSnapshot {
  activeTier: Exclude<IntelligenceTierId, "endpoint">;
  level: 1 | 2 | 3;
  shortLabel: string;
  expectation: string;
  modelId: string | null;
  warmup: {
    phase: WarmupPhase;
    targetLabel: string | null;
    progress: number;
    detail: string | null;
  };
  canWarmStarter: boolean;
  canUpgradeStandard: boolean;
  autoWarmupEnabled: boolean;
  blockReason: AutoBlockReason;
}

export interface ResolvedRoute {
  tier: IntelligenceTierId;
  label: string;
  model: string | null;
  reason: string;
}

interface RouterDeps {
  detectBrowserModel: typeof detectBrowserModel;
  warmBrowserModel: typeof warmBrowserModel;
  streamBrowserModelPrompt: typeof streamBrowserModelPrompt;
  probeWebGpuEligibility: typeof probeWebGpuEligibility;
  webLlm: Pick<WebLlmAdapter, "loadedModelId" | "isCached" | "load" | "streamPrompt" | "unload">;
}

const PREF_KEY = "agentic-odi:local-llm-pref";

function readAutoPref(): boolean {
  try {
    if (typeof localStorage === "undefined") {
      return true;
    }
    return localStorage.getItem(PREF_KEY) !== "paused";
  } catch {
    return true;
  }
}

function writeAutoPref(enabled: boolean): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(PREF_KEY, enabled ? "auto" : "paused");
    }
  } catch {
    /* ignore storage errors */
  }
}

function expectationFor(tier: Exclude<IntelligenceTierId, "endpoint">): string {
  switch (tier) {
    case "browser-native":
      return "Prose answers run privately using your browser’s built-in AI. Canvas edits still use explicit commands (add job, add outcome).";
    case "webgpu-starter":
      return "Prose answers run privately on this device via WebGPU. Canvas edits still use explicit commands (add job, add outcome).";
    case "webgpu-standard":
      return "Prose answers run privately on this device with the larger local model. Canvas edits still use explicit commands.";
    default:
      return "Instant built-in ODI commands (add job, add outcome, remember) and structured guidance. No external model connected.";
  }
}

function labelFor(tier: Exclude<IntelligenceTierId, "endpoint">): string {
  switch (tier) {
    case "browser-native":
      return "Browser AI";
    case "webgpu-starter":
      return "On-device AI";
    case "webgpu-standard":
      return "On-device AI+";
    default:
      return "Built-in assistant";
  }
}

function levelFor(tier: Exclude<IntelligenceTierId, "endpoint">): 1 | 2 | 3 {
  if (tier === "webgpu-standard") return 3;
  if (tier === "browser-native" || tier === "webgpu-starter") return 2;
  return 1;
}

export class BrowserLlmRouter {
  private readonly deps: RouterDeps;
  private readonly listeners = new Set<() => void>();
  private browserAvail: BrowserModelAvailability = "unavailable";
  private webGpu: WebGpuEligibility | null = null;
  private snapshot: RouterSnapshot;
  private probePromise: Promise<RouterSnapshot> | null = null;
  private loadGeneration = 0;

  constructor(deps?: Partial<RouterDeps>) {
    this.deps = {
      detectBrowserModel: deps?.detectBrowserModel ?? detectBrowserModel,
      warmBrowserModel: deps?.warmBrowserModel ?? warmBrowserModel,
      streamBrowserModelPrompt: deps?.streamBrowserModelPrompt ?? streamBrowserModelPrompt,
      probeWebGpuEligibility: deps?.probeWebGpuEligibility ?? probeWebGpuEligibility,
      webLlm: deps?.webLlm ?? new WebLlmAdapter(),
    };
    const auto = readAutoPref();
    this.snapshot = {
      activeTier: "deterministic",
      level: 1,
      shortLabel: "Built-in assistant",
      expectation: expectationFor("deterministic"),
      modelId: null,
      warmup: {
        phase: auto ? "idle" : "paused",
        targetLabel: null,
        progress: 0,
        detail: null,
      },
      canWarmStarter: false,
      canUpgradeStandard: false,
      autoWarmupEnabled: auto,
      blockReason: null,
    };
  }

  getSnapshot(): RouterSnapshot {
    return this.snapshot;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  private update(patch: Partial<RouterSnapshot>): RouterSnapshot {
    const prev = this.snapshot;
    const activeTier = patch.activeTier ?? prev.activeTier;
    const next: RouterSnapshot = {
      ...prev,
      ...patch,
      activeTier,
      level: levelFor(activeTier),
      shortLabel: labelFor(activeTier),
      expectation: expectationFor(activeTier),
    };
    if (
      next.activeTier === prev.activeTier &&
      next.level === prev.level &&
      next.shortLabel === prev.shortLabel &&
      next.expectation === prev.expectation &&
      next.modelId === prev.modelId &&
      next.canWarmStarter === prev.canWarmStarter &&
      next.canUpgradeStandard === prev.canUpgradeStandard &&
      next.autoWarmupEnabled === prev.autoWarmupEnabled &&
      next.blockReason === prev.blockReason &&
      next.warmup.phase === prev.warmup.phase &&
      next.warmup.targetLabel === prev.warmup.targetLabel &&
      next.warmup.progress === prev.warmup.progress &&
      next.warmup.detail === prev.warmup.detail
    ) {
      return prev;
    }
    this.snapshot = next;
    this.emit();
    return this.snapshot;
  }

  async probeIdle(): Promise<RouterSnapshot> {
    if (this.probePromise) {
      return this.probePromise;
    }
    this.probePromise = (async () => {
      this.browserAvail = await this.deps.detectBrowserModel();
      if (this.browserAvail === "available") {
        return this.update({
          activeTier: "browser-native",
          modelId: "browser-native",
          warmup: { phase: "ready", targetLabel: "Browser AI", progress: 1, detail: null },
          canWarmStarter: false,
          canUpgradeStandard: false,
          blockReason: null,
        });
      }

      this.webGpu = await this.deps.probeWebGpuEligibility();
      const blockReason: AutoBlockReason = !this.webGpu.supported
        ? "no-webgpu"
        : this.webGpu.saveData
          ? "save-data"
          : this.webGpu.lowMemory
            ? "low-memory"
            : this.webGpu.lowQuota
              ? "low-quota"
              : null;

      const canWarmStarter =
        this.browserAvail === "downloadable" || Boolean(this.webGpu.supported);
      const canUpgradeStandard = Boolean(this.webGpu.supported && !this.webGpu.lowMemory);

      if (this.webGpu.supported) {
        if (await this.deps.webLlm.isCached(WEBGPU_STANDARD_MODEL.id)) {
          await this.loadWebLlmModel(WEBGPU_STANDARD_MODEL.id, "webgpu-standard", WEBGPU_STANDARD_MODEL.label);
          return this.snapshot;
        }
        if (await this.deps.webLlm.isCached(WEBGPU_STARTER_MODEL.id)) {
          await this.loadWebLlmModel(WEBGPU_STARTER_MODEL.id, "webgpu-starter", WEBGPU_STARTER_MODEL.label);
          return this.snapshot;
        }
      }

      return this.update({
        canWarmStarter,
        canUpgradeStandard,
        blockReason,
      });
    })();

    try {
      return await this.probePromise;
    } finally {
      this.probePromise = null;
    }
  }

  notifyUserPromptIntent(): void {
    if (
      !this.snapshot.autoWarmupEnabled ||
      this.snapshot.blockReason !== null ||
      this.snapshot.activeTier !== "deterministic" ||
      this.snapshot.warmup.phase !== "idle"
    ) {
      return;
    }
    void (async () => {
      if (this.webGpu === null && this.browserAvail === "unavailable") {
        await this.probeIdle();
      }
      if (
        !this.snapshot.autoWarmupEnabled ||
        this.snapshot.blockReason !== null ||
        this.snapshot.activeTier !== "deterministic" ||
        this.snapshot.warmup.phase !== "idle"
      ) {
        return;
      }
      await this.warmStarter({ automatic: true });
    })();
  }

  async warmStarter(opts?: { automatic?: boolean }): Promise<void> {
    if (this.snapshot.warmup.phase === "downloading") {
      return;
    }
    if (this.browserAvail === "downloadable") {
      const gen = ++this.loadGeneration;
      this.update({
        warmup: { phase: "downloading", targetLabel: "Browser AI", progress: 0, detail: null },
      });
      const res = await this.deps.warmBrowserModel((fraction) => {
        if (gen !== this.loadGeneration) return;
        this.update({
          warmup: { phase: "downloading", targetLabel: "Browser AI", progress: fraction, detail: null },
        });
      });
      if (gen !== this.loadGeneration) {
        return;
      }
      this.browserAvail = res;
      if (res === "available") {
        this.update({
          activeTier: "browser-native",
          modelId: "browser-native",
          warmup: { phase: "ready", targetLabel: "Browser AI", progress: 1, detail: null },
          canWarmStarter: false,
        });
        return;
      }
    }

    if (!this.webGpu) {
      this.webGpu = await this.deps.probeWebGpuEligibility();
    }
    if (!this.webGpu.supported) {
      this.update({
        warmup: {
          phase: "unavailable",
          targetLabel: null,
          progress: 0,
          detail: this.webGpu.reason ?? "WebGPU is not available in this browser.",
        },
      });
      return;
    }
    if (opts?.automatic && !this.webGpu.autoEligible) {
      const blockReason: AutoBlockReason = this.webGpu.saveData
        ? "save-data"
        : this.webGpu.lowMemory
          ? "low-memory"
          : this.webGpu.lowQuota
            ? "low-quota"
            : null;
      this.update({ blockReason });
      return;
    }

    await this.loadWebLlmModel(
      WEBGPU_STARTER_MODEL.id,
      "webgpu-starter",
      WEBGPU_STARTER_MODEL.label,
    );
  }

  async upgradeToStandard(): Promise<void> {
    if (this.snapshot.warmup.phase === "downloading") {
      return;
    }
    await this.loadWebLlmModel(
      WEBGPU_STANDARD_MODEL.id,
      "webgpu-standard",
      WEBGPU_STANDARD_MODEL.label,
    );
  }

  setAutoWarmup(enabled: boolean): void {
    writeAutoPref(enabled);
    if (!enabled) {
      this.loadGeneration += 1;
      void this.deps.webLlm.unload();
      this.update({
        autoWarmupEnabled: false,
        activeTier: this.browserAvail === "available" ? "browser-native" : "deterministic",
        modelId: this.browserAvail === "available" ? "browser-native" : null,
        warmup: { phase: "paused", targetLabel: null, progress: 0, detail: null },
      });
    } else {
      this.update({
        autoWarmupEnabled: true,
        warmup: { phase: "idle", targetLabel: null, progress: 0, detail: null },
      });
    }
  }

  private async loadWebLlmModel(
    modelId: string,
    tier: "webgpu-starter" | "webgpu-standard",
    targetLabel: string,
  ): Promise<void> {
    const gen = ++this.loadGeneration;
    this.update({
      warmup: { phase: "downloading", targetLabel, progress: 0, detail: null },
    });
    try {
      await this.deps.webLlm.load(modelId, (p) => {
        if (gen !== this.loadGeneration) return;
        this.update({
          warmup: { phase: "downloading", targetLabel, progress: p.fraction, detail: p.text || null },
        });
      });
      if (gen !== this.loadGeneration) {
        const warmupActive =
          this.snapshot.warmup.phase === "downloading" ||
          this.snapshot.activeTier === "webgpu-starter" ||
          this.snapshot.activeTier === "webgpu-standard";
        if (!warmupActive) {
          await this.deps.webLlm.unload();
        }
        return;
      }
      this.update({
        activeTier: tier,
        modelId,
        warmup: { phase: "ready", targetLabel, progress: 1, detail: null },
        canWarmStarter: false,
        canUpgradeStandard: tier === "webgpu-starter",
      });
    } catch (error) {
      if (gen !== this.loadGeneration) {
        return;
      }
      const detail = error instanceof Error ? error.message : "Could not load on-device model.";
      this.update({
        warmup: { phase: "unavailable", targetLabel: null, progress: 0, detail },
      });
    }
  }

  resolveForTurn(opts: {
    hasEndpoint: boolean;
    endpointModel?: string;
    isDeterministicCmd: boolean;
  }): ResolvedRoute {
    if (opts.isDeterministicCmd) {
      return {
        tier: "deterministic",
        label: "Built-in assistant",
        model: null,
        reason: "Explicit canvas command executed locally.",
      };
    }
    if (opts.hasEndpoint) {
      return {
        tier: "endpoint",
        label: opts.endpointModel || "Configured model",
        model: opts.endpointModel || null,
        reason: "Routed to configured model endpoint.",
      };
    }
    if (this.snapshot.activeTier === "browser-native") {
      return {
        tier: "browser-native",
        label: "Browser AI",
        model: "browser-native",
        reason: "Using Chrome built-in LanguageModel.",
      };
    }
    if (
      (this.snapshot.activeTier === "webgpu-starter" ||
        this.snapshot.activeTier === "webgpu-standard") &&
      this.deps.webLlm.loadedModelId()
    ) {
      return {
        tier: this.snapshot.activeTier,
        label: this.snapshot.shortLabel,
        model: this.deps.webLlm.loadedModelId(),
        reason: `Using on-device WebGPU model (${this.snapshot.shortLabel}).`,
      };
    }
    return {
      tier: "deterministic",
      label: "Built-in assistant",
      model: null,
      reason: "Using built-in ODI rules while no external or on-device LLM is ready.",
    };
  }

  async streamLocal(
    tier: IntelligenceTierId,
    opts: {
      systemPrompt: string;
      history: PromptHistoryTurn[];
      prompt: string;
      signal?: AbortSignal;
      onDelta: (delta: string) => void;
    },
  ): Promise<string> {
    if (tier === "browser-native") {
      return this.deps.streamBrowserModelPrompt(opts);
    }
    if (tier === "webgpu-starter" || tier === "webgpu-standard") {
      return this.deps.webLlm.streamPrompt(opts);
    }
    throw new Error(`Cannot stream local tier ${tier}.`);
  }
}

export let browserLlmRouter = new BrowserLlmRouter();

export function resetBrowserLlmRouterForTests(deps?: Partial<RouterDeps>): BrowserLlmRouter {
  browserLlmRouter = new BrowserLlmRouter(deps);
  return browserLlmRouter;
}
