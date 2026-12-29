import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const studio = vi.hoisted(() => ({
  displayName: "",
  canvas: null as { jobs: unknown[]; outcomes: unknown[] } | null,
  llmHealth: { healthy: true as boolean | null, message: "ok" },
  brief: null as Record<string, unknown> | null,
  openSetup: vi.fn(),
  focusSubject: vi.fn(),
  openConversation: vi.fn(),
  openPanel: vi.fn(),
  conversationId: null as string | null,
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
  useStudio: () => studio,
}));

import { featuredStarterReferences } from "../../lib/starterReferences";
import { Hero } from "./Hero";

describe("Hero empty state (#1697)", () => {
  beforeEach(() => {
    studio.displayName = "";
    studio.canvas = null;
    studio.brief = null;
    studio.openSetup.mockClear();
    studio.focusSubject.mockClear();
    studio.openConversation.mockClear();
    studio.openPanel.mockClear();
    studio.conversationId = null;
    localStorage.clear();
  });

  it("renders no starter shelf, no borrowed problem spaces, and no reference picker", () => {
    render(<Hero />);

    expect(document.querySelector(".hero__starters")).toBeNull();
    expect(screen.queryByText(/Or borrow a problem space/i)).toBeNull();
    expect(screen.queryByText(/Show 3 more alternatives/i)).toBeNull();
    expect(screen.queryByText(/Start with my own context/i)).toBeNull();
    expect(screen.queryByText(featuredStarterReferences()[0].title)).toBeNull();
    expect(screen.queryByRole("button", { name: /start with my own context/i })).toBeNull();
    expect(studio.openSetup).not.toHaveBeenCalled();
  });

  it("renders one quiet headline with no subtext competing with it", () => {
    render(<Hero />);

    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent ?? "").toContain("Find what's worth building");
    expect(document.querySelector(".hero__sub")).toBeNull();
  });

  it("keeps the product eyebrow when a brief exists", () => {
    studio.brief = { product_name: "Deploy tool" };
    render(<Hero />);

    expect(screen.getByText("Deploy tool")).toBeTruthy();
    expect(screen.queryByText(featuredStarterReferences()[0].title)).toBeNull();
  });

  it("does not hand the empty state a job or a brief starter", () => {
    studio.canvas = { jobs: [{ id: "JOB-1" }], outcomes: [] };
    render(<Hero />);

    expect(screen.queryByText(featuredStarterReferences()[0].title)).toBeNull();
    expect(screen.queryByText(/Show 3 more alternatives/i)).toBeNull();
  });

  it("does not wire the removed shelf into setup", () => {
    studio.brief = { product_name: "Deploy tool" };
    studio.canvas = { jobs: [{ id: "JOB-1" }], outcomes: [] };
    render(<Hero />);

    expect(studio.openSetup).not.toHaveBeenCalled();
  });

  it("shows the resume card for a saved outcome on a returning board", () => {
    localStorage.setItem(
      "studio.session",
      JSON.stringify({
        schema_version: 1,
        job_id: null,
        step_id: null,
        outcome_id: "O-1",
      }),
    );
    studio.canvas = {
      jobs: [{ id: "JOB-1", name: "Reconcile the close" }],
      steps: [],
      outcomes: [
        {
          id: "O-1",
          job_id: "JOB-1",
          statement: "Minimize the time it takes to reconcile the close.",
          opportunity_score: null,
        },
      ],
      evidence: [],
      source: "local",
    } as unknown as { jobs: unknown[]; outcomes: unknown[] };

    render(<Hero />);

    expect(screen.getByText("Pick up where you left off")).toBeTruthy();
    expect(
      screen.getByText("Minimize the time it takes to reconcile the close."),
    ).toBeTruthy();
    expect(
      screen.getByText("One outcome is saved but not scored yet."),
    ).toBeTruthy();
  });

  it("hides the resume card on a first run", () => {
    render(<Hero />);

    expect(screen.queryByText("Pick up where you left off")).toBeNull();
  });
});
