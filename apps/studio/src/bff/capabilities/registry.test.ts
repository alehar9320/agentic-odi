import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hostPolicyBlockedReason } from "../../lib/blockedReason";
import { capabilityRegistry } from "./registry";

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("", { status: 404 })),
  );
});

afterEach(() => {
  capabilityRegistry.setLocalEngine(null);
  vi.unstubAllGlobals();
});

describe("CapabilityRegistry", () => {
  it("always reports local capabilities as available", async () => {
    const statuses = await capabilityRegistry.statuses({
      base_url: "http://localhost:8001/v1",
      api_key: "local",
      model_name: "local-tools-model",
      mcp_url: "http://localhost:8000/mcp",
      theme: "dark",
    });

    const byId = Object.fromEntries(statuses.map((c) => [c.id, c]));
    expect(byId["local-data"].status).toBe("available");
    expect(byId["local-memory"].status).toBe("available");
    expect(byId["deterministic-assistant"].status).toBe("available");
  });

  const LOCAL_SETTINGS = {
    base_url: "http://localhost:8001/v1",
    api_key: "local",
    model_name: "local-tools-model",
    mcp_url: "http://localhost:8000/mcp",
    theme: "dark" as const,
  };

  function stubPersisted(granted: boolean): () => void {
    const original = Object.getOwnPropertyDescriptor(navigator, "storage");
    Object.defineProperty(navigator, "storage", {
      configurable: true,
      value: { persisted: async () => granted },
    });
    return () => {
      if (original) {
        Object.defineProperty(navigator, "storage", original);
      } else {
        Object.defineProperty(navigator, "storage", {
          configurable: true,
          writable: true,
          value: undefined,
        });
      }
    };
  }

  it("reports the memory fallback as session-only instead of available (#519)", async () => {
    capabilityRegistry.setLocalEngine("memory");

    const statuses = await capabilityRegistry.statuses(LOCAL_SETTINGS);
    const byId = Object.fromEntries(statuses.map((c) => [c.id, c]));

    expect(byId["local-data"].status).toBe("unknown");
    expect(byId["local-data"].reason).toContain("This session only");
    expect(byId["local-memory"].status).toBe("unknown");
    expect(byId["local-memory"].reason).toContain("This session only");
  });

  it("keeps a granted persistent store available with no caveat (#519)", async () => {
    capabilityRegistry.setLocalEngine("indexeddb");
    const restore = stubPersisted(true);
    try {
      const statuses = await capabilityRegistry.statuses(LOCAL_SETTINGS);
      const byId = Object.fromEntries(statuses.map((c) => [c.id, c]));

      expect(byId["local-data"].status).toBe("available");
      expect(byId["local-data"].reason).toBeUndefined();
    } finally {
      restore();
    }
  });

  it("names the eviction risk when the browser has not promised to keep the data (#519)", async () => {
    capabilityRegistry.setLocalEngine("indexeddb");
    const restore = stubPersisted(false);
    try {
      const statuses = await capabilityRegistry.statuses(LOCAL_SETTINGS);
      const byId = Object.fromEntries(statuses.map((c) => [c.id, c]));

      expect(byId["local-data"].status).toBe("available");
      expect(byId["local-data"].reason).toContain("may clear this site's data");
    } finally {
      restore();
    }
  });

  it("reports endpoint-model as unavailable when the settings name no usable endpoint", async () => {
    const statuses = await capabilityRegistry.statuses({
      base_url: "https://api.example.com/v1",
      api_key: "",
      model_name: "",
      mcp_url: "http://localhost:8000/mcp",
      theme: "dark",
    });
    const byId = Object.fromEntries(statuses.map((c) => [c.id, c]));
    expect(byId["endpoint-model"].status).toBe("unavailable");
  });

  it("never reports a configured endpoint as available before it answers (#515)", async () => {
    const statuses = await capabilityRegistry.statuses({
      base_url: "https://api.example.com/v1",
      api_key: "sk-test",
      model_name: "gpt-4o",
      mcp_url: "http://localhost:8000/mcp",
      theme: "dark",
    });
    const byId = Object.fromEntries(statuses.map((c) => [c.id, c]));
    // Configuration is not evidence that a model answers: the honest answer is
    // "configured, not checked", never "available".
    expect(byId["endpoint-model"].status).toBe("unknown");
    // The label comes from the shared catalog, not a second copy here.
    expect(byId["endpoint-model"].label).toBe("Configured model endpoint");
  });

  it("reports a downloadable browser model as downloadable, not available", async () => {
    // Chromium's `LanguageModel` is a class with a static `availability()`, so
    // its runtime `typeof` is "function". A guard that only accepted objects
    // reported every real model as unavailable.
    class FakeLanguageModel {
      static create() {
        return Promise.resolve({});
      }
      static availability() {
        return "downloadable";
      }
    }
    vi.stubGlobal("LanguageModel", FakeLanguageModel);

    const statuses = await capabilityRegistry.statuses({
      base_url: "http://localhost:8001/v1",
      api_key: "local",
      model_name: "local-tools-model",
      mcp_url: "http://localhost:8000/mcp",
      theme: "dark",
    });
    const byId = Object.fromEntries(statuses.map((c) => [c.id, c]));
    expect(byId["browser-model"].status).toBe("downloadable");
    expect(byId["browser-model"].reason).toBeTruthy();
  });

  it("reports a configured private-network endpoint the same way", async () => {
    const statuses = await capabilityRegistry.statuses({
      base_url: "http://192.168.1.10:11434/v1",
      api_key: "",
      model_name: "llama3",
      mcp_url: "http://localhost:8000/mcp",
      theme: "dark",
    });
    const byId = Object.fromEntries(statuses.map((c) => [c.id, c]));
    expect(byId["endpoint-model"].status).toBe("unknown");
  });

  it("probes MCP with the POST its route accepts, carrying the configured url (#515)", async () => {
    const calls: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ input, init });
      if (String(input).includes("/api/health/mcp")) {
        return new Response(JSON.stringify({ reachable: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const statuses = await capabilityRegistry.statuses({
      base_url: "http://localhost:8001/v1",
      api_key: "local",
      model_name: "local-tools-model",
      mcp_url: "http://localhost:8000/mcp",
      theme: "dark",
    });

    const byId = Object.fromEntries(statuses.map((c) => [c.id, c]));
    expect(byId["sidecar-mcp"].status).toBe("available");

    const call = calls.find(({ input }) => String(input).includes("/api/health/mcp"));
    expect(call?.init).toMatchObject({
      method: "POST",
      body: JSON.stringify({ mcp_url: "http://localhost:8000/mcp" }),
    });
  });

  it("reports MCP unavailable when the sidecar answered but the server did not", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes("/api/health/mcp")) {
          return new Response(JSON.stringify({ reachable: false }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("", { status: 404 });
      }),
    );

    const statuses = await capabilityRegistry.statuses({
      base_url: "http://localhost:8001/v1",
      api_key: "local",
      model_name: "local-tools-model",
      mcp_url: "http://localhost:8000/mcp",
      theme: "dark",
    });

    const byId = Object.fromEntries(statuses.map((c) => [c.id, c]));
    expect(byId["sidecar-mcp"].status).toBe("unavailable");
  });

  it("reports sidecar capabilities as unavailable when unreachable", async () => {
    const statuses = await capabilityRegistry.statuses({
      base_url: "http://localhost:8001/v1",
      api_key: "local",
      model_name: "local-tools-model",
      mcp_url: "http://localhost:8000/mcp",
      theme: "dark",
    });
    const byId = Object.fromEntries(statuses.map((c) => [c.id, c]));
    expect(byId["sidecar-llm"].status).toBe("unavailable");
    expect(byId["sidecar-connectors"].status).toBe("unavailable");
    expect(byId["sidecar-mcp"].status).toBe("unavailable");
    expect(byId["sidecar-import"].status).toBe("unavailable");
  });

  it("marks sidecar capabilities available when same-origin routes respond OK", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/capabilities")) {
          return new Response(
            JSON.stringify({
              capabilities: [
                { id: "sidecar-llm", available: true },
                { id: "chat-resume", available: true },
                { id: "sidecar-import", available: true },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/api/health/mcp")) {
          return new Response(JSON.stringify({ reachable: true }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.includes("/api/connectors")) {
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("", { status: 404 });
      }),
    );
    const statuses = await capabilityRegistry.statuses({
      base_url: "http://localhost:8001/v1",
      api_key: "local",
      model_name: "local-tools-model",
      mcp_url: "http://localhost:8000/mcp",
      theme: "dark",
    });
    const byId = Object.fromEntries(statuses.map((c) => [c.id, c]));
    expect(byId["sidecar-llm"].status).toBe("available");
    expect(byId["chat-resume"].status).toBe("available");
    expect(byId["sidecar-connectors"].status).toBe("available");
    expect(byId["sidecar-mcp"].status).toBe("available");
    expect(byId["sidecar-import"].status).toBe("available");
  });

  it("presents the bearer token when probing the sidecar", async () => {
    localStorage.setItem("studio.token", "probe-token");
    // The gated sidecar answers only the requests that carry the key, so a
    // probe that forgets it reports the capability as missing.
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        if (headers.get("Authorization") !== "Bearer probe-token") {
          return new Response("", { status: 401 });
        }
        const url = String(input);
        if (url.includes("/api/capabilities")) {
          return new Response(
            JSON.stringify({
              capabilities: [
                { id: "sidecar-llm", available: true },
                { id: "chat-resume", available: true },
                { id: "sidecar-import", available: true },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/api/health/mcp")) {
          // #515: the MCP probe reads the body's `reachable`; a bare 200 proves
          // the sidecar answered, not that the MCP server did.
          return new Response(JSON.stringify({ reachable: true }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.includes("/api/connectors")) {
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("", { status: 404 });
      }),
    );
    const statuses = await capabilityRegistry.statuses({
      base_url: "http://localhost:8001/v1",
      api_key: "local",
      model_name: "local-tools-model",
      mcp_url: "http://localhost:8000/mcp",
      theme: "dark",
    });
    const byId = Object.fromEntries(statuses.map((c) => [c.id, c]));
    expect(byId["sidecar-llm"].status).toBe("available");
    expect(byId["sidecar-connectors"].status).toBe("available");
    expect(byId["sidecar-mcp"].status).toBe("available");
    expect(byId["sidecar-import"].status).toBe("available");
    localStorage.removeItem("studio.token");
  });

  it("marks sidecar-connectors unavailable when /api/connectors returns 200 text/html (static SPA fallback)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/connectors")) {
          return new Response("<!doctype html><html><body>SPA</body></html>", {
            status: 200,
            headers: { "Content-Type": "text/html" },
          });
        }
        return new Response("<!doctype html><html></html>", {
          status: 200,
          headers: { "Content-Type": "text/html" },
        });
      }),
    );
    const statuses = await capabilityRegistry.statuses({
      base_url: "",
      api_key: "",
      model_name: "",
      mcp_url: "",
      theme: "dark",
    });
    const byId = Object.fromEntries(statuses.map((c) => [c.id, c]));
    expect(byId["sidecar-connectors"].status).toBe("unavailable");
    expect(byId["sidecar-llm"].status).toBe("unavailable");
    expect(byId["sidecar-mcp"].status).toBe("unavailable");
    expect(byId["sidecar-import"].status).toBe("unavailable");
  });

  it("returns all capability ids", async () => {
    const statuses = await capabilityRegistry.statuses({
      base_url: "http://localhost:8001/v1",
      api_key: "local",
      model_name: "local-tools-model",
      mcp_url: "http://localhost:8000/mcp",
      theme: "dark",
    });
    expect(
      statuses.map((c) => c.id),
    ).toEqual([
      "local-data",
      "local-memory",
      "deterministic-assistant",
      "browser-model",
      "endpoint-model",
      "sidecar-llm",
      "chat-resume",
      "sidecar-connectors",
      "sidecar-mcp",
      "sidecar-import",
      "remedies",
      "session-verbatims",
    ]);
    expect(statuses).toHaveLength(12);
  });

  it("reports the not-yet-backed capabilities as unavailable with a reason", async () => {
    // #741: the interfaces exist, the backends do not. Settings and the status
    // line must say so rather than implying a working service behind the mocks.
    const statuses = await capabilityRegistry.statuses({
      base_url: "http://localhost:8001/v1",
      api_key: "local",
      model_name: "local-tools-model",
      mcp_url: "http://localhost:8000/mcp",
      theme: "dark",
    });
    const byId = Object.fromEntries(statuses.map((c) => [c.id, c]));
    expect(byId["remedies"].status).toBe("unavailable");
    expect(byId["remedies"].reason).toBeTruthy();
    expect(byId["session-verbatims"].status).toBe("unavailable");
    expect(byId["session-verbatims"].reason).toBeTruthy();
  });
});

