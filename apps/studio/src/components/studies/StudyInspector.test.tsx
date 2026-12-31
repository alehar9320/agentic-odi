import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CanvasData, Signal, Study } from "../../types";
import { SUBJECT_SIGNAL_LIMIT, StudyInspector } from "./StudyInspector";

const api = vi.hoisted(() => ({
  fetchStudies: vi.fn<() => Promise<unknown>>(),
  fetchSignals: vi.fn<
    (url: string, options?: { subjectKind?: string; subjectIds?: string[]; limit?: number }) => Promise<unknown>
  >(),
  fetchStudyUsage: vi.fn<(mcpUrl: string, studyId: string) => Promise<unknown>>(),
}));

vi.mock("../../api/studioApi", () => ({
  fetchStudies: api.fetchStudies,
  fetchSignals: api.fetchSignals,
  fetchStudyUsage: api.fetchStudyUsage,
  asStudioError: (error: unknown) => ({
    code: "unknown",
    message: (error as Error).message ?? "Something went wrong.",
  }),
}));

const harness = vi.hoisted(() => ({
  state: {
    canvasState: { kind: "ready", data: null as unknown },
    settings: { mcp_url: "http://localhost:8000/mcp" },
    ask: vi.fn<(intent: string, studyId?: string) => void>(),
  },
}));

// The canvas slice hooks (#1089) read the same mocked studio, so a component
// that migrated to `useCanvasState` sees the canvas its test already sets up.
vi.mock("../../state/canvas/CanvasContext", async () => {
  const { useStudio } = await import("../../state/StudioContext");
  const useCanvasState = () => {
    const studio = useStudio() as unknown as Record<string, unknown>;
    const canvasState = studio.canvasState as { data?: unknown } | undefined;
    const canvas = studio.canvas ?? canvasState?.data ?? null;
    return {
      canvas,
      canvasLoading: studio.canvasLoading === true,
      canvasCached: studio.canvasCached === true,
      canvasState: canvasState ?? { kind: "ready", data: canvas },
      canvasError: studio.canvasError ?? null,
    };
  };
  const useCanvasActions = () => useStudio();
  return { useCanvasState, useCanvasActions };
});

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

function signal(overrides: Partial<Signal> & Pick<Signal, "id" | "created_at">): Signal {
  return {
    kind: "outcome_scored",
    title: overrides.id,
    severity: "info",
    suppressed: false,
    fingerprint: overrides.id,
    ...overrides,
  };
}

beforeEach(() => {
  api.fetchStudies.mockReset();
  api.fetchStudies.mockResolvedValue([STUDY]);
  api.fetchSignals.mockReset();
  api.fetchSignals.mockResolvedValue([]);
  api.fetchStudyUsage.mockReset();
  api.fetchStudyUsage.mockResolvedValue({
    records: [],
    totals: { runs: 0, input_tokens: null, output_tokens: null, complete: false },
  });
  harness.state.canvasState = { kind: "ready", data: CANVAS };
  harness.state.ask.mockReset();
});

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
    // `findByText` retries: the fetch is "called" as the effect starts, while the
    // studies it resolves to land a tick later, so a bare `getByText` here can
    // read the previous test's empty list on a loaded runner.
    expect(await screen.findByText("No outcomes recorded for this wave yet.")).toBeInTheDocument();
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

