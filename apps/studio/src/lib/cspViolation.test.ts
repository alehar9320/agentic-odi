import { describe, expect, it } from "vitest";

import { hostPolicyBlockedReason } from "./blockedReason";
import { hostPolicyBlock, originAllowed, originOf } from "./cspViolation";

const ENDPOINT = "https://example-llm.invalid/v1/chat/completions";

describe("hostPolicyBlock", () => {
  it("maps a connect-src block on the configured endpoint to the endpoint capability", () => {
    expect(
      hostPolicyBlock(
        { effectiveDirective: "connect-src", blockedURI: "https://example-llm.invalid/v1/chat" },
        ENDPOINT,
      ),
    ).toEqual({
      capability: "endpoint-model",
      reason: "blocked-by-host-policy",
      origin: "https://example-llm.invalid",
    });
  });

  it("ignores a connect-src block on an origin the person did not configure", () => {
    expect(
      hostPolicyBlock(
        { effectiveDirective: "connect-src", blockedURI: "https://telemetry.invalid/beacon" },
        ENDPOINT,
      ),
    ).toBeNull();
  });

  it("ignores every directive other than connect-src", () => {
    expect(
      hostPolicyBlock(
        { effectiveDirective: "img-src", blockedURI: "https://example-llm.invalid/logo.png" },
        ENDPOINT,
      ),
    ).toBeNull();
  });

  it("reads the directive from violatedDirective when effectiveDirective is absent", () => {
    expect(
      hostPolicyBlock(
        {
          violatedDirective: "connect-src 'self'; img-src *",
          blockedURI: "https://example-llm.invalid/v1",
        },
        ENDPOINT,
      )?.origin,
    ).toBe("https://example-llm.invalid");
  });

  it("says nothing when there is no configured endpoint or no usable URI", () => {
    expect(hostPolicyBlock({ effectiveDirective: "connect-src", blockedURI: "inline" }, ENDPOINT)).toBeNull();
    expect(hostPolicyBlock({ effectiveDirective: "connect-src", blockedURI: ENDPOINT }, null)).toBeNull();
    expect(hostPolicyBlock(null, ENDPOINT)).toBeNull();
  });

  it("resolves an origin only from a URL", () => {
    expect(originOf("https://example-llm.invalid/v1")).toBe("https://example-llm.invalid");
    expect(originOf("inline")).toBeNull();
    expect(originOf("")).toBeNull();
  });

  it("admits an origin the list names, including a wildcard port", () => {
    const allowed = ["https://api.openai.com", "http://localhost:*"];
    expect(originAllowed("https://api.openai.com", allowed)).toBe(true);
    expect(originAllowed("https://api.openai.com/v1", allowed)).toBe(true);
    expect(originAllowed("http://localhost:11434", allowed)).toBe(true);
  });

  it("refuses an origin the list does not name, and one that is not a URL", () => {
    const allowed = ["https://api.openai.com", "http://localhost:*"];
    expect(originAllowed("https://example-llm.invalid", allowed)).toBe(false);
    expect(originAllowed("http://127.0.0.1:11434", allowed)).toBe(false);
    expect(originAllowed(null, allowed)).toBe(false);
    expect(originAllowed("https://api.openai.com", [])).toBe(false);
  });

  it("explains the block in one sentence naming the rejected origin", () => {
    const reason = hostPolicyBlockedReason("https://example-llm.invalid");
    expect(reason.sentence).toBe(
      "This page's security policy can only call approved model providers. https://example-llm.invalid isn't one of them.",
    );
    expect(reason.action).toEqual({ label: "Use a supported provider", kind: "add-model" });
  });
});
