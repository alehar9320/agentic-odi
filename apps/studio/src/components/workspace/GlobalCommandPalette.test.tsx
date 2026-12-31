import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { StudioContextValue } from "../../state/StudioContext";
import { GlobalCommandPalette } from "./GlobalCommandPalette";

vi.mock("../../state/StudioContext", () => ({
  useStudio: vi.fn(),
}));

vi.mock("../../lib/composerFocus", () => ({
  hasCommandRunner: () => false,
  runStudioCommand: vi.fn(),
}));

import { useStudio } from "../../state/StudioContext";
import { runStudioCommand } from "../../lib/composerFocus";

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
  navigateTo: vi.fn(),
  closeCustomize: vi.fn(),
  closeSetup: vi.fn(),
  closeStageView: vi.fn(),
  pushToast: vi.fn(),
  openPanel: vi.fn(),
  dismissConnectorSuggestion: vi.fn(),
  refreshConnectors: vi.fn().mockResolvedValue(undefined),
} as unknown as StudioContextValue;

describe("GlobalCommandPalette", () => {
  afterEach(() => {
    window.history.replaceState({}, "", "/");
  });
  it("displays matching conversation under Threads when typing title", () => {
    vi.mocked(useStudio).mockReturnValue(stubContext);
    const onClose = vi.fn();

    render(<GlobalCommandPalette open={true} onClose={onClose} />);

    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "Alpha" } });

    const option = screen.getByRole("option");
    expect(option).toBeInTheDocument();
    expect(option).toHaveTextContent("Project Alpha Discussion");
    expect(screen.getByText("Threads")).toBeInTheDocument();
  });

  it("keeps blank-title thread label and Current thread description consistent while filtering", () => {
    vi.mocked(useStudio).mockReturnValue({
      ...stubContext,
      conversations: [{ id: "conv-blank", title: "   " }],
      conversationId: "conv-blank",
    } as unknown as StudioContextValue);
    const onClose = vi.fn();

    render(<GlobalCommandPalette open={true} onClose={onClose} />);

    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "New conversation" } });

    const option = screen.getByRole("option", { name: /thread.*New conversation.*Current thread/i });
    expect(option).toBeInTheDocument();
    expect(screen.getByText("Threads")).toBeInTheDocument();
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

  it("does not reopen the conversation that is already open and syncs the route when needed", () => {
    window.history.replaceState({}, "", "/");
    const openConversation = vi.fn(async () => undefined);
    const navigateTo = vi.fn();
    const closeCustomize = vi.fn();
    const closeSetup = vi.fn();
    const closeStageView = vi.fn();
    const onClose = vi.fn();

    vi.mocked(useStudio).mockReturnValue({
      ...stubContext,
      conversationId: "conv-1",
      openConversation,
      navigateTo,
      closeCustomize,
      closeSetup,
      closeStageView,
    });

    render(<GlobalCommandPalette open={true} onClose={onClose} />);

    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "Alpha" } });
    fireEvent.click(screen.getByRole("option"));

    expect(openConversation).not.toHaveBeenCalled();
    expect(navigateTo).toHaveBeenCalledWith({ name: "thread", threadId: "conv-1" });
    expect(closeCustomize).toHaveBeenCalled();
    expect(closeSetup).toHaveBeenCalled();
    expect(closeStageView).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("explains why commands are disabled when no command runner is available", () => {
    vi.mocked(useStudio).mockReturnValue(stubContext);
    const onClose = vi.fn();

    render(<GlobalCommandPalette open={true} onClose={onClose} />);

    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "help" } });

    const help = screen.getByRole("option", { name: /Help/ });
    expect(help).toHaveAttribute("disabled");
    expect(help).toHaveAttribute("aria-disabled", "true");
    expect(help).toHaveTextContent(
      "Open a conversation first — Esc closes Settings to return to the thread.",
    );

    fireEvent.keyDown(input, { key: "Enter" });
    expect(onClose).not.toHaveBeenCalled();
    expect(runStudioCommand).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("skips navigation when the active conversation is already on its thread route", () => {
    window.history.replaceState({}, "", "/t/conv-1");
    const openConversation = vi.fn(async () => undefined);
    const navigateTo = vi.fn();
    const onClose = vi.fn();

    vi.mocked(useStudio).mockReturnValue({
      ...stubContext,
      conversationId: "conv-1",
      openConversation,
      navigateTo,
    });

    render(<GlobalCommandPalette open={true} onClose={onClose} />);

    const input = screen.getByRole("combobox");
    fireEvent.change(input, { target: { value: "Alpha" } });
    fireEvent.click(screen.getByRole("option"));

    expect(openConversation).not.toHaveBeenCalled();
    expect(navigateTo).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });
});