describe("StudyInspector activity timeline (#1148)", () => {
  it("reads the wave's own subjects instead of the newest page of the feed", async () => {
    render(<StudyInspector />);

    await waitFor(() => expect(api.fetchSignals).toHaveBeenCalledTimes(2));

    // O-3 belongs to no wave and a job subject is never a wave's history, so
    // the timeline names the wave's outcomes and the evidence linked to them.
    expect(api.fetchSignals.mock.calls.map(([, options]) => options)).toEqual([
      { subjectKind: "outcome", subjectIds: ["O-1", "O-2"], limit: 1000 },
      { subjectKind: "evidence", subjectIds: ["E-1"], limit: 1000 },
    ]);
  });

  it("asks the store for nothing when the wave has no outcomes", async () => {
    api.fetchStudies.mockResolvedValue([{ ...STUDY, name: "Empty wave" }]);
    harness.state.canvasState = {
      kind: "ready",
      data: { jobs: [], steps: [], outcomes: [], evidence: [], source: "seed" },
    };

    render(<StudyInspector />);

    await waitFor(() => expect(api.fetchStudies).toHaveBeenCalled());
    expect(api.fetchSignals).not.toHaveBeenCalled();
    expect(
      within(screen.getByLabelText("Activity timeline for Empty wave")).getByText(
        "No signal history recorded for this wave.",
      ),
    ).toBeInTheDocument();
  });

  it("shows the study's markers and only its own signals, in stored time order", async () => {
    api.fetchSignals.mockResolvedValue([
      // A signal about one of this wave's outcomes.
      signal({
        id: "S-O1",
        kind: "outcome_scored",
        title: "Outcome scored",
        subject_kind: "outcome",
        subject_id: "O-1",
        created_at: "2026-11-02T10:00:00Z",
      }),
      // A signal about evidence linked to one of this wave's outcomes.
      signal({
        id: "S-E1",
        kind: "evidence_ingested",
        title: "Evidence ingested",
        subject_kind: "evidence",
        subject_id: "E-1",
        created_at: "2026-11-03T10:00:00Z",
      }),
      // An unrelated outcome (no study) must not appear.
      signal({
        id: "S-OTHER",
        title: "Unrelated outcome",
        subject_kind: "outcome",
        subject_id: "O-3",
        created_at: "2026-11-01T09:00:00Z",
      }),
      // A job-subject signal is not part of a wave's history.
      signal({
        id: "S-JOB",
        kind: "job_added",
        title: "Job added",
        subject_kind: "job",
        subject_id: "JOB-1",
        created_at: "2026-11-01T09:30:00Z",
      }),
    ]);

    render(<StudyInspector />);

    await waitFor(() => expect(api.fetchSignals).toHaveBeenCalled());

    const timeline = screen.getByLabelText("Activity timeline for Reconciliation sweep");
    const labels = within(timeline)
      .getAllByRole("listitem")
      .map((item) => item.textContent);

    // Opened (11-01 10:00) → outcome signal (11-02) → evidence signal (11-03).
    expect(labels).toEqual([
      expect.stringContaining("Study opened"),
      expect.stringContaining("Outcome scored"),
      expect.stringContaining("Evidence ingested"),
    ]);
    expect(within(timeline).queryByText("Unrelated outcome")).not.toBeInTheDocument();
    expect(within(timeline).queryByText("Job added")).not.toBeInTheDocument();
    expect(within(timeline).queryByText("No signal history recorded for this wave.")).not.toBeInTheDocument();
  });

  it("breaks equal timestamps by signal id for a deterministic order", async () => {
    api.fetchSignals.mockResolvedValue([
      signal({
        id: "S-B",
        title: "Signal B",
        subject_kind: "outcome",
        subject_id: "O-1",
        created_at: "2026-11-02T10:00:00Z",
      }),
      signal({
        id: "S-A",
        title: "Signal A",
        subject_kind: "outcome",
        subject_id: "O-1",
        created_at: "2026-11-02T10:00:00Z",
      }),
    ]);

    render(<StudyInspector />);

    await waitFor(() => expect(api.fetchSignals).toHaveBeenCalled());

    const timeline = screen.getByLabelText("Activity timeline for Reconciliation sweep");
    const labels = within(timeline)
      .getAllByRole("listitem")
      .map((item) => item.textContent);

    expect(labels).toEqual([
      expect.stringContaining("Study opened"),
      expect.stringContaining("Signal A"),
      expect.stringContaining("Signal B"),
    ]);
  });

  it("omits a missing closed_at and says so when an open wave has no recorded activity", async () => {
    // Default STUDY is open (closed_at: null) and fetchSignals resolves to [].
    render(<StudyInspector />);

    await waitFor(() => expect(api.fetchSignals).toHaveBeenCalled());

    const timeline = screen.getByLabelText("Activity timeline for Reconciliation sweep");
    expect(within(timeline).getByText("Study opened")).toBeInTheDocument();
    expect(within(timeline).queryByText("Study closed")).not.toBeInTheDocument();
    expect(within(timeline).getByText("No signal history recorded for this wave.")).toBeInTheDocument();
  });

  it("includes the stored closed_at marker for a closed wave", async () => {
    // The same wave, closed: it keeps its outcomes, so the timeline still
    // reads its subjects and adds the stored closed marker.
    const closed: Study = {
      ...STUDY,
      name: "Closed sweep",
      status: "closed",
      closed_at: "2026-11-10T12:00:00Z",
    };
    api.fetchStudies.mockResolvedValue([closed]);

    render(<StudyInspector />);

    await waitFor(() => expect(api.fetchSignals).toHaveBeenCalled());

    const timeline = screen.getByLabelText("Activity timeline for Closed sweep");
    const labels = within(timeline)
      .getAllByRole("listitem")
      .map((item) => item.textContent);

    expect(labels).toEqual([
      expect.stringContaining("Study opened"),
      expect.stringContaining("Study closed"),
    ]);
  });

  it("reports an unreadable signal feed without inventing rows", async () => {
    api.fetchSignals.mockRejectedValue(new Error("feed down"));

    render(<StudyInspector />);

    await waitFor(() => expect(api.fetchSignals).toHaveBeenCalled());

    const timeline = screen.getByLabelText("Activity timeline for Reconciliation sweep");
    expect(within(timeline).getByText("Signal history could not be read.")).toBeInTheDocument();
    // The stored opened marker still shows; no "not recorded" claim is made.
    expect(within(timeline).getByText("Study opened")).toBeInTheDocument();
    expect(
      within(timeline).queryByText("No signal history recorded for this wave."),
    ).not.toBeInTheDocument();
  });

  it("shows a loading state instead of empty history while switching to another wave", async () => {
    const second: Study = { ...STUDY, id: "STUDY-2", name: "Follow-up sweep", wave: 2 };
    api.fetchStudies.mockResolvedValue([STUDY, second]);
    harness.state.canvasState = {
      kind: "ready",
      data: {
        ...CANVAS,
        outcomes: [
          ...CANVAS.outcomes,
          {
            id: "O-4",
            job_id: "JOB-1",
            study_id: "STUDY-2",
            statement: "Minimize follow-up delays",
            importance: 7,
            satisfaction: 3,
            opportunity_score: 11,
          },
        ],
      },
    };

    let resolveWave2!: (value: Signal[]) => void;
    api.fetchSignals.mockImplementation((_url, options) => {
      if (options?.subjectIds?.includes("O-4")) {
        return new Promise<Signal[]>((resolve) => {
          resolveWave2 = resolve;
        });
      }
      if (options?.subjectKind === "outcome") {
        return Promise.resolve([
          signal({
            id: "S-W1",
            title: "Wave 1 scored",
            subject_kind: "outcome",
            subject_id: "O-1",
            created_at: "2026-11-02T10:00:00Z",
          }),
        ]);
      }
      return Promise.resolve([]);
    });

    render(<StudyInspector />);

    await waitFor(() =>
      expect(screen.getByText("Wave 1 scored")).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByRole("button", { name: "Follow-up sweep · Wave 2" }));

    const timeline = screen.getByLabelText("Activity timeline for Follow-up sweep");
    expect(within(timeline).getByText("Loading signal history…")).toBeInTheDocument();
    expect(
      within(timeline).queryByText("No signal history recorded for this wave."),
    ).not.toBeInTheDocument();
    expect(within(timeline).queryByText("Wave 1 scored")).not.toBeInTheDocument();

    resolveWave2([
      signal({
        id: "S-W2",
        title: "Wave 2 scored",
        subject_kind: "outcome",
        subject_id: "O-4",
        created_at: "2026-11-08T10:00:00Z",
      }),
    ]);

    await waitFor(() =>
      expect(within(timeline).getByText("Wave 2 scored")).toBeInTheDocument(),
    );
    expect(within(timeline).queryByText("Loading signal history…")).not.toBeInTheDocument();
  });

  it("reports incomplete wave history when a subject read reaches SUBJECT_SIGNAL_LIMIT", async () => {
    const cappedSignals = Array.from({ length: SUBJECT_SIGNAL_LIMIT }, (_, index) =>
      signal({
        id: `S-${index}`,
        title: `Outcome event ${index}`,
        subject_kind: "outcome",
        subject_id: "O-1",
        created_at: "2026-11-02T10:00:00Z",
      }),
    );
    api.fetchSignals.mockImplementation((_url, options) =>
      Promise.resolve(options?.subjectKind === "outcome" ? cappedSignals : []),
    );

    render(<StudyInspector />);

    await waitFor(() => expect(api.fetchSignals).toHaveBeenCalledTimes(2));

    const timeline = screen.getByLabelText("Activity timeline for Reconciliation sweep");
    expect(
      within(timeline).getByText(/Signal history may be incomplete/),
    ).toBeInTheDocument();
  });
});

