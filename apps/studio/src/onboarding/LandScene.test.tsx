/**
 * The Land step shows the sample quote and readings, reveals the linked records,
 * and scores the outcome with the shared formula and its arithmetic.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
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

import { opportunityScore } from "../lib/odi";
import {
  SAMPLE_COMPARISON_IDS,
  SAMPLE_EVIDENCE_ID,
  SAMPLE_MISSING_EVIDENCE,
  SAMPLE_OUTCOME_ID,
  SAMPLE_OUTCOMES,
  SAMPLE_QUOTE,
  SAMPLE_QUOTE_SOURCE,
  SAMPLE_READINGS,
} from "../lib/sampleLoop";
import { LandScene } from "./LandScene";

const outcomeStatement =
  SAMPLE_OUTCOMES.find((outcome) => outcome.id === SAMPLE_OUTCOME_ID)?.statement ?? "";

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

  it("shows the sample quote, its source line, and the Sample badge", () => {
    render(<LandScene />);

    expect(screen.getByText("Sample")).toBeInTheDocument();
    expect(screen.getByText(SAMPLE_QUOTE, { exact: false })).toBeInTheDocument();
    expect(screen.getByText(`Source: ${SAMPLE_QUOTE_SOURCE}`)).toBeInTheDocument();
    for (const reading of SAMPLE_READINGS) {
      expect(
        screen.getByRole("button", {
          name: new RegExp(reading.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
        }),
      ).toBeInTheDocument();
    }
  });

  it("names the workaround and the solution as wrong readings", () => {
    render(<LandScene />);

    fireEvent.click(screen.getByRole("button", { name: /Keep a spreadsheet/ }));
    expect(screen.getByRole("status")).toHaveTextContent("current workaround");

    fireEvent.click(screen.getByRole("button", { name: /Stop using config keys/ }));
    expect(screen.getByRole("status")).toHaveTextContent("solution in disguise");
  });

  it("reveals the evidence record and the outcome linked to it once the job is chosen", () => {
    render(<LandScene />);

    expect(screen.queryByText("Evidence record")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Know which config is live/ }));

    expect(screen.getByText("Evidence record")).toBeInTheDocument();
    expect(screen.getByText("Outcome record — linked to the evidence")).toBeInTheDocument();
    expect(
      screen.getByText(`Evidence ${SAMPLE_EVIDENCE_ID} → outcome ${SAMPLE_OUTCOME_ID}`),
    ).toBeInTheDocument();
    const records = screen.getByRole("group", { name: "Sample records" });
    expect(within(records).getByText(outcomeStatement)).toBeInTheDocument();
  });

  it("chooses an answer with the 1 / 2 / 3 keys", () => {
    render(<LandScene />);

    fireEvent.keyDown(window, { key: "2" });
    expect(screen.getByRole("status")).toHaveTextContent("current workaround");

    fireEvent.keyDown(window, { key: "1" });
    expect(screen.getByText("Evidence record")).toBeInTheDocument();
  });

  it("shows the arithmetic before the number, and pins it to 15", () => {
    render(<LandScene />);
    const scoring = screen.getByRole("region", { name: "Score the sample outcome" });

    expect(
      within(scoring).getByText("Importance 9, plus the 6-point gap, is 15."),
    ).toBeInTheDocument();
    expect(within(scoring).getByText("15.0")).toBeInTheDocument();
    expect(within(scoring).getByText("🔥 Underserved (Opp: 15.0)")).toBeInTheDocument();
  });

  it("stores importance and satisfaction and recomputes with the real formula", () => {
    render(<LandScene />);
    const scoring = screen.getByRole("region", { name: "Score the sample outcome" });
    const importance = screen.getByLabelText(/Importance/, { selector: "input" });
    const satisfaction = screen.getByLabelText(/Satisfaction/, { selector: "input" });
    expect(importance).toHaveValue("9");
    expect(satisfaction).toHaveValue("3");

    fireEvent.change(satisfaction, { target: { value: "9" } });

    // 9 + max(9 - 9, 0) = 9, and the label flips at the threshold.
    expect(
      within(scoring).getByText("Importance 9, plus no gap, is 9."),
    ).toBeInTheDocument();
    expect(within(scoring).getByText("9.0")).toBeInTheDocument();
    expect(within(scoring).getByText("✓ Served (Opp: 9.0)")).toBeInTheDocument();
  });

  it("keeps a score of 10 served and flips to underserved above it", () => {
    render(<LandScene />);
    const scoring = screen.getByRole("region", { name: "Score the sample outcome" });
    const satisfaction = screen.getByLabelText(/Satisfaction/, { selector: "input" });

    // Importance 9 with satisfaction 8 scores exactly 10: served, not underserved.
    fireEvent.change(satisfaction, { target: { value: "8" } });
    expect(
      within(scoring).getByText("Importance 9, plus the 1-point gap, is 10."),
    ).toBeInTheDocument();
    expect(within(scoring).getByText("✓ Served (Opp: 10.0)")).toBeInTheDocument();

    // One point lower satisfaction crosses the studio's threshold of 10.
    fireEvent.change(satisfaction, { target: { value: "7" } });
    expect(
      within(scoring).getByText("Importance 9, plus the 2-point gap, is 11."),
    ).toBeInTheDocument();
    expect(within(scoring).getByText("🔥 Underserved (Opp: 11.0)")).toBeInTheDocument();
  });

  it("keeps the displayed number equal to the shared formula for any pair", () => {
    render(<LandScene />);
    const scoring = screen.getByRole("region", { name: "Score the sample outcome" });
    const importance = screen.getByLabelText(/Importance/, { selector: "input" });
    const satisfaction = screen.getByLabelText(/Satisfaction/, { selector: "input" });

    fireEvent.change(importance, { target: { value: "8" } });
    fireEvent.change(satisfaction, { target: { value: "2" } });

    // 8 + (8 - 2) = 14 — the same number the studio's own function returns.
    expect(opportunityScore(8, 2)).toBe(14);
    expect(within(scoring).getByText("14.0")).toBeInTheDocument();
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
