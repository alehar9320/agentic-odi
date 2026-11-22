import { describe, expect, it } from "vitest";

import { hostPolicyBlockedReason } from "./blockedReason";
import { hostPolicyBlock, originOf } from "./cspViolation";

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

  it("explains the block in one sentence naming the rejected origin", () => {
    const reason = hostPolicyBlockedReason("https://example-llm.invalid");
    expect(reason.sentence).toBe(
      "This hosted page can only call approved model providers. https://example-llm.invalid isn't one of them.",
    );
    expect(reason.action).toEqual({ label: "Use a supported provider", kind: "add-model" });
  });
});
