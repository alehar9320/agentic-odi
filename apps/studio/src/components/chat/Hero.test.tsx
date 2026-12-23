import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Hero } from "./Hero";

const harness = vi.hoisted(() => ({
  state: {
    displayName: "Test User",
    canvas: { jobs: [], outcomes: [], steps: [], evidence: [], source: "local" as const },
    brief: null as { product_name?: string; job_statement?: string; target_user?: string } | null,
    llmHealth: { healthy: true, message: "ok" },
    openSetup: vi.fn(),
    settings: { base_url: "http://llm", api_key: "k", model_name: "m", mcp_url: "http://mcp" },
    mcpReachable: true,
    hostPolicyReason: null as null | { sentence: string; action: { label: string; kind: "add-model" } },
  },
}));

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

vi.mock("../../state/StudioContext", () => ({
  useStudio: () => harness.state,
}));

vi.mock("../../onboarding/context", () => ({
  useOnboarding: () => ({ enabled: false, openTour: vi.fn() }),
}));

describe("Hero", () => {
  afterEach(() => {
    harness.state.canvas = { jobs: [], outcomes: [], steps: [], evidence: [], source: "local" as const };
    harness.state.brief = null;
    vi.clearAllMocks();
  });

  it("shows starter references when empty (no brief, no jobs)", () => {
    render(<Hero />);

    // Should show the hero headline
    expect(screen.getByText("What do you want to win?")).toBeInTheDocument();

    // Should show starter references picker
    expect(screen.getByRole("region", { name: /starter references/i })).toBeInTheDocument();

    // Should show 3 featured starter references
    expect(screen.getByText("AI agents for enterprise workflows")).toBeInTheDocument();
    expect(screen.getByText("Developer tools that explain themselves")).toBeInTheDocument();
    expect(screen.getByText("Climate finance for small projects")).toBeInTheDocument();

    // Should show "more" toggle for additional references
    expect(screen.getByText("2 more…")).toBeInTheDocument();

    // Should show "Start with my own context" button
    expect(screen.getByRole("button", { name: /start with my own context/i })).toBeInTheDocument();
  });

  it("hides starter references when brief exists", () => {
    harness.state.brief = { product_name: "Test Product", job_statement: "Test job", target_user: "Test users" };
    render(<Hero />);

    expect(screen.getByText("Test Product")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /starter references/i })).not.toBeInTheDocument();
  });

  it("hides starter references when jobs exist", () => {
    harness.state.canvas = { jobs: [{ id: "JOB-1" }], outcomes: [], steps: [], evidence: [], source: "local" as const } as unknown as typeof harness.state.canvas;
    render(<Hero />);

    expect(screen.getByText("What do you want to win?")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /starter references/i })).not.toBeInTheDocument();
  });

  it("shows starter references when outcomes exist but no jobs and no brief", () => {
    harness.state.canvas = { jobs: [], outcomes: [{ id: "O-1", opportunity_score: 0.5 }], steps: [], evidence: [], source: "local" as const } as unknown as typeof harness.state.canvas;
    render(<Hero />);

    // Outcomes without jobs still counts as empty for starter references
    expect(screen.getByRole("region", { name: /starter references/i })).toBeInTheDocument();
  });

  it("shows source links for starter references", () => {
    render(<Hero />);

    const links = screen.getAllByRole("link", { name: /source:/i });
    expect(links.length).toBeGreaterThanOrEqual(3);
    expect(links[0]).toHaveAttribute("href", "https://www.ycombinator.com/rfs/ai-agents-enterprise-workflows");
    expect(links[0]).toHaveAttribute("target", "_blank");
    expect(links[0]).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("calls openSetup with starter reference ID when a reference is selected", () => {
    render(<Hero />);

    // Click on the first starter reference
    const firstRef = screen.getByText("AI agents for enterprise workflows");
    fireEvent.click(firstRef);

    expect(harness.state.openSetup).toHaveBeenCalledWith("yc-rfs-winter-2027-ai-agents");
  });

  it("calls openSetup without reference ID when 'Start with my own context' is clicked", () => {
    render(<Hero />);

    const ownContextBtn = screen.getByRole("button", { name: /start with my own context/i });
    fireEvent.click(ownContextBtn);

    expect(harness.state.openSetup).toHaveBeenCalledWith();
  });
});