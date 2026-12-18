import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Briefing } from "../../types";
import { BriefingBanner } from "./BriefingBanner";

const state = vi.hoisted(() => ({
  briefing: null as Briefing | null,
  dismissedBriefings: [] as string[],
  dismissBriefing: vi.fn(),
  openRecord: vi.fn(),
}));

vi.mock("../../state/StudioContext", () => ({
  useStudio: () => state,
}));

function briefing(overrides: Partial<Briefing> = {}): Briefing {
  return {
    run_id: "run-1",
    created_at: "2026-11-04T02:00:00+00:00",
    items: [
      { kind: "added", text: "Two new quotes mention onboarding", record_id: "EV-1", record_kind: "evidence" },
      { kind: "changed", text: "O-12 rose to 14.2", record_id: "O-12", record_kind: "outcome" },
      { kind: "failed", text: "One schedule failed", record_id: "work-3", record_kind: "agent_work" },
    ],
    ...overrides,
  };
}

describe("BriefingBanner", () => {
  beforeEach(() => {
    state.briefing = null;
    state.dismissedBriefings = [];
    state.dismissBriefing.mockClear();
    state.openRecord.mockClear();
  });

  it("renders nothing when no run has finished", () => {
    state.briefing = null;

    const { container } = render(<BriefingBanner />);

    expect(container).toBeEmptyDOMElement();
  });

  it("says so honestly when the run changed nothing", () => {
    state.briefing = briefing({ items: [] });

    render(<BriefingBanner />);

    expect(screen.getByRole("heading", { name: "Since you were away" })).toBeInTheDocument();
    expect(screen.getByText("Nothing changed overnight.")).toBeInTheDocument();
  });

  it("renders one line per item, each a link to its record", () => {
    state.briefing = briefing();

    render(<BriefingBanner />);

    expect(screen.getByRole("heading", { name: "Since you were away" })).toBeInTheDocument();
    expect(screen.getByText("Two new quotes mention onboarding")).toBeInTheDocument();
    expect(screen.getByText("O-12 rose to 14.2")).toBeInTheDocument();
    expect(screen.getByText("One schedule failed")).toBeInTheDocument();
  });

  it("opens the record a line names when it is activated", () => {
    state.briefing = briefing();

    render(<BriefingBanner />);
    fireEvent.click(screen.getByText("O-12 rose to 14.2"));

    expect(state.openRecord).toHaveBeenCalledWith("outcome", "O-12");
  });

  it("is reachable by keyboard: each line is a real button", () => {
    state.briefing = briefing();

    render(<BriefingBanner />);

    const line = screen.getByText("Two new quotes mention onboarding").closest("button");
    expect(line).not.toBeNull();
    line?.focus();
    expect(line).toHaveFocus();
  });

  it("dismisses for that run id only", () => {
    state.briefing = briefing();

    render(<BriefingBanner />);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    expect(state.dismissBriefing).toHaveBeenCalledWith("run-1");
  });

  it("shows nothing when this run's briefing was already dismissed", () => {
    state.briefing = briefing();
    state.dismissedBriefings = ["run-1"];

    const { container } = render(<BriefingBanner />);

    expect(container).toBeEmptyDOMElement();
  });

  it("shows a later run even after an earlier one was dismissed", () => {
    state.briefing = briefing({ run_id: "run-2" });
    state.dismissedBriefings = ["run-1"];

    render(<BriefingBanner />);

    expect(screen.getByRole("heading", { name: "Since you were away" })).toBeInTheDocument();
  });
});
