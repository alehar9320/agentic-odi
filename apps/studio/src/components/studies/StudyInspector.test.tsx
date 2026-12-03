import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CanvasData, Signal, Study } from "../../types";
import { StudyInspector } from "./StudyInspector";

const api = vi.hoisted(() => ({
  fetchStudies: vi.fn<() => Promise<unknown>>(),
}));

vi.mock("../../api/studioApi", () => ({
  fetchStudies: api.fetchStudies,
  asStudioError: (error: unknown) => ({
    code: "unknown",
    message: (error as Error).message ?? "Something went wrong.",
  }),
}));

const harness = vi.hoisted(() => ({
  state: {
    canvasState: { kind: "ready", data: null as unknown },
    settings: { mcp_url: "http://localhost:8000/mcp" },
    signals: [] as Signal[],
  },
}));

vi.mock("../../state/StudioContext", () => ({
  useStudio: () => harness.state,
}));

const STUDY: Study = {
  id: "STUDY-1",
  job_id: "JOB-1",
  name: "Reconciliation sweep",
  wave: 1,
  status: "fielding",
  opened_at: "2026-11-01T10:00:00Z",
  closed_at: null,
  method_notes: "Five interviews, remote.",
};

const CANVAS: CanvasData = {
  jobs: [{ id: "JOB-1", name: "Reconcile accounts" }],
  steps: [],
  outcomes: [
    {
      id: "O-1",
      job_id: "JOB-1",
      study_id: "STUDY-1",
      statement: "Minimize the time to reconcile",
      importance: 9,
      satisfaction: 2,
      opportunity_score: 16,
    },
    {
      id: "O-2",
      job_id: "JOB-1",
      study_id: "STUDY-1",
      statement: "Minimize the risk of a stale balance",
      importance: 8,
      satisfaction: 4,
      opportunity_score: null,
    },
    {
      id: "O-3",
      job_id: "JOB-1",
      study_id: null,
      statement: "An outcome from before studies",
      importance: 5,
      satisfaction: 5,
      opportunity_score: 5,
    },
  ],
  evidence: [
    {
      id: "E-1",
      name: "Interview quote",
      content: "Reconciliation takes two weeks",
      outcome_id: "O-1",
    },
  ],
  source: "seed",
};

beforeEach(() => {
  api.fetchStudies.mockReset();
  api.fetchStudies.mockResolvedValue([STUDY]);
  harness.state.canvasState = { kind: "ready", data: CANVAS };
  harness.state.signals = [];
});

function signal(overrides: Partial<Signal> & Pick<Signal, "id" | "kind" | "title" | "created_at">): Signal {
  return {
    severity: "info",
    suppressed: false,
    fingerprint: `fp-${overrides.id}`,
    ...overrides,
  };
}

