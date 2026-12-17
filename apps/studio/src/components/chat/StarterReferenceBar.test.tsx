import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CanvasData, StudioBrief } from "../../types";
import { StarterReferenceBar } from "./StarterReferenceBar";

const harness = vi.hoisted(() => ({
  state: {
    brief: null as unknown,
    canvas: null as unknown,
    saveBrief: vi.fn(),
    openSetup: vi.fn(),
    deleteEvidence: vi.fn(async () => {}),
    deleteOutcome: vi.fn(async () => {}),
    deleteStep: vi.fn(async () => {}),
    deleteJob: vi.fn(async () => {}),
  },
}));

vi.mock("../../state/StudioContext", () => ({
  useStudio: () => harness.state,
}));

const REFERENCE = {
  id: "REF-yc-rfs-winter-2027-1",
  title: "Compliance copilots for regulated teams",
  source_label: "YC RFS · Winter 2027",
  source_url: "https://www.ycombinator.com/rfs",
  batch: "Winter 2027",
};

function briefWith(extra: Partial<StudioBrief> = {}): StudioBrief {
  return {
    product_name: "Compliance copilot",
    target_user: "Compliance leads",
    job_statement: "When a rule changes, know which controls move",
    core_problem: "Rules change faster than the team can read them",
    starter_reference: REFERENCE,
    ...extra,
  };
}

function canvas(): CanvasData {
  return {
    jobs: [
      { id: "REF-yc-rfs-winter-2027-1", title: "Starter job" },
      { id: "JOB-1", title: "A person's job" },
    ],
    outcomes: [
      { id: "REF-yc-rfs-winter-2027-2", title: "Starter outcome" },
      { id: "O-1", title: "A person's outcome" },
    ],
    evidence: [{ id: "REF-yc-rfs-winter-2027-3", title: "Starter evidence" }],
    steps: [{ id: "REF-yc-rfs-winter-2027-4", title: "Starter step" }],
  } as unknown as CanvasData;
}

afterEach(() => {
  vi.clearAllMocks();
  harness.state.brief = null;
  harness.state.canvas = null;
});

describe("starter reference bar", () => {
  it("stays out of the way when the brief is the person's own", () => {
    harness.state.brief = briefWith({ starter_reference: undefined });

    const { container } = render(<StarterReferenceBar />);

    expect(container).toBeEmptyDOMElement();
  });

  it("names the reference, its source, and both ways out", () => {
    harness.state.brief = briefWith();

    render(<StarterReferenceBar />);

    expect(screen.getByRole("region", { name: "Starter reference" })).toBeInTheDocument();
    expect(screen.getByText(REFERENCE.title)).toBeInTheDocument();
    const source = screen.getByRole("link", { name: REFERENCE.source_label });
    expect(source).toHaveAttribute("href", REFERENCE.source_url);
    expect(source).toHaveAttribute("target", "_blank");
    expect(source).toHaveAttribute("rel", "noopener noreferrer");
    for (const button of screen.getAllByRole("button")) {
      expect(button).toHaveAttribute("type", "button");
    }
    expect(screen.getByRole("button", { name: "Try another reference" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start with my own context" })).toBeInTheDocument();
  });

  it("opens the interview when asked for another reference", () => {
    harness.state.brief = briefWith();

    render(<StarterReferenceBar />);
    fireEvent.click(screen.getByRole("button", { name: "Try another reference" }));

    expect(harness.state.openSetup).toHaveBeenCalledTimes(1);
  });

  it("removes only starter records and clears the reference", async () => {
    harness.state.brief = briefWith();
    harness.state.canvas = canvas();

    render(<StarterReferenceBar />);
    fireEvent.click(screen.getByRole("button", { name: "Start with my own context" }));

    await waitFor(() => expect(harness.state.openSetup).toHaveBeenCalledTimes(1));
    const removed = [
      ...harness.state.deleteEvidence.mock.calls,
      ...harness.state.deleteOutcome.mock.calls,
      ...harness.state.deleteStep.mock.calls,
      ...harness.state.deleteJob.mock.calls,
    ].flat();
    expect(removed).toEqual([
      "REF-yc-rfs-winter-2027-3",
      "REF-yc-rfs-winter-2027-2",
      "REF-yc-rfs-winter-2027-4",
      "REF-yc-rfs-winter-2027-1",
    ]);
    expect(removed).not.toContain("JOB-1");
    expect(removed).not.toContain("O-1");
    const saved = harness.state.saveBrief.mock.calls[0][0] as StudioBrief;
    expect(saved.starter_reference).toBeUndefined();
    expect(saved.job_statement).toBe("When a rule changes, know which controls move");
  });

  it("still opens the interview when the sidecar refuses the deletes", async () => {
    harness.state.brief = briefWith();
    harness.state.canvas = canvas();
    harness.state.deleteJob.mockRejectedValueOnce(new Error("sidecar offline"));

    render(<StarterReferenceBar />);
    fireEvent.click(screen.getByRole("button", { name: "Start with my own context" }));

    await waitFor(() => expect(harness.state.openSetup).toHaveBeenCalledTimes(1));
    expect(harness.state.saveBrief).toHaveBeenCalledTimes(1);
  });
});
