import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OutcomeCard } from "./OutcomeCard";

const harness = vi.hoisted(() => ({
  state: {
    ask: vi.fn(),
    deleteOutcome: vi.fn(),
    updateOutcome: vi.fn(),
    fetchOutcomeEvidence: vi.fn(),
    pushToast: vi.fn(),
    saveThesis: vi.fn(),
    settings: { mcp_url: "http://localhost:8000/mcp" },
    // The card lists the records captured against its outcome, so the canvas
    // has to be there even when this test only cares about the copy action.
    canvasState: { kind: "ready", data: { jobs: [], steps: [], outcomes: [], source: "seed" } },
  },
}));

vi.mock("../../state/StudioContext", () => ({
  useStudio: () => harness.state,
}));

const outcome = {
  id: "O-101",
  statement: "Minimize the time to sync secrets when a deployment starts.",
  importance: 9,
  satisfaction: 2,
  opportunity_score: 16,
};

describe("OutcomeCard score preview", () => {
  // The card's read-only number and the editor's live arithmetic must agree:
  // both print one decimal, so 16 never reads as "16.0" above and "16.00" below.
  it("opens the score panel on the same one-decimal value the card shows", () => {
    render(<OutcomeCard outcome={outcome} />);
    fireEvent.click(screen.getByRole("button", { name: "Adjust scores" }));

    expect(screen.getByTestId("score-formula")).toHaveTextContent("9.0 + 7.0 = 16.0");
  });

  it("opens a read-only explanation with linked evidence count from the score badge", () => {
    const prevCanvas = harness.state.canvasState;
    harness.state.canvasState = {
      kind: "ready",
      data: {
        jobs: [],
        steps: [],
        outcomes: [outcome],
        evidence: [{ id: "E-1", outcome_id: "O-101" }],
        source: "store",
      },
    } as unknown as typeof harness.state.canvasState;
    try {
      render(<OutcomeCard outcome={outcome} />);
      const badge = screen.getByRole("button", { name: /Explain score 16\.0/i });
      fireEvent.click(badge);

      expect(screen.getByText(/not a probability/i)).toBeInTheDocument();
      expect(screen.getByText(/1 linked evidence record\./i)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Save scores" })).toBeNull();
      expect(screen.queryByLabelText("Importance slider")).toBeNull();
    } finally {
      harness.state.canvasState = prevCanvas;
    }
  });
});

describe("OutcomeCard copy", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    harness.state.fetchOutcomeEvidence.mockReset();
  });

  it("shows Not scored instead of a fabricated verdict for an unscored outcome", () => {
    const unscored = { ...outcome, opportunity_score: null };
    render(<OutcomeCard outcome={unscored} />);
    expect(screen.getByText("Not scored — no ratings recorded")).toBeInTheDocument();
    expect(screen.queryByText("NORMAL")).toBeNull();
    expect(screen.queryByText("Served")).toBeNull();
  });

  it("copies the statement and confirms with a toast", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    render(<OutcomeCard outcome={outcome} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy outcome statement" }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(outcome.statement));
    expect(harness.state.pushToast).toHaveBeenCalledWith("success", "Copied");
  });

  it("swaps in a green check and returns after the confirmation beat", async () => {
    vi.useFakeTimers();
    try {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText },
        configurable: true,
      });

      render(<OutcomeCard outcome={outcome} />);
      const button = screen.getByRole("button", { name: "Copy outcome statement" });
      await act(async () => {
        fireEvent.click(button);
      });

      expect(button).toHaveAttribute("data-copied", "true");
      expect(button).toHaveTextContent("Copy");
      expect(button.querySelector('path[d="m5 13 4.5 4.5L19 7"]')).not.toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1800);
      });
      expect(button).not.toHaveAttribute("data-copied");
      expect(button).toHaveTextContent("Copy");
      expect(button.querySelector('path[d="m5 13 4.5 4.5L19 7"]')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the copied check when the outcome statement changes", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const { rerender } = render(<OutcomeCard outcome={outcome} />);
    const button = screen.getByRole("button", { name: "Copy outcome statement" });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(button).toHaveAttribute("data-copied", "true");

    const updated = { ...outcome, statement: "Minimize the time to rotate secrets." };
    rerender(<OutcomeCard outcome={updated} />);
    expect(button).not.toHaveAttribute("data-copied");
    expect(button.querySelector('path[d="m5 13 4.5 4.5L19 7"]')).toBeNull();
  });

  it("does not mark a newer statement as copied when an older clipboard write resolves late", async () => {
    let resolveCopy!: () => void;
    const writeText = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveCopy = resolve;
        }),
    );
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const { rerender } = render(<OutcomeCard outcome={outcome} />);
    const button = screen.getByRole("button", { name: "Copy outcome statement" });
    fireEvent.click(button);

    rerender(
      <OutcomeCard
        outcome={{ ...outcome, statement: "Minimize the time to rotate secrets." }}
      />,
    );

    await act(async () => {
      resolveCopy();
    });

    expect(writeText).toHaveBeenCalledWith(outcome.statement);
    expect(button).not.toHaveAttribute("data-copied");
    expect(button.querySelector('path[d="m5 13 4.5 4.5L19 7"]')).toBeNull();
  });

  it("shows the evidence count read from the store, not a stored counter", async () => {
    harness.state.fetchOutcomeEvidence.mockResolvedValue([
      { id: "ev-1", source_name: "Ana onboarding", content: "Setup takes forever." },
      { id: "ev-2", source_name: "Bo onboarding", content: "It is slow to start." },
    ]);

    render(<OutcomeCard outcome={outcome} />);
    fireEvent.click(screen.getByRole("button", { name: "Evidence" }));

    await waitFor(() => expect(harness.state.fetchOutcomeEvidence).toHaveBeenCalledWith("O-101"));
    expect(await screen.findByText("2 sources behind this number")).toBeInTheDocument();
    expect(screen.getByText("Setup takes forever.")).toBeInTheDocument();
  });

  it("says the outcome has no linked transcript when the store is empty", async () => {
    harness.state.fetchOutcomeEvidence.mockResolvedValue([]);

    render(<OutcomeCard outcome={outcome} />);
    fireEvent.click(screen.getByRole("button", { name: "Evidence" }));

    expect(
      await screen.findByText("No transcript is linked to this outcome yet."),
    ).toBeInTheDocument();
  });
});

