/**
 * The score-plan card (issue #341).
 *
 * The card is the visible exit from the two-turn score gate. These tests pin
 * the promise: the proposed score is labelled not recorded, every question is
 * labelled and described for assistive tech, answers post to the resolve route,
 * and skipping requires a reason with the promised hint.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ScorePlan } from "../../types";
import { ScoreBasisCard } from "./ScoreBasisCard";

const harness = vi.hoisted(() => ({
  state: {
    scorePlans: [] as ScorePlan[],
    resolveScorePlan: vi.fn(async (): Promise<ScorePlan | null> => null),
  },
}));

vi.mock("../../state/StudioContext", () => ({
  useStudio: () => harness.state,
}));

const PLAN: ScorePlan = {
  id: "plan-1",
  conversation_id: "c-1",
  statement: "Minimize the time it takes to file a claim",
  job_id: "JOB-1",
  importance: 8.6,
  satisfaction: 4.9,
  questions: [
    "Who feels this problem most sharply today?",
    "What workaround do they use right now?",
    "What does that workaround cost them in time?",
  ],
  status: "open",
  answers: [],
  skips: [],
  skip_reason: null,
  created_at: "2026-12-22T10:00:00+00:00",
  updated_at: "2026-12-22T10:00:00+00:00",
  expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
};

beforeEach(() => {
  harness.state.scorePlans = [PLAN];
  harness.state.resolveScorePlan.mockClear();
  harness.state.resolveScorePlan.mockResolvedValue(null);
});

describe("the score plan card", () => {
  it("shows the statement, proposed numbers as not recorded, and the expiry", () => {
    render(<ScoreBasisCard />);

    expect(screen.getByRole("heading", { name: PLAN.statement })).toBeTruthy();
    expect(screen.getByText(/not recorded/i)).toBeTruthy();
    expect(screen.getByText(/proposed importance 8.6/i)).toBeTruthy();
    expect(screen.getByText(/answers accepted until/i)).toBeTruthy();
    for (const question of PLAN.questions) {
      expect(screen.getByLabelText(question)).toBeTruthy();
    }
  });

  it("describes every question field for assistive technology", () => {
    render(<ScoreBasisCard />);

    const fields = PLAN.questions.map((question) => screen.getByLabelText(question));
    for (const field of fields) {
      const describedBy = field.getAttribute("aria-describedby");
      expect(describedBy).toBeTruthy();
      expect(document.getElementById(describedBy ?? "")?.textContent).toMatch(/required/i);
    }
  });

  it("requires every answer before posting the plan resolution", async () => {
    harness.state.resolveScorePlan.mockResolvedValue({ ...PLAN, status: "answered" });
    render(<ScoreBasisCard />);

    fireEvent.click(screen.getByRole("button", { name: "Record score" }));
    expect(screen.getByRole("alert").textContent).toMatch(/answer every question/i);
    expect(harness.state.resolveScorePlan).not.toHaveBeenCalled();

    const answers = ["Claims reps", "Email threads", "40 minutes"];
    for (const [index, question] of PLAN.questions.entries()) {
      fireEvent.change(screen.getByLabelText(question), { target: { value: answers[index] } });
    }
    fireEvent.click(screen.getByRole("button", { name: "Record score" }));

    await waitFor(() =>
      expect(harness.state.resolveScorePlan).toHaveBeenCalledWith(PLAN.id, { answers }),
    );
  });

  it("requires a skip reason and posts it with the promised hint", async () => {
    harness.state.resolveScorePlan.mockResolvedValue({ ...PLAN, status: "skipped" });
    render(<ScoreBasisCard />);

    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    expect(screen.getByText("What would you need to believe this instead?")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    expect(screen.getByRole("alert").textContent).toMatch(/skip needs a reason/i);
    expect(harness.state.resolveScorePlan).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Why are you skipping?"), {
      target: { value: "No customer access this week" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));

    await waitFor(() =>
      expect(harness.state.resolveScorePlan).toHaveBeenCalledWith(PLAN.id, {
        skip_reason: "No customer access this week",
      }),
    );
  });

  it("shows a resolved plan as answered rather than asking again", () => {
    harness.state.scorePlans = [{ ...PLAN, status: "answered", answers: ["a", "b", "c"] }];
    render(<ScoreBasisCard />);

    expect(screen.getByText(/answers recorded/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Record score" })).toBeNull();
  });
});
