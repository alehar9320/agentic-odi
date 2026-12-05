import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StudioBrief, ConnectorPreset } from "../../types";

const studio = vi.hoisted(() => ({
  brief: null as StudioBrief | null,
  canvas: { jobs: [], outcomes: [], evidence: [], steps: [], source: "local" as const },
  saveBrief: vi.fn(),
  createJob: vi.fn(),
  updateJob: vi.fn(),
  clearChat: vi.fn(),
  closeSetup: vi.fn(),
  openPanel: vi.fn(),
  pushNotice: vi.fn(),
  pushToast: vi.fn(),
  sendMessage: vi.fn(),
  llmHealth: { healthy: true as boolean | null, message: "ok" },
  pendingStarterReferenceId: null as string | null,
  connectorSuggestions: [] as string[],
  presets: [] as ConnectorPreset[],
  dismissConnectorSuggestion: vi.fn(),
  refreshConnectors: vi.fn(),
  settings: {
    base_url: "http://localhost:8001/v1",
    api_key: "local",
    model_name: "local-tools-model",
    mcp_url: "http://localhost:8000/mcp",
  },
}));

vi.mock("../../state/StudioContext", () => ({
  useStudio: () => studio,
}));

import { IntroConversation } from "./IntroConversation";

function renderIntroConversation(pendingStarterReferenceId: string | null = null) {
  studio.pendingStarterReferenceId = pendingStarterReferenceId;
  studio.brief = null;
  studio.saveBrief.mockClear();
  studio.createJob.mockClear();
  studio.updateJob.mockClear();
  studio.clearChat.mockClear();
  studio.closeSetup.mockClear();
  studio.pushToast.mockClear();

  return render(<IntroConversation />);
}

describe("IntroConversation with starter references", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Clear localStorage
    window.localStorage.clear();
  });

  it("shows StarterReferencePicker when empty and no starter reference pre-selected", () => {
    renderIntroConversation(null);

    expect(screen.getByRole("list", { name: "Starter references" })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
  });

  it("applies starter reference and shows summary when pre-selected", async () => {
    renderIntroConversation("yc-rfs-ai-agent-observability");

    // Should immediately show the summary with pre-filled answers
    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Does this look like you?");
    });

    // Check that the summary rows have the pre-filled values (in the editable buttons)
    expect(screen.getByRole("button", { name: /Edit you/ })).toHaveTextContent(/I'm the PM for an AI agent observability platform/);
    expect(screen.getByRole("button", { name: /Edit customer/ })).toHaveTextContent(/The platform engineer on call at 2am/);
  });

  it("shows notice when starter reference is loaded", async () => {
    renderIntroConversation("yc-rfs-ai-agent-observability");

    await waitFor(() => {
      expect(screen.getByText(/Loaded starter reference: AI agent observability/)).toBeInTheDocument();
    });
  });

  it("allows selecting a different starter reference from the picker", () => {
    renderIntroConversation(null);

    // Initially shows picker
    expect(screen.getByRole("list", { name: "Starter references" })).toBeInTheDocument();

    // Click the second reference
    const cards = screen.getAllByRole("listitem");
    fireEvent.click(cards[1]);

    // Should now show summary with the second reference's data
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Does this look like you?");
    expect(screen.getByRole("button", { name: /Edit you/ })).toHaveTextContent(/I'm the PM for a cloud cost attribution tool/);
  });

  it("allows choosing 'I'll enter my own context' to start fresh", () => {
    renderIntroConversation(null);

    fireEvent.click(screen.getByRole("button", { name: "I'll enter my own context" }));

    // Should show the first question (rendered as bold text in assistant message)
    expect(screen.getByText(/What are you working on, and what's your part in it?/)).toBeInTheDocument();
  });

  it("saves brief with starter_reference metadata when finishing from a starter reference", async () => {
    renderIntroConversation("yc-rfs-ai-agent-observability");

    // Wait for summary to appear (starter reference applied)
    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Does this look like you?");
    });
    // Wait for notice to appear (starter reference loaded)
    await waitFor(() => {
      expect(screen.getByText(/Loaded starter reference: AI agent observability/)).toBeInTheDocument();
    });

    // Click "Looks like me"
    fireEvent.click(screen.getByRole("button", { name: "Looks like me" }));

    // Wait for saveBrief to be called
    await waitFor(() => {
      expect(studio.saveBrief).toHaveBeenCalled();
    });

    // Check that starter_reference was included
    const savedBrief = studio.saveBrief.mock.calls[0][0];
    expect(savedBrief.starter_reference).toBeDefined();
    expect(savedBrief.starter_reference?.id).toBe("yc-rfs-ai-agent-observability");
    expect(savedBrief.starter_reference?.title).toBe("AI agent observability");
    expect(savedBrief.starter_reference?.source_label).toBe("YC RFS · Winter 2027");
    expect(savedBrief.starter_reference?.source_url).toBe("https://www.ycombinator.com/rfs/ai-agent-observability");
    expect(savedBrief.starter_reference?.batch).toBe("Winter 2027");
  });

  it("does not include starter_reference when starting from scratch", async () => {
    renderIntroConversation(null);

    fireEvent.click(screen.getByRole("button", { name: "I'll enter my own context" }));

    // Fill in all answers quickly
    const composer = screen.getByPlaceholderText("In your own words…");
    fireEvent.change(composer, { target: { value: "I'm a PM" } });
    fireEvent.keyDown(composer, { key: "Enter" });

    fireEvent.change(composer, { target: { value: "Engineers" } });
    fireEvent.keyDown(composer, { key: "Enter" });

    fireEvent.change(composer, { target: { value: "Ship faster" } });
    fireEvent.keyDown(composer, { key: "Enter" });

    fireEvent.change(composer, { target: { value: "Deploy is slow" } });
    fireEvent.keyDown(composer, { key: "Enter" });

    fireEvent.change(composer, { target: { value: "Some notes" } });
    fireEvent.keyDown(composer, { key: "Enter" });

    // Click "Looks like me"
    await waitFor(() => {
      fireEvent.click(screen.getByRole("button", { name: "Looks like me" }));
    });

    await waitFor(() => {
      expect(studio.saveBrief).toHaveBeenCalled();
    });

    const savedBrief = studio.saveBrief.mock.calls[0][0];
    expect(savedBrief.starter_reference).toBeUndefined();
  });
});