describe("endpoint-model reachability", () => {
  let originalLocation: Location;

  const setHostname = (value: string) => {
    originalLocation = window.location;
    Object.defineProperty(window, "location", {
      configurable: true,
      get() {
        return new Proxy(originalLocation, {
          get(target, prop) {
            if (prop === "hostname") return value;
            return Reflect.get(target, prop);
          },
        });
      },
    });
  };

  afterEach(() => {
    Object.defineProperty(window, "location", {
      value: originalLocation,
      configurable: true,
    });
  });

  it("reports endpoint-model as device-only for a private endpoint on a hosted page", async () => {
    setHostname("studio.example.com");
    const statuses = await capabilityRegistry.statuses({
      base_url: "http://127.0.0.1:11434/v1",
      api_key: "",
      model_name: "qwen3:8b",
      mcp_url: "http://localhost:8000/mcp",
      theme: "dark",
    });
    const byId = Object.fromEntries(statuses.map((c) => [c.id, c]));
    expect(byId["endpoint-model"].status).toBe("unavailable");
    expect(byId["endpoint-model"].reason).toContain("on your machine");
    expect(byId["endpoint-model"].reason).toContain("desktop app");
  });

  it("reports endpoint-model as available for a private endpoint on a device page", async () => {
    setHostname("localhost");
    const statuses = await capabilityRegistry.statuses({
      base_url: "http://127.0.0.1:11434/v1",
      api_key: "",
      model_name: "qwen3:8b",
      mcp_url: "http://localhost:8000/mcp",
      theme: "dark",
    });
    const byId = Object.fromEntries(statuses.map((c) => [c.id, c]));
    expect(byId["endpoint-model"].status).toBe("available");
  });

  it("reports endpoint-model as available for a public endpoint on a hosted page", async () => {
    setHostname("studio.example.com");
    const statuses = await capabilityRegistry.statuses({
      base_url: "https://api.example.com/v1",
      api_key: "sk-test",
      model_name: "gpt-4o",
      mcp_url: "http://localhost:8000/mcp",
      theme: "dark",
    });
    const byId = Object.fromEntries(statuses.map((c) => [c.id, c]));
    expect(byId["endpoint-model"].status).toBe("available");
  });

  describe("a host policy that refuses the configured endpoint (#1295)", () => {
    const SETTINGS = {
      base_url: "https://example-llm.invalid/v1",
      api_key: "sk-test",
      model_name: "gpt-4o",
      mcp_url: "http://localhost:8000/mcp",
      theme: "dark" as const,
    };

    // Each test starts from a different endpoint, which is how the registry
    // forgets a block a previous test recorded.
    beforeEach(async () => {
      await capabilityRegistry.statuses({ ...SETTINGS, base_url: "https://api.openai.com/v1" });
    });

    const manifest = (origins: string[]) =>
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).includes("/api/capabilities")
          ? new Response(JSON.stringify({ llm_origins: origins }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            })
          : new Response("", { status: 404 }),
      );

    it("names the refused origin before the first call, from the manifest's own list", async () => {
      setHostname("studio.example.com");
      vi.stubGlobal("fetch", manifest(["https://api.openai.com"]));

      const statuses = await capabilityRegistry.statuses(SETTINGS);
      const byId = Object.fromEntries(statuses.map((c) => [c.id, c]));

      expect(byId["endpoint-model"].status).toBe("unavailable");
      expect(byId["endpoint-model"].reason).toContain("approved model providers");
      expect(byId["endpoint-model"].reason).toContain("https://example-llm.invalid");
      // One capability is blocked; a refused provider never reads as a refused
      // sidecar or a lost canvas (#516).
      expect(byId["local-data"].status).toBe("available");
    });

    it("says nothing when the endpoint's origin is on the list", async () => {
      setHostname("studio.example.com");
      vi.stubGlobal("fetch", manifest(["https://example-llm.invalid"]));

      const statuses = await capabilityRegistry.statuses(SETTINGS);
      const byId = Object.fromEntries(statuses.map((c) => [c.id, c]));

      expect(byId["endpoint-model"].status).toBe("available");
      expect(byId["endpoint-model"].reason).toBeUndefined();
    });

    it("does not pre-flight a device page, which has no host policy to satisfy", async () => {
      setHostname("localhost");
      vi.stubGlobal("fetch", manifest(["https://api.openai.com"]));

      const statuses = await capabilityRegistry.statuses({
        ...SETTINGS,
        base_url: "http://127.0.0.1:11434/v1",
        api_key: "",
        model_name: "qwen3:8b",
      });
      const byId = Object.fromEntries(statuses.map((c) => [c.id, c]));

      expect(byId["endpoint-model"].status).toBe("available");
    });

    it("records a violation the browser reported for the configured endpoint only", async () => {
      setHostname("studio.example.com");
      vi.stubGlobal("fetch", manifest([]));
      await capabilityRegistry.statuses(SETTINGS);

      // A block on another host says nothing about the model.
      expect(
        capabilityRegistry.observeHostPolicyViolation({
          effectiveDirective: "connect-src",
          blockedURI: "https://telemetry.invalid/beacon",
        }),
      ).toBeNull();

      const block = capabilityRegistry.observeHostPolicyViolation({
        effectiveDirective: "connect-src",
        blockedURI: "https://example-llm.invalid/v1/chat/completions",
      });
      expect(block?.origin).toBe("https://example-llm.invalid");
      expect(capabilityRegistry.hostPolicyOrigin()).toBe("https://example-llm.invalid");

      const byId = Object.fromEntries(
        (await capabilityRegistry.statuses(SETTINGS)).map((c) => [c.id, c]),
      );
      expect(byId["endpoint-model"].status).toBe("unavailable");
      expect(byId["endpoint-model"].reason).toContain("https://example-llm.invalid");
    });

    it("forgets the refusal when the configured endpoint changes", async () => {
      setHostname("studio.example.com");
      vi.stubGlobal("fetch", manifest([]));
      await capabilityRegistry.statuses(SETTINGS);
      capabilityRegistry.observeHostPolicyViolation({
        effectiveDirective: "connect-src",
        blockedURI: "https://example-llm.invalid/v1",
      });
      // The new endpoint is on the list, so only the recorded block can make it
      // read as unavailable — and changing the endpoint must clear that.
      vi.stubGlobal("fetch", manifest(["https://api.openai.com"]));

      const byId = Object.fromEntries(
        (
          await capabilityRegistry.statuses({ ...SETTINGS, base_url: "https://api.openai.com/v1" })
        ).map((c) => [c.id, c]),
      );

      expect(capabilityRegistry.hostPolicyOrigin()).toBeNull();
      expect(byId["endpoint-model"].status).toBe("available");
    });
  });

  describe("modelOriginRefusal (#1698)", () => {
    const manifest = (origins: string[]) =>
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).includes("/api/capabilities")
          ? new Response(JSON.stringify({ llm_origins: origins }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            })
          : new Response("", { status: 404 }),
      );

    beforeEach(() => {
      setHostname("studio.example.com");
    });

    it("refuses a public origin the manifest does not allow", async () => {
      vi.stubGlobal("fetch", manifest(["https://api.openai.com"]));

      await expect(
        capabilityRegistry.modelOriginRefusal("https://blocked.example/v1"),
      ).resolves.toBe(hostPolicyBlockedReason("https://blocked.example").sentence);
    });

    it("allows a public origin the manifest names", async () => {
      vi.stubGlobal("fetch", manifest(["https://api.openai.com"]));

      await expect(
        capabilityRegistry.modelOriginRefusal("https://api.openai.com/v1"),
      ).resolves.toBeNull();
    });

    it("refuses a public plain-http endpoint on a hosted page", async () => {
      vi.stubGlobal("fetch", manifest([]));

      await expect(
        capabilityRegistry.modelOriginRefusal("http://api.example.com/v1"),
      ).resolves.toBe("A hosted page can only call an https:// model endpoint.");
    });

    it("refuses a private endpoint a hosted page cannot reach", async () => {
      vi.stubGlobal("fetch", manifest([]));

      await expect(
        capabilityRegistry.modelOriginRefusal("http://localhost:11434/v1"),
      ).resolves.toBe(hostPolicyBlockedReason("http://localhost:11434").sentence);
    });

    it("does not pre-check a private endpoint on a device page", async () => {
      setHostname("localhost");
      vi.stubGlobal("fetch", manifest([]));

      await expect(
        capabilityRegistry.modelOriginRefusal("http://localhost:11434/v1"),
      ).resolves.toBeNull();
    });

    it("refuses a non-http(s) URL instead of guessing", async () => {
      await expect(
        capabilityRegistry.modelOriginRefusal("ftp://api.example.com/v1"),
      ).resolves.toBe("Enter an http:// or https:// URL.");
    });

    it("returns null for a value that is not a URL", async () => {
      await expect(capabilityRegistry.modelOriginRefusal("not a url")).resolves.toBeNull();
    });
  });
});

