import { describe, expect, it } from "vitest";

import { CAPABILITY_CATALOG, definitionFor } from "./catalog";

describe("capability catalog", () => {
  it("lists the twelve ids in stable order", () => {
    expect(CAPABILITY_CATALOG.map((entry) => entry.id)).toEqual([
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
  });

  it("puts every entry in one of the three groups", () => {
    for (const entry of CAPABILITY_CATALOG) {
      expect(["device", "model", "sidecar"]).toContain(entry.group);
    }
  });

  it("gives every entry a non-empty label and description", () => {
    for (const entry of CAPABILITY_CATALOG) {
      expect(entry.label.length).toBeGreaterThan(0);
      expect(entry.description.length).toBeGreaterThan(0);
    }
  });

  it("looks a definition up by id and uses main's #517 groups", () => {
    expect(definitionFor("browser-model").group).toBe("model");
    expect(definitionFor("sidecar-llm").group).toBe("sidecar");
    expect(definitionFor("sidecar-mcp").label).toBe("Sidecar MCP");
  });
});
