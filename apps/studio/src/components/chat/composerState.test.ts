import { describe, expect, it } from "vitest";

import { CLAIMS_PART, SURFACE_PART } from "../../assistant/convert";
import {
  deriveComposerState,
  resolveComposerVisualState,
  selectComposerRuntimeState,
} from "./composerState";

describe("deriveComposerState", () => {
  it("returns idle when all flags are false", () => {
    expect(
      deriveComposerState({
        isRunning: false,
        isDictating: false,
        hasPendingApproval: false,
        hasAssistantOutput: false,
        isOffline: false,
      }),
    ).toBe("idle");
  });

  it("returns offline when only isOffline is true", () => {
    expect(
      deriveComposerState({
        isRunning: false,
        isDictating: false,
        hasPendingApproval: false,
        hasAssistantOutput: false,
        isOffline: true,
      }),
    ).toBe("offline");
  });

  it("returns thinking when running without assistant output", () => {
    expect(
      deriveComposerState({
        isRunning: true,
        isDictating: false,
        hasPendingApproval: false,
        hasAssistantOutput: false,
        isOffline: false,
      }),
    ).toBe("thinking");
  });

  it("returns streaming when running with assistant output", () => {
    expect(
      deriveComposerState({
        isRunning: true,
        isDictating: false,
        hasPendingApproval: false,
        hasAssistantOutput: true,
        isOffline: false,
      }),
    ).toBe("streaming");
  });

  it("returns approval when hasPendingApproval is true, regardless of isRunning", () => {
    expect(
      deriveComposerState({
        isRunning: true,
        isDictating: false,
        hasPendingApproval: true,
        hasAssistantOutput: true,
        isOffline: true,
      }),
    ).toBe("approval");

    expect(
      deriveComposerState({
        isRunning: false,
        isDictating: false,
        hasPendingApproval: true,
        hasAssistantOutput: false,
        isOffline: false,
      }),
    ).toBe("approval");
  });

  it("returns dictating above all other states", () => {
    expect(
      deriveComposerState({
        isRunning: true,
        isDictating: true,
        hasPendingApproval: true,
        hasAssistantOutput: true,
        isOffline: true,
      }),
    ).toBe("dictating");
  });
});

describe("selectComposerRuntimeState", () => {
  it("returns dictating when composer.dictation is non-null", () => {
    const state = {
      thread: { isRunning: true, messages: [] },
      composer: { dictation: { status: { type: "running" } } },
    };
    expect(selectComposerRuntimeState(state)).toBe("dictating");
  });

  it("returns approval when the last assistant message has an unresolved tool-call approval", () => {
    const state = {
      thread: {
        isRunning: false,
        messages: [
          { role: "user", content: [{ type: "text", text: "Do it" }] },
          {
            role: "assistant",
            content: [
              {
                type: "tool-call",
                toolCallId: "tc-1",
                toolName: "record_outcome",
                approval: { id: "ap-1", prompt: "Allow?" },
              },
            ],
          },
        ],
      },
      composer: { dictation: null },
    };
    expect(selectComposerRuntimeState(state)).toBe("approval");
  });

  it("does not return approval once the tool-call has a result or approved decision", () => {
    const withResult = {
      thread: {
        isRunning: true,
        messages: [
          {
            role: "assistant",
            content: [
              {
                type: "tool-call",
                toolCallId: "tc-1",
                approval: { id: "ap-1", prompt: "Allow?" },
                result: { status: "ok" },
              },
            ],
          },
        ],
      },
      composer: { dictation: null },
    };
    expect(selectComposerRuntimeState(withResult)).toBe("thinking");

    const withDecision = {
      thread: {
        isRunning: true,
        messages: [
          {
            role: "assistant",
            content: [
              {
                type: "tool-call",
                toolCallId: "tc-1",
                approval: { id: "ap-1", prompt: "Allow?", approved: true },
              },
            ],
          },
        ],
      },
      composer: { dictation: null },
    };
    expect(selectComposerRuntimeState(withDecision)).toBe("thinking");
  });

  it("returns streaming when running and last assistant message has non-empty text, claims, or surface data", () => {
    const withText = {
      thread: {
        isRunning: true,
        messages: [{ role: "assistant", content: [{ type: "text", text: "Hello" }] }],
      },
      composer: { dictation: null },
    };
    expect(selectComposerRuntimeState(withText)).toBe("streaming");

    const withClaims = {
      thread: {
        isRunning: true,
        messages: [{ role: "assistant", content: [{ type: "data", name: CLAIMS_PART, data: {} }] }],
      },
      composer: { dictation: null },
    };
    expect(selectComposerRuntimeState(withClaims)).toBe("streaming");

    const withSurface = {
      thread: {
        isRunning: true,
        messages: [{ role: "assistant", content: [{ type: "data", name: SURFACE_PART, data: {} }] }],
      },
      composer: { dictation: null },
    };
    expect(selectComposerRuntimeState(withSurface)).toBe("streaming");
  });

  it("returns thinking when running with user message, empty assistant text, or reasoning only", () => {
    expect(
      selectComposerRuntimeState({
        thread: { isRunning: true, messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }] },
        composer: { dictation: null },
      }),
    ).toBe("thinking");

    expect(
      selectComposerRuntimeState({
        thread: {
          isRunning: true,
          messages: [
            {
              role: "assistant",
              content: [
                { type: "reasoning", text: "Thinking..." },
                { type: "text", text: "   " },
              ],
            },
          ],
        },
        composer: { dictation: null },
      }),
    ).toBe("thinking");
  });

  it("returns identical primitive strings across streaming chunks (Object.is)", () => {
    const first = selectComposerRuntimeState({
      thread: {
        isRunning: true,
        messages: [{ role: "assistant", content: [{ type: "text", text: "Chunk 1" }] }],
      },
      composer: { dictation: null },
    });
    const second = selectComposerRuntimeState({
      thread: {
        isRunning: true,
        messages: [{ role: "assistant", content: [{ type: "text", text: "Chunk 1 Chunk 2" }] }],
      },
      composer: { dictation: null },
    });
    expect(Object.is(first, second)).toBe(true);
  });

  it("reads approval and streaming output from activeTurnId even when a later turn exists", () => {
    const state = {
      thread: {
        isRunning: true,
        messages: [
          {
            id: "a-1",
            role: "assistant",
            content: [
              {
                type: "tool-call",
                toolCallId: "tc-1",
                toolName: "record_outcome",
                approval: { id: "ap-1", prompt: "Allow?" },
              },
            ],
          },
          {
            id: "a-2",
            role: "assistant",
            content: [{ type: "text", text: "Later settled turn" }],
          },
        ],
      },
      composer: { dictation: null },
    };

    expect(selectComposerRuntimeState(state, "a-1")).toBe("approval");
    expect(selectComposerRuntimeState(state)).toBe("streaming");
  });
});

describe("resolveComposerVisualState", () => {
  it("returns offline only when runtimeState is idle and isOffline is true", () => {
    expect(resolveComposerVisualState("idle", true)).toBe("offline");
    expect(resolveComposerVisualState("idle", false)).toBe("idle");
    expect(resolveComposerVisualState("thinking", true)).toBe("thinking");
    expect(resolveComposerVisualState("streaming", true)).toBe("streaming");
    expect(resolveComposerVisualState("approval", true)).toBe("approval");
    expect(resolveComposerVisualState("dictating", true)).toBe("dictating");
  });
});
