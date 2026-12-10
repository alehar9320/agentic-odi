/**
 * The two-wave study comparison (#1150): exact unique statement pairing,
 * added/removed rows, duplicates left unpaired, mismatched studies refused,
 * and missing scores shown as unavailable rather than zero.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { Outcome, Study } from "../../types";
import { StudyComparison } from "./StudyComparison";
import { buildWaveComparison } from "./studyComparison";

function study(overrides: Partial<Study> & Pick<Study, "id" | "name" | "wave">): Study {
  return {
    job_id: "JOB-1",
    status: "closed",
    opened_at: "2026-11-01T10:00:00Z",
    closed_at: "2026-11-10T12:00:00Z",
    ...overrides,
  };
}

function outcome(overrides: Partial<Outcome> & Pick<Outcome, "id" | "statement">): Outcome {
  return {
    job_id: "JOB-1",
    importance: 5,
    satisfaction: 5,
    opportunity_score: 5,
    ...overrides,
  };
}

const WAVE_1 = study({ id: "STUDY-1", name: "Reconciliation sweep", wave: 1 });
const WAVE_2 = study({ id: "STUDY-2", name: "Reconciliation sweep", wave: 2 });

describe("buildWaveComparison", () => {
  it("pairs only exact, unique statement matches and keeps stored scores", () => {
    const left = [
      outcome({ id: "O-1", statement: "Minimize the time to reconcile", importance: 9, satisfaction: 2, opportunity_score: 16 }),
      outcome({ id: "O-2", statement: "Only in wave one", importance: 4, satisfaction: 4, opportunity_score: 4 }),
    ];
    const right = [
      outcome({ id: "O-3", statement: "Minimize the time to reconcile", importance: 7, satisfaction: 3, opportunity_score: 11 }),
      outcome({ id: "O-4", statement: "Only in wave two", importance: 6, satisfaction: 6, opportunity_score: 6 }),
    ];

    const result = buildWaveComparison(left, right);

    expect(result.matched).toHaveLength(1);
    expect(result.matched[0].statement).toBe("Minimize the time to reconcile");
    expect(result.matched[0].left.opportunity).toBe(16);
    expect(result.matched[0].right.opportunity).toBe(11);
    expect(result.leftOnly.map((row) => row.statement)).toEqual(["Only in wave one"]);
    expect(result.rightOnly.map((row) => row.statement)).toEqual(["Only in wave two"]);
    expect(result.duplicates).toHaveLength(0);
  });

  it("treats a statement repeated in either wave as a duplicate, never a pair", () => {
    const left = [
      outcome({ id: "O-1", statement: "Duplicate statement" }),
      outcome({ id: "O-2", statement: "Duplicate statement" }),
    ];
    const right = [outcome({ id: "O-3", statement: "Duplicate statement" })];

    const result = buildWaveComparison(left, right);

    expect(result.matched).toHaveLength(0);
    expect(result.duplicates).toHaveLength(1);
    expect(result.duplicates[0].left).toHaveLength(2);
    expect(result.duplicates[0].right).toHaveLength(1);
    expect(result.leftOnly).toHaveLength(0);
    expect(result.rightOnly).toHaveLength(0);
  });

  it("keeps a missing score as an explicit null rather than a zero", () => {
    const left = [outcome({ id: "O-1", statement: "Unscored", importance: null, satisfaction: null, opportunity_score: null })];
    const right = [outcome({ id: "O-2", statement: "Unscored", importance: null, satisfaction: null, opportunity_score: null })];

    const result = buildWaveComparison(left, right);

    expect(result.matched).toHaveLength(1);
    expect(result.matched[0].left.opportunity).toBeNull();
    expect(result.matched[0].right.importance).toBeNull();
  });

  it("reports a row with no statement text as unmatched on its own side", () => {
    const left = [outcome({ id: "O-1", statement: "" })];
    const right = [outcome({ id: "O-2", statement: "" })];

    const result = buildWaveComparison(left, right);

    expect(result.matched).toHaveLength(0);
    expect(result.leftOnly).toHaveLength(1);
    expect(result.rightOnly).toHaveLength(1);
  });
});

describe("StudyComparison", () => {
  function renderComparison(studies: Study[], outcomes: Outcome[]) {
    render(<StudyComparison studies={studies} outcomes={outcomes} />);
  }

  it("asks for two waves before anything is compared", () => {
    renderComparison([WAVE_1, WAVE_2], []);

    expect(
      screen.getByText("Select two waves from the same study to compare them."),
    ).toBeInTheDocument();
  });

  it("shows a matched outcome side by side with both waves' stored scores", () => {
    const outcomes: Outcome[] = [
      outcome({ id: "O-1", study_id: "STUDY-1", statement: "Minimize the time to reconcile", importance: 9, satisfaction: 2, opportunity_score: 16 }),
      outcome({ id: "O-2", study_id: "STUDY-2", statement: "Minimize the time to reconcile", importance: 7, satisfaction: 3, opportunity_score: 11 }),
    ];
    renderComparison([WAVE_1, WAVE_2], outcomes);

    fireEvent.change(screen.getByLabelText("First wave"), { target: { value: "STUDY-1" } });
    fireEvent.change(screen.getByLabelText("Second wave"), { target: { value: "STUDY-2" } });

    const matched = screen.getByLabelText("Matched outcomes");
    expect(within(matched).getByText("Minimize the time to reconcile")).toBeInTheDocument();
    // Both waves' stored opportunity scores appear, unchanged.
    expect(within(matched).getByText("16.0")).toBeInTheDocument();
    expect(within(matched).getByText("11.0")).toBeInTheDocument();
  });

  it("separates added and removed outcomes into their own sections", () => {
    const outcomes: Outcome[] = [
      outcome({ id: "O-1", study_id: "STUDY-1", statement: "Removed in wave two" }),
      outcome({ id: "O-2", study_id: "STUDY-2", statement: "Added in wave two" }),
    ];
    renderComparison([WAVE_1, WAVE_2], outcomes);

    fireEvent.change(screen.getByLabelText("First wave"), { target: { value: "STUDY-1" } });
    fireEvent.change(screen.getByLabelText("Second wave"), { target: { value: "STUDY-2" } });

    expect(screen.getByLabelText("Only in Wave 1")).toBeInTheDocument();
    expect(screen.getByLabelText("Only in Wave 2")).toBeInTheDocument();
    expect(screen.getByText("Removed in wave two")).toBeInTheDocument();
    expect(screen.getByText("Added in wave two")).toBeInTheDocument();
    expect(screen.queryByLabelText("Matched outcomes")).not.toBeInTheDocument();
  });

  it("refuses to compare two waves from different studies", () => {
    const other = study({ id: "STUDY-9", name: "A different study", wave: 1 });
    renderComparison([WAVE_1, other], []);

    fireEvent.change(screen.getByLabelText("First wave"), { target: { value: "STUDY-1" } });
    fireEvent.change(screen.getByLabelText("Second wave"), { target: { value: "STUDY-9" } });

    expect(
      screen.getByText("These waves are from different studies and cannot be compared."),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Matched outcomes")).not.toBeInTheDocument();
  });

  it("shows an unavailable label for a missing score instead of a zero", () => {
    const outcomes: Outcome[] = [
      outcome({ id: "O-1", study_id: "STUDY-1", statement: "Unscored", importance: null, satisfaction: null, opportunity_score: null }),
      outcome({ id: "O-2", study_id: "STUDY-2", statement: "Unscored", importance: null, satisfaction: null, opportunity_score: null }),
    ];
    renderComparison([WAVE_1, WAVE_2], outcomes);

    fireEvent.change(screen.getByLabelText("First wave"), { target: { value: "STUDY-1" } });
    fireEvent.change(screen.getByLabelText("Second wave"), { target: { value: "STUDY-2" } });

    const matched = screen.getByLabelText("Matched outcomes");
    // Three "Not scored" cells per wave, two waves: six in total.
    expect(within(matched).getAllByText("Not scored")).toHaveLength(6);
  });
});