import { fireEvent, render, screen } from "@testing-library/react";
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

describe("Hero starter references (#1392)", () => {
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

  it("shows the three featured references on a first run", () => {
    render(<Hero />);

    for (const reference of featuredStarterReferences()) {
      expect(screen.getByText(reference.title)).toBeTruthy();
    }
    expect(
      screen.getByRole("button", { name: /start with my own context/i }),
    ).toBeTruthy();
  });

  it("routes a chosen reference into setup", () => {
    render(<Hero />);

    fireEvent.click(screen.getByText(featuredStarterReferences()[0].title));

    expect(studio.openSetup).toHaveBeenCalledWith(
      featuredStarterReferences()[0].id,
    );
  });

  it("routes the own-context action into setup with no reference", () => {
    render(<Hero />);

    fireEvent.click(
      screen.getByRole("button", { name: /start with my own context/i }),
    );

    expect(studio.openSetup).toHaveBeenCalledWith();
  });

  it("hides the strip once a brief exists", () => {
    studio.brief = { product_name: "Deploy tool" };
    render(<Hero />);

    expect(screen.queryByText(featuredStarterReferences()[0].title)).toBeNull();
  });

  it("hides the strip once the canvas holds a job", () => {
    studio.canvas = { jobs: [{ id: "JOB-1" }], outcomes: [] };
    render(<Hero />);

    expect(screen.queryByText(featuredStarterReferences()[0].title)).toBeNull();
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
