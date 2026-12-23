import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { StudioContextValue } from "../../state/StudioContext";
import { GlobalCommandPalette } from "./GlobalCommandPalette";

vi.mock("../../state/StudioContext", () => ({
  useStudio: vi.fn(),
}));

import { useStudio } from "../../state/StudioContext";

const stubContext = {
  settings: { base_url: "", api_key: "", model_name: "m", mcp_url: "" },
  llmHealth: { healthy: null, message: "" },
  brief: null,
  connectorSuggestions: [],
  presets: [],
  conversations: [
    { id: "conv-1", title: "Project Alpha Discussion" },
    { id: "conv-2", title: "Bug Fixing Session" },
  ],
  conversationId: "conv-other",
  openConversation: vi.fn(),
  closeCustomize: vi.fn(),
  closeSetup: vi.fn(),
  closeStageView: vi.fn(),
  pushToast: vi.fn(),
  openPanel: vi.fn(),
  dismissConnectorSuggestion: vi.fn(),
  refreshConnectors: vi.fn().mockResolvedValue(undefined),
} as unknown as StudioContextValue;

describe("GlobalCommandPalette", () => {
  it("displays matching conversation under Conversations when typing title", () => {
    vi.mocked(useStudio).mockReturnValue(stubContext);
    const onClose = vi.fn();

    render(<GlobalCommandPalette open={true} onClose={onClose} />);

    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "Alpha" } });

    const option = screen.getByRole("option");
    expect(option).toBeInTheDocument();
    expect(option).toHaveTextContent("Project Alpha Discussion");
    expect(screen.getByText("Conversations")).toBeInTheDocument();
  });

  it("selecting conversation closes overlays and opens the conversation", () => {
    const openConversation = vi.fn(async () => undefined);
    const closeCustomize = vi.fn();
    const closeSetup = vi.fn();
    const closeStageView = vi.fn();
    const onClose = vi.fn();

    vi.mocked(useStudio).mockReturnValue({
      ...stubContext,
      openConversation,
      closeCustomize,
      closeSetup,
      closeStageView,
    });

    render(<GlobalCommandPalette open={true} onClose={onClose} />);

    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "Alpha" } });

    const option = screen.getByRole("option");
    fireEvent.click(option);

    expect(openConversation).toHaveBeenCalledWith("conv-1");
    expect(closeCustomize).toHaveBeenCalled();
    expect(closeSetup).toHaveBeenCalled();
    expect(closeStageView).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("does not reopen the conversation that is already open", () => {
    const openConversation = vi.fn(async () => undefined);
    const closeCustomize = vi.fn();
    const closeSetup = vi.fn();
    const closeStageView = vi.fn();
    const onClose = vi.fn();

    vi.mocked(useStudio).mockReturnValue({
      ...stubContext,
      conversationId: "conv-1",
      openConversation,
      closeCustomize,
      closeSetup,
      closeStageView,
    });

    render(<GlobalCommandPalette open={true} onClose={onClose} />);

    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "Alpha" } });
    fireEvent.click(screen.getByRole("option"));

    expect(openConversation).not.toHaveBeenCalled();
    expect(closeCustomize).toHaveBeenCalled();
    expect(closeSetup).toHaveBeenCalled();
    expect(closeStageView).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });
});
