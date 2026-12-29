import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProofTrail } from "./ProofTrail";
import type { CanvasData } from "../../types";

const mocks = vi.hoisted(() => ({
  openPanel: vi.fn(),
}));

const harness = vi.hoisted(() => ({
  state: {
    openPanel: mocks.openPanel,
  },
}));

vi.mock("../../state/StudioContext", () => ({
  useStudio: () => harness.state,
}));

function makeCanvas(overrides: Partial<CanvasData> = {}): CanvasData {
  return {
    jobs: [{ id: "JOB-1", name: "Minimize reconciliation lag" }],
    steps: [],
    outcomes: [],
    source: "mcp",
    ...overrides,
  };
}

function outcome(id: string, opportunity_score: number | null): CanvasData["outcomes"][number] {
  return { id, job_id: "JOB-1", statement: "Cut the lag", importance: 8, satisfaction: 4, opportunity_score };
}

const scoredCanvas = (): CanvasData =>
  makeCanvas({
    outcomes: [outcome("OUT-1", 12)],
    evidence: [{ id: "EV-1", outcome_id: "OUT-1", content: "customers lag" }],
  });

const unscoredWithEvidence = (): CanvasData =>
  makeCanvas({
    outcomes: [outcome("OUT-1", null)],
    evidence: [{ id: "EV-1", outcome_id: "OUT-1", content: "customers lag" }],
  });

const sampleScored = (): CanvasData =>
  makeCanvas({
    source: "seed",
    outcomes: [outcome("OUT-1", 12)],
    evidence: [{ id: "EV-1", outcome_id: "OUT-1", content: "customers lag" }],
  });

describe("ProofTrail", () => {
  beforeEach(() => {
    mocks.openPanel.mockClear();
    window.localStorage.clear();
  });

  it("renders nothing when there is no job to attribute progress to", () => {
    const { container } = render(<ProofTrail canvas={null} brief={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders the four beats in order and the count line", () => {
    render(<ProofTrail canvas={makeCanvas()} brief={null} />);
    expect(screen.getByLabelText("Proof trail")).toBeInTheDocument();
    expect(screen.getByText("0 of 4 beats have records")).toBeInTheDocument();
    expect(screen.getByText("Customer words")).toBeInTheDocument();
    expect(screen.getByText("Outcomes")).toBeInTheDocument();
    expect(screen.getByText("Scored")).toBeInTheDocument();
    expect(screen.getByText("Brief")).toBeInTheDocument();
  });

  it("offers one next move that opens the owning panel", () => {
    render(<ProofTrail canvas={makeCanvas()} brief={null} />);
    fireEvent.click(screen.getByRole("button", { name: "Link customer words to an outcome" }));
    expect(mocks.openPanel).toHaveBeenCalledWith("capture");
  });

  it("opens Where to focus when the score beat is the one missing", () => {
    render(<ProofTrail canvas={unscoredWithEvidence()} brief={null} />);
    fireEvent.click(screen.getByRole("button", { name: /no score yet/ }));
    expect(mocks.openPanel).toHaveBeenCalledWith("landscape");
  });

  it("shows a Sample chip and does not count sample rows as progress", () => {
    render(<ProofTrail canvas={sampleScored()} brief={null} />);
    expect(screen.getByText("Sample")).toBeInTheDocument();
    expect(screen.getByText("0 of 4 beats have records")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Link customer words to an outcome" }));
    expect(mocks.openPanel).toHaveBeenCalledWith("capture");
  });

  it("collapses and hides the beats", () => {
    render(<ProofTrail canvas={makeCanvas()} brief={null} />);
    fireEvent.click(screen.getByRole("button", { name: "Collapse proof trail" }));
    expect(screen.queryByText("Customer words")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Expand proof trail" })).toBeInTheDocument();
  });

  it("remembers the collapsed preference on mount", () => {
    window.localStorage.setItem("studio.proofTrail.collapsed", "true");
    render(<ProofTrail canvas={makeCanvas()} brief={null} />);
    expect(screen.queryByText("Customer words")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Expand proof trail" })).toBeInTheDocument();
  });

  it("animates one beat on completion and clears it", async () => {
    const before = unscoredWithEvidence();
    const after = scoredCanvas();
    const { rerender } = render(<ProofTrail canvas={before} brief={null} />);
    rerender(<ProofTrail canvas={after} brief={null} />);

    await waitFor(() => {
      expect(screen.getByText("\u25CF", { selector: '[data-just-completed="true"]' })).toBeInTheDocument();
    });

    await new Promise((resolve) => setTimeout(resolve, 750));
    expect(screen.queryByText("\u25CF", { selector: '[data-just-completed="true"]' })).not.toBeInTheDocument();
  });

  it("does not animate on a fresh mount when the board is already complete", () => {
    render(<ProofTrail canvas={scoredCanvas()} brief={null} />);
    expect(
      screen.queryByText("\u25CF", { selector: '[data-just-completed="true"]' }),
    ).not.toBeInTheDocument();
  });
});
