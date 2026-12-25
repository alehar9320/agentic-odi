import { afterEach, describe, expect, it, vi } from "vitest";

import {
  detectBrowserModel,
  probeBrowserModel,
  streamBrowserModelPrompt,
  warmBrowserModel,
} from "./browserModel";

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

  it("distinguishes downloading from downloadable", async () => {
    (globalThis as Record<string, unknown>).LanguageModel = {
      availability: vi.fn().mockResolvedValue("downloading"),
      create: vi.fn(),
    };
    expect(await detectBrowserModel()).toBe("downloading");
  });

  it("warms downloadable model with monitor progress and destroys session", async () => {
    const destroy = vi.fn();
    (globalThis as Record<string, unknown>).LanguageModel = {
      availability: vi.fn().mockResolvedValue("downloadable"),
      create: vi.fn().mockImplementation(async (opts?: { monitor?: (m: unknown) => void }) => {
        const listeners: Array<(e: { loaded: number; total: number }) => void> = [];
        opts?.monitor?.({
          addEventListener: (_type: string, fn: (e: { loaded: number; total: number }) => void) => {
            listeners.push(fn);
          },
        });
        for (const fn of listeners) {
          fn({ loaded: 50, total: 100 });
          fn({ loaded: 100, total: 100 });
        }
        return { promptStreaming: async function* () {}, destroy };
      }),
    };

    const progress: number[] = [];
    const result = await warmBrowserModel((fraction) => progress.push(fraction));
    expect(result).toBe("available");
    expect(progress).toEqual([0.5, 1]);
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("forwards conversation history in initialPrompts and falls back to prompt() if promptStreaming is absent", async () => {
    const create = vi.fn().mockResolvedValue({
      prompt: vi.fn().mockResolvedValue("Single shot reply"),
      destroy: vi.fn(),
    });
    (globalThis as Record<string, unknown>).LanguageModel = {
      availability: vi.fn().mockResolvedValue("available"),
      create,
    };

    const deltas: string[] = [];
    const full = await streamBrowserModelPrompt({
      systemPrompt: "ODI guide",
      history: [{ role: "user", content: "Prior question" }],
      prompt: "Follow up",
      onDelta: (d) => deltas.push(d),
    });

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        initialPrompts: [
          { role: "system", content: "ODI guide" },
          { role: "user", content: "Prior question" },
        ],
      }),
    );
    expect(deltas).toEqual(["Single shot reply"]);
    expect(full).toBe("Single shot reply");
  });
});

describe("probeBrowserModel", () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).LanguageModel;
    delete (globalThis as Record<string, unknown>).ai;
    vi.unstubAllGlobals();
  });

  it("maps modern availability values for the capability row", async () => {
    for (const [value, status] of [
      ["available", "available"],
      ["readily", "available"],
      ["downloadable", "downloadable"],
      ["after-download", "downloadable"],
      ["downloading", "downloadable"],
      ["unavailable", "unavailable"],
    ] as const) {
      (globalThis as Record<string, unknown>).LanguageModel = {
        availability: vi.fn().mockResolvedValue(value),
        create: vi.fn(),
      };
      const result = await probeBrowserModel();
      expect(result.status).toBe(status);
      if (status === "downloadable") {
        expect(result.reason).toBeTruthy();
      }
    }
  });

  it("accepts the native function-valued LanguageModel interface", async () => {
    class FakeLanguageModel {
      static create() {
        return Promise.resolve({});
      }
      static availability() {
        return "downloadable";
      }
    }
    (globalThis as Record<string, unknown>).LanguageModel = FakeLanguageModel;
    const result = await probeBrowserModel();
    expect(result.status).toBe("downloadable");
    expect(result.reason).toBeTruthy();
  });

  it("maps the legacy ai.languageModel capabilities()", async () => {
    (globalThis as Record<string, unknown>).ai = {
      languageModel: {
        capabilities: vi.fn().mockResolvedValue({ available: "readily" }),
        create: vi.fn(),
      },
    };
    await expect(probeBrowserModel()).resolves.toEqual({ status: "available" });
  });

  it("names WebGPU and claims no model when only navigator.gpu is present", async () => {
    vi.stubGlobal("navigator", { gpu: {} });
    const result = await probeBrowserModel();
    expect(result.status).toBe("unavailable");
    expect(result.reason).toMatch(/WebGPU/);
  });

  it("resolves a throwing availability() to unavailable with the error, never rejects", async () => {
    (globalThis as Record<string, unknown>).LanguageModel = {
      availability: () => {
        throw new Error("boom");
      },
      create: vi.fn(),
    };
    await expect(probeBrowserModel()).resolves.toEqual({
      status: "unavailable",
      reason: "boom",
    });
  });

  it("reports an unknown availability value as unavailable", async () => {
    (globalThis as Record<string, unknown>).LanguageModel = {
      availability: vi.fn().mockResolvedValue("maybe"),
      create: vi.fn(),
    };
    const result = await probeBrowserModel();
    expect(result.status).toBe("unavailable");
  });

  it("returns unavailable with no reason when no browser AI global exists", async () => {
    await expect(probeBrowserModel()).resolves.toEqual({ status: "unavailable" });
  });
});