describe("OutcomeCard claim check", () => {
  const asked = [
    "How often does this come up?",
    "What do you do today?",
    "What does it cost when it slips?",
  ];

  const checked = {
    ...outcome,
    claim_check: {
      asked,
      answers: ["Every week, on every new account."],
      skips: [{ question: asked[2], reason: "never measured" }],
      verified: true,
    },
  };

  it("lists what was asked, what was answered, and what was skipped", () => {
    render(<OutcomeCard outcome={checked} />);

    expect(screen.getByText(asked[0])).toBeInTheDocument();
    expect(screen.getByText("Every week, on every new account.")).toBeInTheDocument();
    expect(screen.getByText("never measured")).toBeInTheDocument();
  });

  it("shows a partly verified indicator with the answered and skipped basis", () => {
    const { container } = render(<OutcomeCard outcome={checked} />);

    expect(container.querySelector(".claim-check__head")?.textContent).toContain("1 of 3 answered");
    expect(container.querySelector(".claim-check__head")?.textContent).toContain("1 skipped");
    expect(container.querySelector(".claim-check--partial")).not.toBeNull();
    expect(screen.getByText("Partly verified")).toBeInTheDocument();
  });

  it("marks a score with no answers recorded as a hypothesis", () => {
    const guessed = {
      ...checked,
      claim_check: { ...checked.claim_check, answers: [], skips: [], verified: false },
    };
    const { container } = render(<OutcomeCard outcome={guessed} />);

    expect(container.querySelector(".claim-check")).toHaveClass("claim-check--hypothesis");
    expect(screen.getByText("Hypothesis")).toBeInTheDocument();
  });

  it("reads a fully answered, verified score as verified", () => {
    const fullyAnswered = {
      ...outcome,
      claim_check: {
        asked: asked.slice(0, 2),
        answers: ["Every week.", "A script."],
        skips: [],
        verified: true,
      },
    };
    const { container } = render(<OutcomeCard outcome={fullyAnswered} />);

    expect(container.querySelector(".claim-check")).toHaveClass("claim-check--verified");
    expect(screen.getByText("Verified")).toBeInTheDocument();
  });

  it("names a bare number as a hypothesis when no check arrived with it", () => {
    render(<OutcomeCard outcome={outcome} />);

    expect(screen.getByText("nothing backs this yet")).toBeInTheDocument();
    expect(screen.getByText("Hypothesis")).toBeInTheDocument();
  });

  it("reveals the linked quotes from the indicator itself, not a second control", async () => {
    // A quote captured against this outcome, read live on open.
    harness.state.fetchOutcomeEvidence.mockResolvedValue([
      {
        id: "E-1",
        outcome_id: "O-101",
        content: "We sync secrets by hand every deploy.",
        source_name: "Linear",
      },
    ] as unknown as Awaited<ReturnType<typeof harness.state.fetchOutcomeEvidence>>);

    const { container } = render(<OutcomeCard outcome={checked} />);

    expect(container.querySelector(".card__evidence")).toBeNull();

    const indicator = screen.getByRole("button", { name: /Partly verified/i });
    expect(indicator).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(indicator);
    expect(indicator).toHaveAttribute("aria-expanded", "true");

    // One reveal path: the same evidence panel the "Evidence" button drives.
    expect(await screen.findByText(/We sync secrets by hand every deploy./)).toBeInTheDocument();
    expect(screen.getByText("Linear")).toBeInTheDocument();
  });

  it("stays quiet when there is no number to stand behind", () => {
    const { container } = render(<OutcomeCard outcome={{ ...outcome, opportunity_score: null }} />);

    expect(container.querySelector(".claim-check")).toBeNull();
  });

  it("does not lecture the bundled sample rows", () => {
    // A backing notice is about the person's own numbers. The demo board is not
    // theirs, it is already badged Sample, and sample rows are excluded elsewhere.
    const { container } = render(<OutcomeCard outcome={outcome} sample />);

    expect(container.querySelector(".claim-check")).toBeNull();
    expect(container.querySelector(".badge--button")).toBeNull();
  });
});

