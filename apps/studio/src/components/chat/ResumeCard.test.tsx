// Tests for the returning-session card: render, continue, thread, and dismissal.
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const studio = vi.hoisted(() => ({
  focusSubject: vi.fn(),
  openConversation: vi.fn(),
  openPanel: vi.fn(),
  conversationId: null as string | null,
}));

vi.mock("../../state/StudioContext", () => ({
  useStudio: () => studio,
}));

import { ResumeCard } from "./ResumeCard";
import type { ResumeTarget } from "../../lib/resume";

const outcomeTarget: ResumeTarget = {
  kind: "outcome",
  id: "O-1",
  title: "Minimize the time it takes to reconcile the close.",
  actionLabel: "Continue — Reconcile the close",
  ownerPanel: "landscape",
  nextLine: "One outcome is saved but not scored yet.",
};

const threadTarget: ResumeTarget = {
  kind: "thread",
  id: "conv-1",
  title: "Your last conversation",
  actionLabel: "Continue conversation",
  ownerPanel: null,
  nextLine: "Continue the conversation where you left it.",
};

describe("ResumeCard", () => {
  beforeEach(() => {
    localStorage.clear();
    studio.focusSubject.mockClear();
    studio.openConversation.mockClear();
    studio.openPanel.mockClear();
    studio.conversationId = null;
  });

  it("renders the saved record, its next step, and continues to it", () => {
    render(<ResumeCard target={outcomeTarget} />);

    expect(screen.getByText("Pick up where you left off")).toBeTruthy();
    expect(screen.getByText(outcomeTarget.title)).toBeTruthy();
    expect(screen.getByText(outcomeTarget.nextLine)).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: outcomeTarget.actionLabel }),
    );

    expect(studio.focusSubject).toHaveBeenCalledWith("outcome", "O-1");
    expect(studio.openPanel).toHaveBeenCalledWith("landscape");
    expect(studio.openConversation).not.toHaveBeenCalled();
  });

  it("routes through the open thread instead of reopening a panel", () => {
    studio.conversationId = "conv-1";
    render(<ResumeCard target={outcomeTarget} />);

    fireEvent.click(
      screen.getByRole("button", { name: outcomeTarget.actionLabel }),
    );

    expect(studio.focusSubject).toHaveBeenCalledWith("outcome", "O-1");
    expect(studio.openPanel).not.toHaveBeenCalled();
  });

  it("resumes the saved thread instead of opening a lens", () => {
    render(<ResumeCard target={threadTarget} />);

    fireEvent.click(
      screen.getByRole("button", { name: threadTarget.actionLabel }),
    );

    expect(studio.openConversation).toHaveBeenCalledWith("conv-1");
    expect(studio.focusSubject).not.toHaveBeenCalled();
    expect(studio.openPanel).not.toHaveBeenCalled();
  });

  it("does not move focus when it appears", () => {
    render(<ResumeCard target={outcomeTarget} />);

    expect(document.activeElement).not.toBe(
      screen.getByRole("button", { name: outcomeTarget.actionLabel }),
    );
  });

  it("stays hidden when that target was dismissed before", () => {
    localStorage.setItem("studio.resume.dismissed", JSON.stringify(["O-1"]));

    render(<ResumeCard target={outcomeTarget} />);

    expect(screen.queryByText(outcomeTarget.title)).toBeNull();
  });

  it("persists dismissal and stops showing the card", () => {
    render(<ResumeCard target={outcomeTarget} />);

    fireEvent.click(screen.getByRole("button", { name: "Dismiss this card" }));

    expect(
      JSON.parse(localStorage.getItem("studio.resume.dismissed") ?? "[]"),
    ).toEqual(["O-1"]);
    expect(screen.queryByText(outcomeTarget.title)).toBeNull();
  });
});