describe("StudyInspector model usage (#1149)", () => {
  it("says no usage is recorded when the wave has none", async () => {
    render(<StudyInspector />);

    await waitFor(() =>
      expect(api.fetchStudyUsage).toHaveBeenCalledWith("http://localhost:8000/mcp", "STUDY-1"),
    );

    expect(
      screen.getByText("Not recorded for this wave yet."),
    ).toBeInTheDocument();
  });

  it("shows totals and every contributing run, keeping a missing half visible", async () => {
    api.fetchStudyUsage.mockResolvedValue({
      records: [
        {
          id: "U-1",
          study_id: "STUDY-1",
          model: "gpt-test",
          provider: "api.example",
          input_tokens: 100,
          output_tokens: 50,
          duration_ms: 1200,
          turn_id: "A",
          created_at: "2026-11-05T10:00:00Z",
        },
        {
          id: "U-2",
          study_id: "STUDY-1",
          model: "gpt-test",
          provider: "api.example",
          input_tokens: null,
          output_tokens: 20,
          duration_ms: null,
          turn_id: "B",
          created_at: "2026-11-06T10:00:00Z",
        },
      ],
      totals: { runs: 2, input_tokens: null, output_tokens: null, complete: false },
    });

    render(<StudyInspector />);

    await waitFor(() => expect(api.fetchStudyUsage).toHaveBeenCalled());

    const section = screen.getByLabelText("Model usage for this study");
    expect(within(section).getAllByText("gpt-test")).toHaveLength(2);
    expect(within(section).getAllByText("api.example")).toHaveLength(2);
    expect(within(section).getByText("100 in · 50 out")).toBeInTheDocument();
    expect(within(section).getByText(/Not recorded in · 20 out/)).toBeInTheDocument();
    expect(
      within(section).getByText("Totals are hidden until every run reports both token counts."),
    ).toBeInTheDocument();
  });

  it("reports an unreadable usage feed without inventing rows", async () => {
    api.fetchStudyUsage.mockRejectedValue(new Error("usage down"));

    render(<StudyInspector />);

    await waitFor(() => expect(api.fetchStudyUsage).toHaveBeenCalled());

    expect(screen.getByText("Usage could not be read.")).toBeInTheDocument();
  });

  it("asks about the selected study with its id", async () => {
    render(<StudyInspector />);

    await waitFor(() => expect(api.fetchStudies).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Ask about this study" }));

    expect(harness.state.ask).toHaveBeenCalledWith(
      "Ask about this study: Reconciliation sweep",
      "STUDY-1",
    );
  });

  it("switches the usage panel to the selected wave", async () => {
    const second: Study = { ...STUDY, id: "STUDY-2", name: "Follow-up sweep", wave: 2 };
    api.fetchStudies.mockResolvedValue([STUDY, second]);
    api.fetchStudyUsage.mockImplementation((_mcpUrl: string, studyId: string) =>
      Promise.resolve({
        records: [
          {
            id: `U-${studyId}`,
            study_id: studyId,
            model: studyId === "STUDY-2" ? "gpt-followup" : "gpt-first",
            provider: "api.example",
            input_tokens: 10,
            output_tokens: 5,
            duration_ms: 100,
            turn_id: "turn",
            created_at: "2026-11-05T10:00:00Z",
          },
        ],
        totals: { runs: 1, input_tokens: 10, output_tokens: 5, complete: true },
      }),
    );

    render(<StudyInspector />);

    await waitFor(() =>
      expect(api.fetchStudyUsage).toHaveBeenCalledWith("http://localhost:8000/mcp", "STUDY-1"),
    );
    fireEvent.click(screen.getByRole("button", { name: /Follow-up sweep/ }));

    await waitFor(() =>
      expect(api.fetchStudyUsage).toHaveBeenCalledWith("http://localhost:8000/mcp", "STUDY-2"),
    );
    const section = screen.getByLabelText("Model usage for this study");
    expect(within(section).getByText("gpt-followup")).toBeInTheDocument();
    expect(within(section).queryByText("gpt-first")).not.toBeInTheDocument();
  });
});
