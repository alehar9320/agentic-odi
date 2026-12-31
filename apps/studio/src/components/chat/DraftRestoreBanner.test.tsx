import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readSavedDraft, writeSavedDraft } from "../../assistant/draftPersistence";
import { StudioRuntimeProvider } from "../../assistant/StudioRuntime";
import type { StudioContextValue } from "../../state/StudioContext";
import { ThreadComposer } from "./ThreadComposer";

vi.mock("../../state/StudioContext", () => ({ useStudio: vi.fn() }));

// The canvas slice hooks (#1089) read the same mocked studio, so a component
// that migrated to `useCanvasState` sees the canvas its test already sets up.
vi.mock("../../state/canvas/CanvasContext", async () => {
  const { useStudio } = await import("../../state/StudioContext");
  const useCanvasState = () => {
    const studio = useStudio() as unknown as Record<string, unknown>;
    const canvasState = studio.canvasState as { data?: unknown } | undefined;
    const canvas = studio.canvas ?? canvasState?.data ?? null;
    return {
      canvas,
      canvasLoading: studio.canvasLoading === true,
      canvasCached: studio.canvasCached === true,
      canvasState: canvasState ?? { kind: "ready", data: canvas },
      canvasError: studio.canvasError ?? null,
    };
  };
  const useCanvasActions = () => useStudio();
  return { useCanvasState, useCanvasActions };
});

import { useStudio } from "../../state/StudioContext";

function stubContext(conversationId: string | null = null): StudioContextValue {
  return {
    conversationId,
    settings: { base_url: "", api_key: "", model_name: "test-model", mcp_url: "", display_name: "" },
    llmHealth: { healthy: true, message: "" },
    brief: null,
    canvas: null,
    connectorSuggestions: [],
    presets: [],
    dismissConnectorSuggestion: vi.fn(),
    refreshConnectors: vi.fn(async () => {}),
    messages: [],
    streaming: false,
    sendMessage: vi.fn(async () => {}),
    regenerateFrom: vi.fn(async () => {}),
    editFrom: vi.fn(async () => {}),
    switchBranch: vi.fn(),
    respondToApproval: vi.fn(async () => {}),
    stopStreaming: vi.fn(),
    pushToast: vi.fn(),
    saveSettings: vi.fn(async () => {}),
    openPanel: vi.fn(),
  } as unknown as StudioContextValue;
}

describe("DraftRestoreBanner", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows a saved draft when composer is empty and restores it on click", () => {
    writeSavedDraft("conv-1", "Synthesize Q4 churn interviews");
    vi.mocked(useStudio).mockReturnValue(stubContext("conv-1"));

    render(
      <StudioRuntimeProvider>
        <ThreadComposer onCommand={() => {}} />
      </StudioRuntimeProvider>,
    );

    expect(screen.getByText("Synthesize Q4 churn interviews")).toBeInTheDocument();
    const meta = screen.getByText(/unsent draft ·/i);
    expect(meta).toBeInTheDocument();
    expect(meta.querySelector("time")).toHaveAttribute(
      "datetime",
      readSavedDraft("conv-1")?.savedAt,
    );

    fireEvent.click(screen.getByRole("button", { name: "Restore" }));

    const input = screen.getByRole("textbox", { name: "Message the studio" }) as HTMLTextAreaElement;
    expect(input.value).toBe("Synthesize Q4 churn interviews");
    expect(screen.queryByText(/unsent draft ·/i)).toBeNull();
  });

  it("discards a saved draft and clears storage when Discard is clicked", () => {
    writeSavedDraft("conv-2", "Abandoned question");
    vi.mocked(useStudio).mockReturnValue(stubContext("conv-2"));

    render(
      <StudioRuntimeProvider>
        <ThreadComposer onCommand={() => {}} />
      </StudioRuntimeProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Discard the draft" }));

    expect(readSavedDraft("conv-2")).toBeNull();
    expect(screen.queryByText("Abandoned question")).toBeNull();
  });

  it("persists typed drafts after debounce, clears them when emptied, and tracks conversation switches", () => {
    vi.useFakeTimers();
    writeSavedDraft("conv-b", "Draft belonging to B");
    vi.mocked(useStudio).mockReturnValue(stubContext("conv-a"));

    const { rerender } = render(
      <StudioRuntimeProvider>
        <ThreadComposer onCommand={() => {}} />
      </StudioRuntimeProvider>,
    );

    expect(screen.queryByText(/unsent draft ·/i)).toBeNull();

    const input = screen.getByRole("textbox", { name: "Message the studio" });
    fireEvent.change(input, { target: { value: "Work in progress for A" } });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(readSavedDraft("conv-a")?.text).toBe("Work in progress for A");

    fireEvent.change(input, { target: { value: "" } });
    expect(readSavedDraft("conv-a")).toBeNull();

    vi.mocked(useStudio).mockReturnValue(stubContext("conv-b"));
    rerender(
      <StudioRuntimeProvider>
        <ThreadComposer onCommand={() => {}} />
      </StudioRuntimeProvider>,
    );

    expect(screen.getByText("Draft belonging to B")).toBeInTheDocument();
    expect(readSavedDraft("conv-b")?.text).toBe("Draft belonging to B");
  });
});
