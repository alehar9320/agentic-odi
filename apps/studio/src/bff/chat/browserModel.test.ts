import { afterEach, describe, expect, it, vi } from "vitest";

import { detectBrowserModel, streamBrowserModelPrompt } from "./browserModel";

describe("browserModel", () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).LanguageModel;
    delete (globalThis as Record<string, unknown>).ai;
  });

  it("returns unavailable when no browser AI globals exist", async () => {
    expect(await detectBrowserModel()).toBe("unavailable");
  });

  it("detects modern globalThis.LanguageModel availability", async () => {
    (globalThis as Record<string, unknown>).LanguageModel = {
      availability: vi.fn().mockResolvedValue("available"),
      create: vi.fn(),
    };
    expect(await detectBrowserModel()).toBe("available");
  });

  it("detects legacy globalThis.ai.languageModel capabilities", async () => {
    (globalThis as Record<string, unknown>).ai = {
      languageModel: {
        capabilities: vi.fn().mockResolvedValue({ available: "readily" }),
        create: vi.fn(),
      },
    };
    expect(await detectBrowserModel()).toBe("available");
  });

  it("streams incremental deltas and destroys session", async () => {
    const destroy = vi.fn();
    (globalThis as Record<string, unknown>).LanguageModel = {
      availability: vi.fn().mockResolvedValue("available"),
      create: vi.fn().mockResolvedValue({
        promptStreaming: async function* () {
          yield "Hel";
          yield "lo";
        },
        destroy,
      }),
    };

    const tokens: string[] = [];
    const full = await streamBrowserModelPrompt({
      systemPrompt: "ODI guide",
      prompt: "Hi",
      onToken: (delta) => tokens.push(delta),
    });

    expect(tokens).toEqual(["Hel", "lo"]);
    expect(full).toBe("Hello");
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("normalizes cumulative-string streams into incremental deltas", async () => {
    const destroy = vi.fn();
    (globalThis as Record<string, unknown>).LanguageModel = {
      availability: vi.fn().mockResolvedValue("available"),
      create: vi.fn().mockResolvedValue({
        promptStreaming: async function* () {
          yield "Hel";
          yield "Hello";
        },
        destroy,
      }),
    };

    const tokens: string[] = [];
    const full = await streamBrowserModelPrompt({
      systemPrompt: "ODI guide",
      prompt: "Hi",
      onToken: (delta) => tokens.push(delta),
    });

    expect(tokens).toEqual(["Hel", "lo"]);
    expect(full).toBe("Hello");
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("propagates AbortError and still destroys session", async () => {
    const destroy = vi.fn();
    const controller = new AbortController();
    (globalThis as Record<string, unknown>).LanguageModel = {
      availability: vi.fn().mockResolvedValue("available"),
      create: vi.fn().mockResolvedValue({
        promptStreaming: async function* () {
          yield "Hi";
          controller.abort();
          yield " there";
        },
        destroy,
      }),
    };

    await expect(
      streamBrowserModelPrompt({
        systemPrompt: "ODI guide",
        prompt: "Hi",
        signal: controller.signal,
        onToken: () => undefined,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(destroy).toHaveBeenCalledOnce();
  });
});