describe("OutcomeCard confidence ladder", () => {
  const asked = ["How often?", "What today?", "What does it cost?"];

  const partial = {
    ...outcome,
    claim_check: {
      asked,
      answers: ["Every week, on every new account."],
      skips: [{ question: asked[2], reason: "never measured" }],
      verified: true,
    },
  };

  const verified = {
    ...outcome,
    claim_check: {
      asked: asked.slice(0, 2),
      answers: ["Every week.", "A script."],
      skips: [],
      verified: true,
    },
  };

  it("fills the rungs up to the current level and names it in the accessible name", () => {
    const { container } = render(<OutcomeCard outcome={partial} />);
    const indicator = screen.getByRole("button", { name: /Evidence level: Partly verified/ });

    expect(indicator).toHaveAttribute(
      "aria-label",
      "Evidence level: Partly verified. 2 of 3 steps.",
    );
    const pips = container.querySelectorAll(".confidence-pip");
    expect(pips).toHaveLength(3);
    expect(container.querySelectorAll(".confidence-pip.is-filled")).toHaveLength(2);
    expect(pips[0]).toHaveClass("is-filled");
    expect(pips[1]).toHaveClass("is-filled", "is-current");
    expect(pips[2]).not.toHaveClass("is-filled");
  });

  it("names the next rung with the real answer and skip counts", () => {
    render(<OutcomeCard outcome={partial} />);

    expect(
      screen.getByText(
        "1 of 3 answered · 1 skipped. Answer the rest and verify to reach Verified.",
      ),
    ).toBeInTheDocument();
  });

  it("shows no next rung and fills all three rungs once verified", () => {
    const { container } = render(<OutcomeCard outcome={verified} />);

    expect(
      screen.queryByText(/Answer the rest and verify to reach Verified\./),
    ).toBeNull();
    expect(container.querySelectorAll(".confidence-pip.is-filled")).toHaveLength(3);
    expect(
      screen.getByRole("button", { name: "Evidence level: Verified. 3 of 3 steps." }),
    ).toBeInTheDocument();
  });

  it("explains a hypothesis when no answers are recorded", () => {
    render(<OutcomeCard outcome={outcome} />);

    expect(
      screen.getByText(
        "No customer answers are recorded yet — this score is a hypothesis.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Evidence level: Hypothesis. 1 of 3 steps." }),
    ).toBeInTheDocument();
  });

  it("plays one pop when the level rises and not on a fresh mount", async () => {
    vi.useFakeTimers();
    try {
      const { rerender } = render(<OutcomeCard outcome={partial} />);
      const button = screen.getByRole("button", { name: /Evidence level: Partly verified/ });
      expect(button).not.toHaveAttribute("data-rising");

      rerender(<OutcomeCard outcome={verified} />);
      expect(
        screen.getByRole("button", { name: /Evidence level: Verified/ }),
      ).toHaveAttribute("data-rising", "true");

      await act(async () => {
        vi.advanceTimersByTime(240);
      });
      expect(
        screen.getByRole("button", { name: /Evidence level: Verified/ }),
      ).not.toHaveAttribute("data-rising");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not animate when the level falls", () => {
    const { rerender } = render(<OutcomeCard outcome={verified} />);
    expect(
      screen.getByRole("button", { name: /Evidence level: Verified/ }),
    ).not.toHaveAttribute("data-rising");

    rerender(<OutcomeCard outcome={partial} />);

    expect(
      screen.getByRole("button", { name: /Evidence level: Partly verified/ }),
    ).not.toHaveAttribute("data-rising");
  });
});