describe("StudyInspector", () => {
  it("shows the study's stored fields and only its own outcomes", async () => {
    render(<StudyInspector />);

    await waitFor(() => expect(api.fetchStudies).toHaveBeenCalled());

    expect(screen.getByText("Reconciliation sweep · Wave 1")).toBeInTheDocument();
    expect(screen.getByText("fielding")).toBeInTheDocument();
    expect(screen.getByText("Five interviews, remote.")).toBeInTheDocument();

    const outcomes = screen.getByLabelText("Measured outcomes");
    expect(within(outcomes).getByText("Minimize the time to reconcile")).toBeInTheDocument();
    expect(within(outcomes).getByText("Minimize the risk of a stale balance")).toBeInTheDocument();
    // The outcome with no study_id belongs to no wave and must not appear.
    expect(within(outcomes).queryByText("An outcome from before studies")).not.toBeInTheDocument();
  });

  it("links each outcome to its matching evidence", async () => {
    render(<StudyInspector />);

    await waitFor(() => expect(api.fetchStudies).toHaveBeenCalled());

    expect(screen.getByText("Interview quote")).toBeInTheDocument();
    expect(screen.getByText("Reconciliation takes two weeks")).toBeInTheDocument();
  });

  it("renders Not recorded for an unscored outcome instead of a fake zero", async () => {
    render(<StudyInspector />);

    await waitFor(() => expect(api.fetchStudies).toHaveBeenCalled());

    const outcomes = screen.getByLabelText("Measured outcomes");
    const unscored = within(outcomes).getByText("Minimize the risk of a stale balance").closest("li");
    expect(unscored).not.toBeNull();
    expect(within(unscored as HTMLElement).getByText("Not scored")).toBeInTheDocument();
  });

  it("shows an explicit empty state when the wave has no outcomes", async () => {
    api.fetchStudies.mockResolvedValue([{ ...STUDY, id: "STUDY-EMPTY", name: "Empty wave" }]);
    harness.state.canvasState = { kind: "ready", data: { jobs: [], steps: [], outcomes: [], source: "seed" } };

    render(<StudyInspector />);

    await waitFor(() => expect(api.fetchStudies).toHaveBeenCalled());
    expect(screen.getByText("No outcomes recorded for this wave yet.")).toBeInTheDocument();
  });

  it("shows an explicit empty state when no study has been opened", async () => {
    api.fetchStudies.mockResolvedValue([]);

    render(<StudyInspector />);

    await waitFor(() => expect(api.fetchStudies).toHaveBeenCalled());
    expect(
      screen.getByText("No studies opened yet — open a study pass to inspect a wave here."),
    ).toBeInTheDocument();
  });

  it("switches the inspected wave when another study is chosen", async () => {
    const second: Study = {
      ...STUDY,
      id: "STUDY-2",
      name: "Follow-up sweep",
      wave: 2,
      status: "closed",
      closed_at: "2026-11-10T12:00:00Z",
    };
    api.fetchStudies.mockResolvedValue([STUDY, second]);

    render(<StudyInspector />);

    await waitFor(() => expect(api.fetchStudies).toHaveBeenCalled());
    expect(screen.getByLabelText("Study Reconciliation sweep")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Follow-up sweep · Wave 2" }));

    expect(screen.getByLabelText("Study Follow-up sweep")).toBeInTheDocument();
    expect(screen.getByText("closed")).toBeInTheDocument();
  });
});

describe("StudyInspector activity timeline", () => {
  it("orders the wave's own signals by stored time and excludes unrelated ones", async () => {
    harness.state.signals = [
      signal({
        id: "S-LATE",
        kind: "outcome_scored",
        title: "Outcome scored",
        subject_kind: "outcome",
        subject_id: "O-1",
        created_at: "2026-11-05T09:00:00Z",
      }),
      signal({
        id: "S-EARLY",
        kind: "evidence_ingested",
        title: "Evidence ingested",
        subject_kind: "evidence",
        subject_id: "E-1",
        created_at: "2026-11-02T09:00:00Z",
      }),
      // Subject is an outcome that belongs to no wave: it must not appear.
      signal({
        id: "S-OTHER-OUTCOME",
        kind: "outcome_scored",
        title: "Unrelated outcome signal",
        subject_kind: "outcome",
        subject_id: "O-3",
        created_at: "2026-11-03T09:00:00Z",
      }),
      // A job-level signal is not about this wave's outcomes or evidence.
      signal({
        id: "S-JOB",
        kind: "job_added",
        title: "Unrelated job signal",
        subject_kind: "job",
        subject_id: "JOB-1",
        created_at: "2026-11-04T09:00:00Z",
      }),
    ];

    render(<StudyInspector />);
    await waitFor(() => expect(api.fetchStudies).toHaveBeenCalled());

    const timeline = screen.getByLabelText("Activity timeline");
    const rows = within(timeline).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Study opened"),
      expect.stringContaining("Evidence ingested"),
      expect.stringContaining("Outcome scored"),
    ]);
    expect(within(timeline).queryByText("Unrelated outcome signal")).not.toBeInTheDocument();
    expect(within(timeline).queryByText("Unrelated job signal")).not.toBeInTheDocument();
    expect(
      within(timeline).queryByText("Signal history for this wave's outcomes and evidence is not recorded."),
    ).not.toBeInTheDocument();
  });

  it("breaks equal timestamps by signal id for a stable order", async () => {
    harness.state.signals = [
      signal({
        id: "S-B",
        kind: "outcome_scored",
        title: "Second by id",
        subject_kind: "outcome",
        subject_id: "O-2",
        created_at: "2026-11-04T12:00:00Z",
      }),
      signal({
        id: "S-A",
        kind: "outcome_scored",
        title: "First by id",
        subject_kind: "outcome",
        subject_id: "O-1",
        created_at: "2026-11-04T12:00:00Z",
      }),
    ];

    render(<StudyInspector />);
    await waitFor(() => expect(api.fetchStudies).toHaveBeenCalled());

    const rows = within(screen.getByLabelText("Activity timeline")).getAllByRole("listitem");
    const titles = rows.map((row) => row.textContent ?? "");
    expect(titles.findIndex((text) => text.includes("First by id"))).toBeLessThan(
      titles.findIndex((text) => text.includes("Second by id")),
    );
  });

  it("reports an open wave with no signals as not recorded instead of inventing activity", async () => {
    harness.state.signals = [];

    render(<StudyInspector />);
    await waitFor(() => expect(api.fetchStudies).toHaveBeenCalled());

    const timeline = screen.getByLabelText("Activity timeline");
    const rows = within(timeline).getAllByRole("listitem");
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("Study opened");
    // A study that has not closed has no closed marker.
    expect(within(timeline).queryByText("Study closed")).not.toBeInTheDocument();
    expect(
      within(timeline).getByText("Signal history for this wave's outcomes and evidence is not recorded."),
    ).toBeInTheDocument();
  });

  it("includes the closed marker when the wave carries a close time", async () => {
    api.fetchStudies.mockResolvedValue([
      { ...STUDY, status: "closed", closed_at: "2026-11-20T17:00:00Z" },
    ]);

    render(<StudyInspector />);
    await waitFor(() => expect(api.fetchStudies).toHaveBeenCalled());

    const rows = within(screen.getByLabelText("Activity timeline")).getAllByRole("listitem");
    expect(rows[rows.length - 1].textContent).toContain("Study closed");
  });
});
