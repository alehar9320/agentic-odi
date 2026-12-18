/**
 * Browser-local LLM adapter for Chrome Built-in AI (Prompt API).
 *
 * Supports both the modern `globalThis.LanguageModel` surface (Chrome 138+)
 * and the legacy `globalThis.ai.languageModel` surface, and normalizes both
 * incremental-delta and cumulative-string streams into incremental token deltas.
 */

export type BrowserModelAvailability =
  | "available"
  | "downloadable"
  | "downloading"
  | "unavailable";

export interface PromptHistoryTurn {
  role: "user" | "assistant";
  content: string;
}

interface DownloadMonitorLike {
  addEventListener: (
    type: string,
    listener: (event: { loaded?: number; total?: number }) => void,
  ) => void;
}

interface BrowserLanguageModelSession {
  promptStreaming?: (
    input: string,
    options?: { signal?: AbortSignal },
  ) => AsyncIterable<string>;
  prompt?: (input: string, options?: { signal?: AbortSignal }) => Promise<string>;
  destroy?: () => void;
}

interface ModernLanguageModelStatic {
  availability?: () => Promise<string>;
  create?: (options?: {
    systemPrompt?: string;
    initialPrompts?: Array<{ role: "system" | "user" | "assistant"; content: string }>;
    signal?: AbortSignal;
    monitor?: (monitor: DownloadMonitorLike) => void;
  }) => Promise<BrowserLanguageModelSession>;
}

interface LegacyAiLanguageModel {
  capabilities?: () => Promise<{ available?: string }>;
  create?: (options?: {
    systemPrompt?: string;
    signal?: AbortSignal;
    monitor?: (monitor: DownloadMonitorLike) => void;
  }) => Promise<BrowserLanguageModelSession>;
}

function getModernApi(): ModernLanguageModelStatic | undefined {
  return (globalThis as { LanguageModel?: ModernLanguageModelStatic }).LanguageModel;
}

function getLegacyApi(): LegacyAiLanguageModel | undefined {
  return (globalThis as { ai?: { languageModel?: LegacyAiLanguageModel } }).ai?.languageModel;
}

function normalizeAvailability(raw: string | undefined): BrowserModelAvailability {
  if (raw === "available" || raw === "readily") {
    return "available";
  }
  if (raw === "downloading") {
    return "downloading";
  }
  if (raw === "downloadable" || raw === "after-download") {
    return "downloadable";
  }
  return "unavailable";
}

export async function detectBrowserModel(): Promise<BrowserModelAvailability> {
  const modern = getModernApi();
  if (modern && typeof modern.create === "function") {
    if (typeof modern.availability === "function") {
      try {
        return normalizeAvailability(await modern.availability());
      } catch {
        return "unavailable";
      }
    }
    return "available";
  }

  const legacy = getLegacyApi();
  if (legacy && typeof legacy.create === "function") {
    if (typeof legacy.capabilities === "function") {
      try {
        const caps = await legacy.capabilities();
        return normalizeAvailability(caps?.available);
      } catch {
        return "unavailable";
      }
    }
    return "available";
  }

  return "unavailable";
}

export async function warmBrowserModel(
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<BrowserModelAvailability> {
  const modern = getModernApi();
  const legacy = getLegacyApi();
  const monitor = onProgress
    ? (m: DownloadMonitorLike) => {
        m.addEventListener("downloadprogress", (event) => {
          const loaded = typeof event.loaded === "number" ? event.loaded : 0;
          const total = typeof event.total === "number" && event.total > 0 ? event.total : 1;
          onProgress(Math.max(0, Math.min(1, loaded / total)));
        });
      }
    : undefined;

  let session: BrowserLanguageModelSession | null = null;
  try {
    if (modern && typeof modern.create === "function") {
      session = await modern.create({ signal, ...(monitor ? { monitor } : {}) });
      return "available";
    }
    if (legacy && typeof legacy.create === "function") {
      session = await legacy.create({ signal, ...(monitor ? { monitor } : {}) });
      return "available";
    }
    return "unavailable";
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw error;
    }
    return "unavailable";
  } finally {
    try {
      session?.destroy?.();
    } catch {
      /* ignore cleanup errors */
    }
  }
}

export async function streamBrowserModelPrompt(options: {
  systemPrompt: string;
  history?: PromptHistoryTurn[];
  prompt: string;
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
  onToken?: (delta: string) => void;
}): Promise<string> {
  const emitDelta = options.onDelta ?? options.onToken ?? (() => undefined);
  const modern = getModernApi();
  const legacy = getLegacyApi();

  let session: BrowserLanguageModelSession;
  let effectivePrompt = options.prompt;
  if (modern && typeof modern.create === "function") {
    const initialPrompts: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
      { role: "system", content: options.systemPrompt },
      ...(options.history ?? []),
    ];
    session = await modern.create({
      systemPrompt: options.systemPrompt,
      initialPrompts,
      signal: options.signal,
    });
  } else if (legacy && typeof legacy.create === "function") {
    const prior = (options.history ?? [])
      .filter((m) => m.content.trim())
      .map((m) => `${m.role === "assistant" ? "Assistant" : "User"}: ${m.content}`);
    if (prior.length > 0) {
      effectivePrompt = [...prior, `User: ${options.prompt}`].join("\n\n");
    }
    session = await legacy.create({
      systemPrompt: options.systemPrompt,
      signal: options.signal,
    });
  } else {
    throw new Error("Browser built-in model is unavailable.");
  }

  let accumulated = "";
  try {
    if (typeof session.promptStreaming === "function") {
      const stream = session.promptStreaming(effectivePrompt, { signal: options.signal });
      for await (const chunk of stream) {
        if (options.signal?.aborted) {
          const err = new Error("Aborted");
          err.name = "AbortError";
          throw err;
        }
        if (!chunk) {
          continue;
        }
        const delta =
          chunk.startsWith(accumulated) && accumulated.length > 0
            ? chunk.slice(accumulated.length)
            : chunk;
        accumulated += delta;
        if (delta) {
          emitDelta(delta);
        }
      }
      return accumulated;
    }

    if (typeof session.prompt === "function") {
      const reply = await session.prompt(effectivePrompt, { signal: options.signal });
      if (options.signal?.aborted) {
        const err = new Error("Aborted");
        err.name = "AbortError";
        throw err;
      }
      if (reply) {
        emitDelta(reply);
      }
      return reply ?? "";
    }

    throw new Error("Browser built-in model session cannot generate text.");
  } finally {
    try {
      session.destroy?.();
    } catch {
      /* ignore cleanup errors */
    }
  }
}