describe("OutcomeCard advances link", () => {
  it("names the objective an outcome advances, with the field", () => {
    const linked = {
      ...outcome,
      trace: [{ field: "method", key: "abc123", text: "Cut release time in half" }],
    };
    render(<OutcomeCard outcome={linked} />);
    expect(screen.getByText(/Advances Cut release time in half \(method\)/i)).toBeInTheDocument();
  });

  it("joins several links with a separator", () => {
    const linked = {
      ...outcome,
      trace: [
        { field: "method", key: "abc123", text: "Cut release time in half" },
        { field: "measure", key: "def456", text: "Release time" },
      ],
    };
    render(<OutcomeCard outcome={linked} />);
    expect(screen.getByText(/Cut release time in half \(method\) · Release time \(measure\)/i)).toBeInTheDocument();
  });

  it("says plainly that an unlinked outcome advances nothing yet", () => {
    render(<OutcomeCard outcome={outcome} />);
    expect(screen.getByText("Advances nothing yet")).toBeInTheDocument();
  });

  it("never invents an objective from a guessed id", () => {
    // The link text is recorded at filing time. A reworded vision leaves the
    // frozen text behind as drift evidence rather than updating the card.
    const drifted = {
      ...outcome,
      trace: [{ field: "method", key: "old-key", text: "Old objective wording" }],
    };
    render(<OutcomeCard outcome={drifted} />);
    expect(screen.getByText(/Old objective wording \(method\)/i)).toBeInTheDocument();
    expect(screen.queryByText(/new objective/i)).toBeNull();
  });
});

describe("OutcomeCard id visibility", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("hides the id and exposes it via title when not in detail mode", () => {
    render(<OutcomeCard outcome={outcome} />);
    expect(screen.queryByText("O-101")).toBeNull();
    const article = screen.getByRole("article");
    expect(article).toHaveAttribute("title", "O-101");
  });

  it("shows the id when in detail mode", () => {
    render(<OutcomeCard outcome={outcome} detail={true} />);
    expect(screen.getByText("O-101")).toBeInTheDocument();
  });

  it("shows sample metadata and low-sample advisory text without pointer hover", () => {
    render(
      <OutcomeCard
        outcome={{
          ...outcome,
          score_method: "survey",
          importance_n: 6,
          satisfaction_n: 6,
        }}
      />,
    );

    expect(screen.getByText("n=6 (survey)")).toBeInTheDocument();
    const advisory = screen.getByTestId("outcome-advisory");
    expect(advisory).toHaveTextContent("n<20");
    expect(advisory).toHaveTextContent("below the advisory threshold of 20");
  });
});
