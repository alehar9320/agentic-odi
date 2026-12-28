import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const studio = vi.hoisted(() => ({
  displayName: "",
  canvas: null as { jobs: unknown[]; outcomes: unknown[] } | null,
  llmHealth: { healthy: true as boolean | null, message: "ok" },
  brief: null as Record<string, unknown> | null,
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

import { Hero } from "./Hero";

describe("Hero empty stage (#1697)", () => {
  beforeEach(() => {
    studio.displayName = "";
    studio.canvas = null;
    studio.brief = null;
  });

  it("renders the quiet anchor line and nothing else", () => {
    render(<Hero />);

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Find what's worth building.",
    );
    expect(document.querySelector(".hero__starters")).toBeNull();
  });

  it("does not borrow a problem space on the hero", () => {
    render(<Hero />);

    expect(screen.queryByText(/or borrow a problem space to start from/i)).toBeNull();
    expect(screen.queryByText(/show 3 more alternatives/i)).toBeNull();
    expect(screen.queryByText(/start with my own context/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /start with my own context/i })).toBeNull();
  });

  it("keeps the brief eyebrow above the line", () => {
    studio.brief = { product_name: "Deploy tool" };
    render(<Hero />);

    expect(screen.getByText("Deploy tool")).toHaveClass("hero__eyebrow");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Find what's worth building.",
    );
  });
});
