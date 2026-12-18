import { afterEach, describe, expect, it } from "vitest";

import type { RuntimeFacts } from "../bridge/runtime";
import type { Capability, CapabilityId, CapabilityStatus } from "../bff/capabilities/registry";
import { currentDataPort, hasSyncTarget, selectDataPort, setDataPort } from "./dataPort";

afterEach(() => {
  setDataPort("sidecar");
});

function facts(host: RuntimeFacts["host"]): RuntimeFacts {
  return {
    host,
    install: "tab",
    originClass: host === "desktop" ? "loopback" : "remote",
    apiTransport: host === "desktop" ? "sidecar-direct" : "same-origin",
    offlineShell: false,
    platform: "linux",
    version: "0.0.0",
    label: host === "desktop" ? "Desktop app" : "Browser tab",
  };
}

function capability(id: CapabilityId, status: CapabilityStatus): Capability {
  return { id, label: id, description: id, status };
}

const sidecarCapabilities: CapabilityId[] = [
  "sidecar-llm",
  "sidecar-connectors",
  "sidecar-mcp",
  "sidecar-import",
];

describe("selectDataPort", () => {
  it("uses the local store in a browser when every sidecar capability is unavailable", () => {
    const capabilities = sidecarCapabilities.map((id) => capability(id, "unavailable"));
    expect(selectDataPort(facts("browser"), capabilities)).toBe("local");
  });

  it("uses the sidecar in the desktop app", () => {
    const capabilities = sidecarCapabilities.map((id) => capability(id, "unavailable"));
    expect(selectDataPort(facts("desktop"), capabilities)).toBe("sidecar");
  });

  it("uses the sidecar in a browser when any sidecar capability is available", () => {
    const capabilities = [
      capability("sidecar-llm", "unavailable"),
      capability("sidecar-connectors", "available"),
      capability("sidecar-mcp", "unavailable"),
      capability("sidecar-import", "unavailable"),
    ];
    expect(selectDataPort(facts("browser"), capabilities)).toBe("sidecar");
  });

  it("keeps the sidecar while a sidecar capability is still unknown", () => {
    const capabilities = [
      capability("sidecar-llm", "unavailable"),
      capability("sidecar-connectors", "unknown"),
      capability("sidecar-mcp", "unavailable"),
      capability("sidecar-import", "unavailable"),
    ];
    expect(selectDataPort(facts("browser"), capabilities)).toBe("sidecar");
  });

  it("ignores non-sidecar capabilities when deciding the port", () => {
    const capabilities = [
      capability("local-data", "available"),
      capability("browser-model", "available"),
    ];
    expect(selectDataPort(facts("browser"), capabilities)).toBe("sidecar");
  });
});


describe("currentDataPort", () => {
  it("defaults to the sidecar and follows setDataPort", () => {
    expect(currentDataPort()).toBe("sidecar");
    setDataPort("local");
    expect(currentDataPort()).toBe("local");
    setDataPort("sidecar");
    expect(currentDataPort()).toBe("sidecar");
  });
});

describe("hasSyncTarget", () => {
  it("is true only while the sidecar port is active", () => {
    expect(hasSyncTarget()).toBe(true);
    setDataPort("local");
    expect(hasSyncTarget()).toBe(false);
    setDataPort("sidecar");
    expect(hasSyncTarget()).toBe(true);
  });
});
