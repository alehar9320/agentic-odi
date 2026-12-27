import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ScorePopover } from "./ScorePopover";
import { opportunityScore } from "../../lib/odi";

const harness = vi.hoisted(() => ({
  state: {
    updateOutcome: vi.fn(),
  },
}));

vi.mock("../../state/StudioContext", () => ({
  useStudio: () => harness.state,
}));

beforeEach(() => {
  harness.state.updateOutcome.mockReset();
  harness.state.updateOutcome.mockImplementation(serverRecompute);
});

// A consistent record: 8.6 + max(8.6 − 7.2, 0) = 10.0, right on the line.
const outcome = {
  id: "O-101",
  statement: "Minimize the time to sync secrets when a deployment starts.",
  importance: 8.6,
  satisfaction: 7.2,
  opportunity_score: 10,
};

/** What the sidecar does with a scored write: it recomputes from the inputs. */
function serverRecompute(
  _id: string,
  payload: { importance?: number; satisfaction?: number },
) {
  const importance = payload.importance ?? 0;
  const satisfaction = payload.satisfaction ?? 0;
  return Promise.resolve({
    ...outcome,
    importance,
    satisfaction,
    opportunity_score: opportunityScore(importance, satisfaction),
  });
}

describe("ScorePopover arithmetic", () => {
  it("shows the arithmetic and crosses the line as satisfaction moves", () => {
    render(<ScorePopover outcome={outcome} onClose={vi.fn()} />);

    // 8.6 + 1.4 = 10.0 — on the line, not over it.
    expect(screen.getByTestId("score-formula")).toHaveTextContent("8.6 + 1.4 = 10.0");
    expect(screen.getByText(/Served — 10 or below/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Satisfaction slider"), {
      target: { value: "7.1" },
    });

    // A tenth lower: 8.6 + 1.5 = 10.1, now underserved.
    expect(screen.getByTestId("score-formula")).toHaveTextContent("8.6 + 1.5 = 10.1");
    expect(screen.getByText(/Underserved — above 10/)).toBeInTheDocument();
  });

  it("celebrates crossing the underserved line and clears when it drops back", () => {
    render(<ScorePopover outcome={outcome} onClose={vi.fn()} />);

    const formula = () => document.querySelector(".score-popover__formula");
    const verdict = () => document.querySelector(".score-popover__verdict");
    expect(formula()).not.toHaveClass("is-underserved");
    expect(document.querySelector(".score-popover__spark")).toBeNull();

    fireEvent.change(screen.getByLabelText("Satisfaction slider"), {
      target: { value: "7.1" },
    });

    expect(formula()).toHaveClass("is-underserved");
    expect(verdict()).toHaveClass("is-underserved");
    expect(document.querySelector(".score-popover__spark")).not.toBeNull();

    fireEvent.change(screen.getByLabelText("Satisfaction slider"), {
      target: { value: "8" },
    });

    expect(formula()).not.toHaveClass("is-underserved");
    expect(verdict()).not.toHaveClass("is-underserved");
    expect(document.querySelector(".score-popover__spark")).toBeNull();
  });

  it("clamps both inputs to the 1–10 range", () => {
    render(<ScorePopover outcome={outcome} onClose={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Importance"), { target: { value: "11" } });
    expect(screen.getByLabelText("Importance")).toHaveValue(10);

    fireEvent.change(screen.getByLabelText("Satisfaction"), { target: { value: "0" } });
    expect(screen.getByLabelText("Satisfaction")).toHaveValue(1);
  });
});

describe("ScorePopover save", () => {
  it("issues exactly one write carrying both values and shows the server's score", async () => {
    render(<ScorePopover outcome={outcome} onClose={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Importance"), { target: { value: "9" } });
    fireEvent.click(screen.getByRole("button", { name: "Save scores" }));

    await waitFor(() =>
      expect(harness.state.updateOutcome).toHaveBeenCalledWith("O-101", {
        importance: 9,
        satisfaction: 7.2,
      }),
    );
    expect(harness.state.updateOutcome).toHaveBeenCalledTimes(1);
    // The displayed stored score is the response (9 + 1.8 = 10.8), not the prior 10.0.
    // The panel is a portal to document.body, so it is read from there.
    await waitFor(() =>
      expect(document.querySelector(".score-popover__stored b")?.textContent).toBe("10.8"),
    );
  });

  it("flashes the stored value green after a save lands", async () => {
    render(<ScorePopover outcome={outcome} onClose={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Importance"), { target: { value: "9" } });
    fireEvent.click(screen.getByRole("button", { name: "Save scores" }));

    await waitFor(() =>
      expect(document.querySelector(".score-popover__stored b.is-fresh")?.textContent).toBe(
        "10.8",
      ),
    );
  });

  it("keeps the panel open with the prior score and a message when the write is rejected", async () => {
    harness.state.updateOutcome.mockRejectedValueOnce(new Error("Network error"));

    render(<ScorePopover outcome={outcome} onClose={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Importance"), { target: { value: "9.9" } });
    fireEvent.click(screen.getByRole("button", { name: "Save scores" }));

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Network error"));
    // The panel is still here, the typed value is kept, and the stored score is the prior one.
    expect(screen.getByTestId("score-formula")).toBeInTheDocument();
    expect(screen.getByLabelText("Importance")).toHaveValue(9.9);
    expect(screen.getByText("10.0")).toBeInTheDocument();
  });
});

describe("ScorePopover threshold crossing", () => {
  // The fixture starts served at exactly 10 (8.6 + 1.4). Dragging satisfaction
  // to 7.1 makes the saved score 10.1, which crosses the line.
  it("marks the crossing once when a save moves served to underserved", async () => {
    render(<ScorePopover outcome={outcome} onClose={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Satisfaction slider"), {
      target: { value: "7.1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save scores" }));

    await waitFor(() =>
      expect(harness.state.updateOutcome).toHaveBeenCalledWith("O-101", {
        importance: 8.6,
        satisfaction: 7.1,
      }),
    );
    expect(harness.state.updateOutcome).toHaveBeenCalledTimes(1);

    await waitFor(() =>
      expect(screen.getByText("Crossed 10 — underserved")).toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "This outcome now scores above 10 on the importance and satisfaction",
      ),
    );
  });

  it("does not replay the crossing when a later save stays underserved", async () => {
    render(<ScorePopover outcome={outcome} onClose={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Satisfaction slider"), {
      target: { value: "7.1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save scores" }));
    await waitFor(() =>
      expect(screen.getByText("Crossed 10 — underserved")).toBeInTheDocument(),
    );

    // Still underserved (8.6 + 1.5 = 10.1): no new crossing, so the saved pop
    // still lands but the crossing does not replay.
    fireEvent.change(screen.getByLabelText("Satisfaction slider"), {
      target: { value: "7.0" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save scores" }));
    await waitFor(() =>
      expect(harness.state.updateOutcome).toHaveBeenCalledTimes(2),
    );

    // The verdict stays as crossed once; no second sentence is announced.
    expect(screen.getAllByText("Crossed 10 — underserved")).toHaveLength(1);
  });

  it("keeps sample outcomes from ever celebrating a crossing", async () => {
    const sampled = { ...outcome, opportunity_score: 10 };
    render(<ScorePopover outcome={sampled} sample onClose={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Satisfaction slider"), {
      target: { value: "7.1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save scores" }));

    // The sample guard short-circuits save before any write.
    expect(harness.state.updateOutcome).not.toHaveBeenCalled();

    expect(screen.queryByText("Crossed 10 — underserved")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("never celebrates in read-only explain mode", async () => {
    // Stored and computed agree (8 + 4 = 12) so no mismatch notice appears.
    const underserved = { ...outcome, importance: 8, satisfaction: 4, opportunity_score: 12 };
    render(
      <ScorePopover outcome={underserved} readOnly onClose={vi.fn()} />,
    );

    expect(screen.queryByText("Crossed 10 — underserved")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(harness.state.updateOutcome).not.toHaveBeenCalled();
  });
});

describe("ScorePopover stored-versus-computed mismatch", () => {
  // 8.6 + max(8.6 − 4.9, 0) = 12.3, but the record stores 14.0.
  const mismatched = { ...outcome, importance: 8.6, satisfaction: 4.9, opportunity_score: 14 };

  it("questions a stored score that disagrees, and writes nothing until asked", () => {
    render(<ScorePopover outcome={mismatched} onClose={vi.fn()} />);

    expect(screen.getByText("Stored score differs from its inputs")).toBeInTheDocument();
    // Never repaired on open, on render, or on read.
    expect(harness.state.updateOutcome).not.toHaveBeenCalled();
  });

  it("sends the current inputs when Recompute is pressed", async () => {
    render(<ScorePopover outcome={mismatched} onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Recompute" }));

    await waitFor(() =>
      expect(harness.state.updateOutcome).toHaveBeenCalledWith("O-101", {
        importance: 8.6,
        satisfaction: 4.9,
      }),
    );
    expect(harness.state.updateOutcome).toHaveBeenCalledTimes(1);
  });

  it("stays quiet when the stored score agrees with its inputs", () => {
    render(<ScorePopover outcome={outcome} onClose={vi.fn()} />);

    expect(screen.queryByText("Stored score differs from its inputs")).toBeNull();
  });
});

describe("ScorePopover dismissal", () => {
  it("closes on Escape", async () => {
    const onClose = vi.fn();
    render(<ScorePopover outcome={outcome} onClose={onClose} />);

    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});

describe("ScorePopover explanation (#499)", () => {
  it("states the index range so the number is not read as a probability", () => {
    render(<ScorePopover outcome={outcome} onClose={vi.fn()} />);
    expect(screen.getByText(/not a probability/i)).toBeInTheDocument();
    expect(screen.getByText(/1–19|1-19/)).toBeInTheDocument();
  });

  it("explains what moves the score in the gap regime", () => {
    render(<ScorePopover outcome={outcome} onClose={vi.fn()} />);
    expect(screen.getByText(/What moves it/i)).toBeInTheDocument();
    expect(screen.getByText(/\+2 per importance point/)).toBeInTheDocument();
  });

  it("counts the evidence behind the score when the card supplies it", () => {
    render(<ScorePopover outcome={outcome} evidenceCount={3} onClose={vi.fn()} />);
    expect(screen.getByText(/3 linked evidence/)).toBeInTheDocument();
  });

  it("says estimates plainly when no evidence is linked", () => {
    render(<ScorePopover outcome={outcome} evidenceCount={0} onClose={vi.fn()} />);
    expect(screen.getByText(/No evidence is linked; these are your estimates/)).toBeInTheDocument();
  });

  it("reads Not recorded for confidence and method the store does not hold", () => {
    render(<ScorePopover outcome={outcome} onClose={vi.fn()} />);
    expect(screen.getByText(/Method: Not recorded/)).toBeInTheDocument();
    expect(screen.getByText(/Confidence: Not recorded/)).toBeInTheDocument();
  });
});

describe("ScorePopover read-only (#499 explain path)", () => {
  it("shows the record's arithmetic with no editor and writes nothing", () => {
    render(<ScorePopover outcome={outcome} readOnly onClose={vi.fn()} />);

    expect(screen.getByTestId("score-formula")).toHaveTextContent("8.6 + 1.4 = 10.0");
    expect(screen.queryByLabelText("Importance slider")).toBeNull();
    expect(screen.queryByLabelText("Importance")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save scores" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Recompute" })).toBeNull();
    expect(harness.state.updateOutcome).not.toHaveBeenCalled();
  });

  it("keeps absent inputs absent instead of defaulting them to 5", () => {
    render(
      <ScorePopover
        outcome={{ ...outcome, importance: null, satisfaction: null }}
        readOnly
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByTestId("score-formula")).toHaveTextContent("Inputs not recorded");
    expect(screen.getByTestId("score-formula")).not.toHaveTextContent("5.0");
    expect(screen.queryByText(/What moves it/i)).toBeNull();
  });

  it("does not tell a served score it stays above the line", () => {
    // 6 + 2 = 8: served, in the gap regime.
    render(
      <ScorePopover
        outcome={{ ...outcome, importance: 6, satisfaction: 4, opportunity_score: 8 }}
        readOnly
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText(/crosses 10 if satisfaction falls below 2/i)).toBeInTheDocument();
    expect(screen.queryByText(/stays above 10/i)).toBeNull();
  });

  it("does not name a satisfaction the input range cannot reach", () => {
    // At importance 4 the crossing sits at satisfaction −2, outside 1–10.
    render(
      <ScorePopover
        outcome={{ ...outcome, importance: 4, satisfaction: 1, opportunity_score: 7 }}
        readOnly
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText(/cannot cross 10/i)).toBeInTheDocument();
    expect(screen.queryByText(/−2|−2\.0/)).toBeNull();
  });

  it("states the importance crossing at its true precision", () => {
    // (10 + 4.9) / 2 = 7.45 — not the 7.5 a one-decimal rounding would claim.
    render(
      <ScorePopover
        outcome={{ ...outcome, importance: 3, satisfaction: 4.9, opportunity_score: 3 }}
        readOnly
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText(/importance rises above 7\.45/i)).toBeInTheDocument();
  });

  it("treats crossing at the minimum satisfaction input (1.0) as unreachable", () => {
    // At importance 5.5, satisfaction = 1 yields 10.0 (not > 10), so it cannot cross 10 in 1–10.
    render(
      <ScorePopover
        outcome={{ ...outcome, importance: 5.5, satisfaction: 2, opportunity_score: 9 }}
        readOnly
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText(/cannot cross 10/i)).toBeInTheDocument();
  });
});