describe("capability groups (#517)", () => {
  it("assigns every capability id to exactly one group", async () => {
    const { capabilityGroup } = await import("./registry");
    expect(capabilityGroup("local-data")).toBe("device");
    expect(capabilityGroup("local-memory")).toBe("device");
    expect(capabilityGroup("deterministic-assistant")).toBe("device");
    expect(capabilityGroup("browser-model")).toBe("model");
    expect(capabilityGroup("endpoint-model")).toBe("model");
    expect(capabilityGroup("sidecar-llm")).toBe("sidecar");
    expect(capabilityGroup("sidecar-connectors")).toBe("sidecar");
    expect(capabilityGroup("sidecar-mcp")).toBe("sidecar");
    expect(capabilityGroup("sidecar-import")).toBe("sidecar");
    expect(capabilityGroup("remedies")).toBe("device");
    expect(capabilityGroup("session-verbatims")).toBe("device");
  });

  it("groups a snapshot in registry order within each group", async () => {
    const { CAPABILITY_GROUPS, groupCapabilities } = await import("./registry");
    const caps = [
      { id: "sidecar-mcp" },
      { id: "endpoint-model" },
      { id: "local-data" },
      { id: "browser-model" },
    ] as never[];
    const grouped = groupCapabilities(caps);
    expect(grouped.map((g) => g.id)).toEqual(["device", "model", "sidecar"]);
    expect(grouped[0].items.map((c) => c.id)).toEqual(["local-data"]);
    expect(grouped[1].items.map((c) => c.id)).toEqual(["endpoint-model", "browser-model"]);
    expect(grouped[2].items.map((c) => c.id)).toEqual(["sidecar-mcp"]);
    expect(CAPABILITY_GROUPS.device).toMatch(/this device/i);
  });

  it("drops a group with no rows so no heading stands over an empty list", async () => {
    const { groupCapabilities } = await import("./registry");
    const grouped = groupCapabilities([{ id: "local-data" }] as never[]);
    expect(grouped.map((g) => g.id)).toEqual(["device"]);
  });
});
