import { afterEach, describe, expect, it } from "vitest";

import type { RuntimeFacts } from "../bridge/runtime";
import type { Capability, CapabilityId, CapabilityStatus } from "../bff/capabilities/registry";
import {
  currentDataPort,
  hasSyncTarget,
  latchDataPort,
  recordWriteDestination,
  selectDataPort,
  setDataPort,
  writeDestination,
} from "./dataPort";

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

describe("latchDataPort", () => {
  it("waits until sidecar probes resolve before latching, then keeps the latched port", () => {
    const unresolved = [
      capability("sidecar-llm", "unavailable"),
      capability("sidecar-connectors", "unknown"),
      capability("sidecar-mcp", "unavailable"),
      capability("sidecar-import", "unavailable"),
    ];
    expect(latchDataPort(facts("browser"), unresolved)).toBe("sidecar");

    const allUnavailable = sidecarCapabilities.map((id) => capability(id, "unavailable"));
    expect(latchDataPort(facts("browser"), allUnavailable)).toBe("local");

    const laterAvailable = [
      capability("sidecar-llm", "available"),
      capability("sidecar-connectors", "available"),
      capability("sidecar-mcp", "available"),
      capability("sidecar-import", "available"),
    ];
    expect(latchDataPort(facts("browser"), laterAvailable)).toBe("local");
    expect(currentDataPort()).toBe("local");
  });

  it("keeps sidecar latched once resolved as sidecar", () => {
    const available = [
      capability("sidecar-llm", "available"),
      capability("sidecar-connectors", "unavailable"),
      capability("sidecar-mcp", "unavailable"),
      capability("sidecar-import", "unavailable"),
    ];
    expect(latchDataPort(facts("browser"), available)).toBe("sidecar");

    const allUnavailable = sidecarCapabilities.map((id) => capability(id, "unavailable"));
    expect(latchDataPort(facts("browser"), allUnavailable)).toBe("sidecar");
  });
});

describe("writeDestination", () => {
  it("records and returns the write destination without adding enumerable properties", () => {
    const record = { id: "j-1", name: "Job" };
    expect(writeDestination(record)).toBeUndefined();
    expect(recordWriteDestination(record, "sidecar")).toBe(record);
    expect(writeDestination(record)).toBe("sidecar");
    expect(Object.keys(record)).toEqual(["id", "name"]);
  });
});
