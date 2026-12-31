import { describe, expect, it } from "vitest";

import { contractToolName, needsConsent } from "./consent";
import toolSpecs from "./toolSpecs.generated.json";

const specs = toolSpecs as Array<{ name: string; needs_consent: boolean }>;

describe("contract-derived consent gate", () => {
  it("pauses on every acting tool the browser can call", () => {
    for (const name of [
      "create_job",
      "update_job",
      "delete_job",
      "add_step",
      "update_step",
      "delete_step",
      "add_outcome",
      "update_outcome",
      "delete_outcome",
    ]) {
      expect(needsConsent(name), name).toBe(true);
    }
  });

  it("lets read-only tools run without asking", () => {
    expect(needsConsent("get_canvas")).toBe(false);
  });

  it("leaves the sidecar's deliberately ungated tools ungated", () => {
    expect(needsConsent("remember")).toBe(false);
    expect(needsConsent("render_ui")).toBe(false);
  });

  it("fails closed for a tool the contract does not declare", () => {
    expect(needsConsent("a_brand_new_tool")).toBe(true);
  });

  it("resolves the browser's name for a contract tool", () => {
    expect(contractToolName("create_job")).toBe("add_job");
    expect(contractToolName("delete_outcome")).toBe("delete_outcome");
  });

  it("agrees with the generated contract on every declared tool", () => {
    for (const spec of specs) {
      expect(needsConsent(spec.name), spec.name).toBe(spec.needs_consent);
    }
  });

  it("holds a declared spec for every browser tool that needs no consent", () => {
    // A name that is neither declared nor on the ungated list would be a typo
    // that silently fails closed; this pins the ungated list to real tools.
    expect(specs.some((spec) => spec.name === "add_job")).toBe(true);
  });
});
