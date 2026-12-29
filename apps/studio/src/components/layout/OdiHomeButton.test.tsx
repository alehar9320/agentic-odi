import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { OdiHomeButton } from "./OdiHomeButton";
import type { CanvasData } from "../../types";

vi.mock("../../state/canvas/CanvasContext", () => ({
  useCanvasState: vi.fn(),
}));

import { useCanvasState } from "../../state/canvas/CanvasContext";

function canvasWith(outcomes: CanvasData["outcomes"], steps: CanvasData["steps"]): CanvasData {
  return {
    jobs: [{ id: "job-1", name: "Close the month" }],
    steps,
    outcomes,
    source: "local",
  } as unknown as CanvasData;
}

function scoredOutcome(id: string, score: number) {
  return { id, job_id: "job-1", opportunity_score: score } as CanvasData["outcomes"][number];
}

function stepsForJob(count: number): CanvasData["steps"] {
  return Array.from({ length: count }, (_, index) => ({
    id: `step-${index}`,
    job_id: "job-1",
    order: index + 1,
    stage: null,
  }));
}

function renderWith(canvas: CanvasData | null) {
  vi.mocked(useCanvasState).mockReturnValue({ canvas } as never);
  return render(<OdiHomeButton onClick={() => {}} isOnHome />);
}

describe("OdiHomeButton", () => {
  it("renders the mascot in the home control with a text label", () => {
    const { container } = renderWith(null);

    const button = screen.getByRole("button", { name: /go to home/i });
    expect(button).toHaveAttribute("aria-current", "page");
    expect(button).toHaveAttribute("title", "Home");

    const svg = container.querySelector(".brand__mark svg");
    expect(svg?.getAttribute("width")).toBe("32");
    expect(svg?.getAttribute("aria-hidden")).toBe("true");
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("keeps the drawer's home action on click", () => {
    vi.mocked(useCanvasState).mockReturnValue({ canvas: null } as never);
    const onClick = vi.fn();
    render(<OdiHomeButton onClick={onClick} isOnHome={false} />);

    fireEvent.click(screen.getByRole("button", { name: /go to home/i }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("sparks when the canvas gains its first scored outcome", () => {
    const { rerender, container } = renderWith(null);

    vi.mocked(useCanvasState).mockReturnValue({
      canvas: canvasWith([scoredOutcome("o-1", 4)], []),
    } as never);
    rerender(<OdiHomeButton onClick={() => {}} isOnHome />);

    expect(container.querySelector(".odi-react[data-odi-reaction='spark']")).not.toBeNull();
  });

  it("does not replay a reaction on mount or on an unchanged canvas", () => {
    const { container, rerender } = renderWith(
      canvasWith([scoredOutcome("o-1", 12)], stepsForJob(8)),
    );

    expect(container.querySelector(".odi-react")).toBeNull();

    rerender(<OdiHomeButton onClick={() => {}} isOnHome />);
    expect(container.querySelector(".odi-react")).toBeNull();
  });

  it("settles when the first job map completes", () => {
    const { rerender, container } = renderWith(canvasWith([], stepsForJob(3)));

    vi.mocked(useCanvasState).mockReturnValue({
      canvas: canvasWith([], stepsForJob(8)),
    } as never);
    rerender(<OdiHomeButton onClick={() => {}} isOnHome />);

    expect(container.querySelector(".odi-react[data-odi-reaction='settle']")).not.toBeNull();
  });

  it("clears the reaction when the animation ends or the safety timer fires", () => {
    vi.useFakeTimers();
    try {
      const { rerender, container } = renderWith(null);

      vi.mocked(useCanvasState).mockReturnValue({
        canvas: canvasWith([scoredOutcome("o-1", 4)], []),
      } as never);
      rerender(<OdiHomeButton onClick={() => {}} isOnHome />);

      expect(container.querySelector(".odi-react")).not.toBeNull();

      act(() => {
        vi.advanceTimersByTime(1200);
      });
      expect(container.querySelector(".odi-react")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});