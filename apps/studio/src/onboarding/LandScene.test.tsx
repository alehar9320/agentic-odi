import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../state/StudioContext", () => ({
  useStudio: () => ({
    ask: vi.fn(),
    canvasState: { kind: "ready", data: { jobs: [], steps: [], outcomes: [], evidence: [] } },
    deleteOutcome: vi.fn(),
    fetchOutcomeEvidence: vi.fn(async () => []),
    pushToast: vi.fn(),
    saveThesis: vi.fn(),
    settings: { mcp_url: "http://localhost:8000/mcp" },
    updateOutcome: vi.fn(),
  }),
}));

import { SAMPLE_COMPARISON_IDS, SAMPLE_MISSING_EVIDENCE, SAMPLE_OUTCOME_ID } from "../lib/sampleLoop";
import { LandScene } from "./LandScene";

describe("LandScene", () => {
  it("plots the sample outcome and highlights exactly that id", () => {
    const { container } = render(<LandScene />);

    expect(screen.getByRole("img", { name: "Opportunity map" })).toBeInTheDocument();

    const highlighted = container.querySelectorAll(".matrix-node--highlighted");
    expect(highlighted).toHaveLength(1);
    expect(highlighted[0]).toHaveAttribute("data-highlighted", "true");
    expect(highlighted[0]).toHaveAccessibleName(new RegExp(`^${SAMPLE_OUTCOME_ID},`));
  });

  it("marks the scene as sample and names what it does not prove", () => {
    render(<LandScene />);

    expect(screen.getByText("Sample")).toBeInTheDocument();
    expect(screen.getByText("What the sample does not prove")).toBeInTheDocument();
    for (const item of SAMPLE_MISSING_EVIDENCE) {
      expect(screen.getByText(item)).toBeInTheDocument();
    }
  });

  it("keeps the comparisons on the plot without highlighting them", () => {
    const { container } = render(<LandScene />);

    for (const comparison of SAMPLE_COMPARISON_IDS) {
      const node = container.querySelector(`.matrix-node[aria-label^="${comparison},"]`);
      expect(node).not.toBeNull();
      expect(node).not.toHaveAttribute("data-highlighted");
    }
  });

  it("labels and emphasizes a hovered comparison point and clears the label when not inspecting", () => {
    const { container } = render(<LandScene />);

    const comparisonNode = container.querySelector(
      `.matrix-node[aria-label^="${SAMPLE_COMPARISON_IDS[0]},"]`,
    ) as HTMLElement;
    fireEvent.mouseEnter(comparisonNode);

    const label = container.querySelector(".landscape-point-label__text");
    expect(label?.textContent).toBeTruthy();
    expect(container.querySelector(".landscape-detail__eyebrow")?.textContent).toBe(
      "Inspected outcome",
    );

    fireEvent.mouseLeave(comparisonNode);
    const sampleNode = container.querySelector(
      `.matrix-node[aria-label^="${SAMPLE_OUTCOME_ID},"]`,
    ) as HTMLElement;
    // Deselect the initially selected sample point; with no hover, nothing is inspected.
    fireEvent.click(sampleNode);
    expect(container.querySelector(".landscape-point-label")).toBeNull();
  });
});
