/**
 * Browser-local LLM adapter for Chrome Built-in AI (Prompt API).
 *
 * Supports both the modern `globalThis.LanguageModel` surface (Chrome 138+)
 * and the legacy `globalThis.ai.languageModel` surface, and normalizes both
 * incremental-delta and cumulative-string streams into incremental token deltas.
 */

export type BrowserModelAvailability = "available" | "downloadable" | "unavailable";

interface BrowserLanguageModelSession {
  promptStreaming: (
    input: string,
    options?: { signal?: AbortSignal },
  ) => AsyncIterable<string>;
  destroy?: () => void;
}

interface ModernLanguageModelStatic {
  availability?: () => Promise<string>;
  create?: (options?: {
    systemPrompt?: string;
    initialPrompts?: Array<{ role: "system" | "user" | "assistant"; content: string }>;
    signal?: AbortSignal;
  }) => Promise<BrowserLanguageModelSession>;
}

interface LegacyAiLanguageModel {
  capabilities?: () => Promise<{ available?: string }>;
  create?: (options?: {
    systemPrompt?: string;
    signal?: AbortSignal;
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
  if (raw === "downloadable" || raw === "downloading" || raw === "after-download") {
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

export async function streamBrowserModelPrompt(options: {
  systemPrompt: string;
  prompt: string;
  signal?: AbortSignal;
  onToken: (delta: string) => void;
}): Promise<string> {
  const modern = getModernApi();
  const legacy = getLegacyApi();

  let session: BrowserLanguageModelSession;
  if (modern && typeof modern.create === "function") {
    session = await modern.create({
      systemPrompt: options.systemPrompt,
      initialPrompts: [{ role: "system", content: options.systemPrompt }],
      signal: options.signal,
    });
  } else if (legacy && typeof legacy.create === "function") {
    session = await legacy.create({
      systemPrompt: options.systemPrompt,
      signal: options.signal,
    });
  } else {
    throw new Error("Browser built-in model is unavailable.");
  }

  let accumulated = "";
  try {
    const stream = session.promptStreaming(options.prompt, { signal: options.signal });
    for await (const chunk of stream) {
      if (options.signal?.aborted) {
        const err = new Error("Aborted");
        err.name = "AbortError";
        throw err;
      }
      if (!chunk) {
        continue;
      }
      const delta = chunk.startsWith(accumulated) && accumulated.length > 0
        ? chunk.slice(accumulated.length)
        : chunk;
      accumulated += delta;
      if (delta) {
        options.onToken(delta);
      }
    }
    return accumulated;
  } finally {
    try {
      session.destroy?.();
    } catch {
      /* ignore cleanup errors */
    }
  }
}
