import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HearScene } from "./HearScene";
import { ScoreScene } from "./ScoreScene";

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Every scene must render with no network available at all. */
/** The score the sentence leads to; the sentence is split across elements. */
function scoreNumber() {
  return document.querySelector(".wizard-score__number")?.textContent ?? null;
}

function offline() {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("the tour must not make a request");
    }),
  );
}

describe("HearScene", () => {
  it("shows the sample quote and names the workaround when it is picked", () => {
    offline();
    render(<HearScene />);

    expect(screen.getByText(/spreadsheet of config keys/)).toBeInTheDocument();
    expect(screen.getByText("Sample")).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", {
        name: "Keep a shared spreadsheet tracking which config keys went into each deploy.",
      }),
    );
    expect(screen.getByRole("status")).toHaveTextContent("workaround");
    expect(screen.queryByText(/The job behind the quote/)).not.toBeInTheDocument();
  });

  it("names a solution as a solution and lets the person retry", () => {
    offline();
    render(<HearScene />);

    fireEvent.click(screen.getByRole("button", { name: "Auto-sync the config spreadsheet into the deploy pipeline." }));
    expect(screen.getByRole("status")).toHaveTextContent("solution");

    fireEvent.click(screen.getByRole("button", { name: "Minimize the time it takes to confirm which config keys are live before a deploy." }));
    expect(screen.getByRole("status")).toHaveTextContent("The job behind the quote");
  });

  it("takes unmodified number keys as picks and ignores modified shortcuts", () => {
    offline();
    render(<HearScene />);

    fireEvent.keyDown(window, { key: "2", ctrlKey: true });
    fireEvent.keyDown(window, { key: "2", metaKey: true });
    fireEvent.keyDown(window, { key: "2", altKey: true });
    expect(screen.queryByText(/The job behind the quote/)).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: "2" });
    expect(screen.getByRole("status")).toHaveTextContent("The job behind the quote");
  });
});

describe("ScoreScene", () => {
  it("computes the sample score from the two numbers before showing it", () => {
    offline();
    render(<ScoreScene />);

    expect(screen.getByText(/plus the 6-point gap, is/)).toBeInTheDocument();
    expect(scoreNumber()).toBe("15");
    expect(screen.getByRole("status")).toHaveTextContent("15");
    expect(screen.getByRole("status")).toHaveTextContent("Underserved");
  });

  it("flips the label at the threshold when satisfaction rises", () => {
    offline();
    render(<ScoreScene />);

    const satisfaction = screen.getByRole("slider", { name: /Satisfaction today/ });
    fireEvent.change(satisfaction, { target: { value: "9" } });

    expect(scoreNumber()).toBe("9");
    expect(screen.getByRole("status")).toHaveTextContent("9");
    expect(screen.getByRole("status")).toHaveTextContent("Served well enough");
  });

  it("is keyboard operable through the sliders", () => {
    offline();
    render(<ScoreScene />);

    const importance = screen.getByRole("slider", { name: /Importance/ });
    expect(importance).toHaveAttribute("type", "range");
    fireEvent.change(importance, { target: { value: "10" } });
    expect(scoreNumber()).toBe("17");
    expect(screen.getByRole("status")).toHaveTextContent("17");
  });
});
