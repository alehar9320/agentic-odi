import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { StudioApiError } from "../../api/studioApi";
import { DirectCapture } from "./DirectCapture";

const harness = vi.hoisted(() => ({
  state: {
    canvas: { jobs: [{ id: "JOB-1", name: "Ship a service" }], steps: [], outcomes: [] } as unknown,
    addOutcome: vi.fn<(payload: unknown) => Promise<void>>(),
    queueCapture: vi.fn<(payload: unknown) => Promise<void>>(),
    queuedCaptures: 0,
    failedCaptures: [] as unknown[],
    discardQueuedCapture: vi.fn<(id: string) => Promise<void>>(),
    createJob: vi.fn<(payload: unknown) => Promise<string | null>>(),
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

function resetCaptureState() {
  harness.state.canvas = {
    jobs: [{ id: "JOB-1", name: "Ship a service" }],
    steps: [],
    outcomes: [],
  } as unknown;
  harness.state.addOutcome = vi.fn(async () => undefined);
  harness.state.discardQueuedCapture = vi.fn(async () => undefined);
  harness.state.createJob = vi.fn(async () => null);
}

describe("DirectCapture", () => {
  beforeEach(resetCaptureState);

  it("explains what to enter and what each rating means", () => {
    render(<DirectCapture />);

    expect(screen.getByLabelText("Job")).toHaveAccessibleDescription(
      /what the customer is trying to get done/i,
    );
    expect(screen.getByLabelText(/desired outcome/i)).toHaveAccessibleDescription(
      /direction.*unit of measure.*object.*context/i,
    );
    expect(screen.getByText(/Minimize the time it takes to …/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Importance/)).toHaveAccessibleDescription(
      /how much this outcome matters/i,
    );
    expect(screen.getByLabelText(/^Current satisfaction/)).toHaveAccessibleDescription(
      /how well it is met today/i,
    );
  });

  it("keeps both ratings on a 1 to 10 scale in 0.1 steps", () => {
    render(<DirectCapture />);

    for (const rating of [screen.getByLabelText(/^Importance/), screen.getByLabelText(/^Current satisfaction/)]) {
      expect(rating).toHaveAttribute("type", "range");
      expect(rating).toHaveAttribute("min", "1");
      expect(rating).toHaveAttribute("max", "10");
      expect(rating).toHaveAttribute("step", "0.1");
    }
  });

  it("says the displayed score is a preview, not verified customer evidence", () => {
    render(<DirectCapture />);
    fireEvent.change(screen.getByLabelText(/^Importance/), { target: { value: "9" } });

    expect(screen.getByText(/Opportunity/)).toHaveAccessibleDescription(
      /preview.*not customer evidence.*not independently verified/i,
    );
  });

  it("records the typed outcome with the chosen scores unchanged and an idempotency key", async () => {
    harness.state.queueCapture = vi.fn(async () => undefined);

    render(<DirectCapture />);
    fireEvent.change(screen.getByLabelText(/desired outcome/i), {
      target: { value: "Minimize the time it takes to rotate deployment secrets" },
    });
    fireEvent.change(screen.getByLabelText(/^Importance/), { target: { value: "9.2" } });
    fireEvent.change(screen.getByLabelText(/^Current satisfaction/), { target: { value: "2.4" } });
    fireEvent.click(screen.getByRole("button", { name: /record outcome/i }));

    await waitFor(() => {
      expect(harness.state.queueCapture).toHaveBeenCalledWith(
        expect.objectContaining({
          job_id: "JOB-1",
          statement: "Minimize the time it takes to rotate deployment secrets",
          importance: 9.2,
          satisfaction: 2.4,
          idempotency_key: expect.any(String),
        }),
      );
    });
  });

  it("shows the server's suggestion next to the form and keeps what was typed", async () => {
    harness.state.queueCapture = vi.fn(async () => {
      throw new StudioApiError({
        code: "out_of_range",
        message: "importance must be between 1 and 10",
        suggestion: "Use a value between 1.0 and 10.0.",
        retryable: false,
      });
    });

    render(<DirectCapture />);

    fireEvent.change(screen.getByLabelText(/desired outcome/i), {
      target: { value: "Minimize the time it takes to ship" },
    });
    fireEvent.click(screen.getByRole("button", { name: /record outcome/i }));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("Use a value between 1.0 and 10.0.");
    });
    expect(screen.getByLabelText(/desired outcome/i)).toHaveValue(
      "Minimize the time it takes to ship",
    );
  });

  it("clears the failure once the outcome is recorded", async () => {
    harness.state.queueCapture = vi.fn(async () => {
      throw new StudioApiError({
        code: "out_of_range",
        message: "importance must be between 1 and 10",
        retryable: false,
      });
    });

    render(<DirectCapture />);
    fireEvent.change(screen.getByLabelText(/desired outcome/i), {
      target: { value: "Minimize the time it takes to ship" },
    });
    fireEvent.click(screen.getByRole("button", { name: /record outcome/i }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());

    harness.state.queueCapture = vi.fn(async () => undefined);
    fireEvent.click(screen.getByRole("button", { name: /record outcome/i }));

    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("renders a statement error beside the statement and keeps what was typed", async () => {
    harness.state.queueCapture = vi.fn(async () => {
      throw new StudioApiError({
        code: "validation",
        message: "That is not an ODI statement.",
        field: "statement",
        suggestion: "Start with minimize or maximize.",
        retryable: false,
      });
    });

    render(<DirectCapture />);
    fireEvent.change(screen.getByLabelText(/desired outcome/i), {
      target: { value: "Minimize the time it takes to ship" },
    });
    fireEvent.click(screen.getByRole("button", { name: /record outcome/i }));

    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    expect(
      screen.getByLabelText(/desired outcome/i).getAttribute("aria-describedby"),
    ).toContain("dc-statement-error");
    expect(screen.getByLabelText(/desired outcome/i)).toHaveValue(
      "Minimize the time it takes to ship",
    );
  });

  it("renders an importance error beside the ratings", async () => {
    harness.state.queueCapture = vi.fn(async () => {
      throw new StudioApiError({
        code: "out_of_range",
        message: "importance must be between 1 and 10",
        field: "importance",
        retryable: false,
      });
    });

    render(<DirectCapture />);
    fireEvent.change(screen.getByLabelText(/desired outcome/i), {
      target: { value: "Minimize the time it takes to ship" },
    });
    fireEvent.click(screen.getByRole("button", { name: /record outcome/i }));

    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    expect(
      screen.getByLabelText(/^Current satisfaction/).getAttribute("aria-describedby"),
    ).toContain("dc-range-error");
  });

  it("renders a satisfaction error beside the ratings", async () => {
    harness.state.queueCapture = vi.fn(async () => {
      throw new StudioApiError({
        code: "out_of_range",
        message: "satisfaction must be between 1 and 10",
        field: "satisfaction",
        retryable: false,
      });
    });

    render(<DirectCapture />);
    fireEvent.change(screen.getByLabelText(/desired outcome/i), {
      target: { value: "Minimize the time it takes to ship" },
    });
    fireEvent.click(screen.getByRole("button", { name: /record outcome/i }));

    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    expect(
      screen.getByLabelText(/^Current satisfaction/).getAttribute("aria-describedby"),
    ).toContain("dc-range-error");
  });

  it("sends an unattributable validation error to form level instead of a field", async () => {
    harness.state.queueCapture = vi.fn(async () => {
      throw new StudioApiError({
        code: "validation",
        message: "The request was invalid.",
        retryable: false,
      });
    });

    render(<DirectCapture />);
    fireEvent.change(screen.getByLabelText(/desired outcome/i), {
      target: { value: "Minimize the time it takes to ship" },
    });
    fireEvent.click(screen.getByRole("button", { name: /record outcome/i }));

    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.getByLabelText(/desired outcome/i)).toHaveValue(
      "Minimize the time it takes to ship",
    );
  });
});

describe("DirectCapture score preview", () => {
  beforeEach(resetCaptureState);
  // The capture form is where a score is born, and it showed two decimals while
  // the card it produces shows one — "13.50" here, "13.5" there.
  it("hides the score preview until a rating is touched", () => {
    const { container } = render(<DirectCapture />);

    expect(container.querySelector(".score-preview")).toBeNull();
    expect(container.textContent).toContain(
      "Score appears when you set importance and satisfaction.",
    );
  });

  it("shows the computed opportunity score to one decimal once a rating is touched", () => {
    const { container } = render(<DirectCapture />);
    fireEvent.change(screen.getByLabelText(/^Importance/), { target: { value: "9" } });

    expect(container.querySelector(".score-preview b")?.textContent).toBe("14.5");
  });
});

describe("DirectCapture empty canvas", () => {
  beforeEach(resetCaptureState);

  it("renders the Add a job form inline above the outcome form, open, and disables the outcome fields", () => {
    harness.state.canvas = { jobs: [], steps: [], outcomes: [] } as unknown;

    render(<DirectCapture />);

    // The job form sits above, as a plain open form (not a collapsed details).
    expect(screen.getByLabelText("Job name")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /add job/i })).toBeInTheDocument();
    expect(screen.queryByText(/Add the job below first/)).toBeNull();
    expect(screen.queryByText("No job yet")).toBeInTheDocument();

    // Every outcome field is disabled, and the submit is disabled.
    expect(screen.getByLabelText(/desired outcome/i)).toBeDisabled();
    expect(screen.getByLabelText(/^Importance/)).toBeDisabled();
    expect(screen.getByLabelText(/^Current satisfaction/)).toBeDisabled();
    expect(screen.getByLabelText("Job")).toBeDisabled();
    expect(screen.getByRole("button", { name: /record outcome/i })).toBeDisabled();
  });

  it("explains the blocker with the add-a-job note and points the statement at it", () => {
    harness.state.canvas = { jobs: [], steps: [], outcomes: [] } as unknown;

    render(<DirectCapture />);

    expect(screen.getByText(/Add a job first/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /record outcome/i })).toHaveAttribute(
      "aria-describedby",
      "dc-submit-reason",
    );
    expect(screen.getByLabelText(/desired outcome/i)).toHaveAttribute(
      "aria-describedby",
      "dc-statement-hint dc-submit-reason",
    );
  });
});

describe("DirectCapture disabled reasons", () => {
  beforeEach(resetCaptureState);

  it("asks for a statement when a job exists but it is empty", () => {
    render(<DirectCapture />);

    expect(screen.queryByText(/Add a job first/)).toBeNull();
    expect(screen.getByText(/Describe the outcome first/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /record outcome/i })).toHaveAttribute(
      "aria-describedby",
      "dc-submit-reason",
    );
    expect(screen.getByLabelText(/desired outcome/i)).toHaveAttribute(
      "aria-describedby",
      "dc-statement-hint",
    );
  });
});

describe("DirectCapture focus after adding the first job", () => {
  beforeEach(resetCaptureState);

  it("focuses the statement once the first job resolves", async () => {
    harness.state.canvas = { jobs: [], steps: [], outcomes: [] } as unknown;
    harness.state.createJob = vi.fn(async (payload: unknown) => {
      const name = (payload as { name?: string } | null)?.name;
      harness.state.canvas = {
        jobs: [{ id: "JOB-NEW", name: name ?? "Job" }],
        steps: [],
        outcomes: [],
      } as unknown;
      return "JOB-NEW";
    });

    render(<DirectCapture />);
    fireEvent.change(screen.getByLabelText("Job name"), { target: { value: "Ship a service" } });
    fireEvent.click(screen.getByRole("button", { name: /add job/i }));

    await waitFor(() => {
      expect(screen.getByLabelText(/desired outcome/i)).toHaveFocus();
    });
  });
});

describe("DirectCapture offline capture", () => {
  it("keeps the typed capture when the network is down and does not fail the form", async () => {
    // A queued capture is not a failure: the queue-aware path resolves, the
    // field clears, and no error lands on the form.
    harness.state.queueCapture = vi.fn(async () => undefined);

    render(<DirectCapture />);
    fireEvent.change(screen.getByLabelText(/desired outcome/i), {
      target: { value: "Minimize the time it takes to ship" },
    });
    fireEvent.click(screen.getByRole("button", { name: /record outcome/i }));

    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.getByLabelText(/desired outcome/i)).toHaveValue("");
  });

  it("says how many captures are waiting to sync", () => {
    harness.state.queuedCaptures = 2;
    render(<DirectCapture />);

    expect(screen.getByRole("status").textContent).toContain("2 captures waiting to sync");
    harness.state.queuedCaptures = 0;
  });

  it("surfaces refused capture statements and retains the failed record until replacement saves", async () => {
    harness.state.queueCapture = vi.fn(async () => undefined);
    harness.state.discardQueuedCapture = vi.fn(async () => undefined);
    harness.state.failedCaptures = [
      {
        id: "cap-1",
        job_id: "JOB-1",
        statement: "Minimize the time it takes to recover a failed deploy",
        importance: 9.1,
        satisfaction: 2.2,
      },
    ] as unknown[];
    render(<DirectCapture />);

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("refused by the sidecar");
    expect(alert.textContent).toContain("Minimize the time it takes to recover a failed deploy");

    fireEvent.click(screen.getByRole("button", { name: /edit & retry/i }));
    expect(screen.getByLabelText(/desired outcome/i)).toHaveValue(
      "Minimize the time it takes to recover a failed deploy",
    );
    // Original failed record stays queued until the replacement actually saves.
    expect(harness.state.discardQueuedCapture).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /record outcome/i }));
    await waitFor(() => expect(harness.state.discardQueuedCapture).toHaveBeenCalledWith("cap-1"));
    harness.state.failedCaptures = [];
  });

  it("reuses the same idempotency key when resubmitting an unsent statement", async () => {
    const keys: string[] = [];
    harness.state.queueCapture = vi.fn(async (payload: unknown) => {
      const key = (payload as { idempotency_key?: string }).idempotency_key;
      if (key) keys.push(key);
      if (keys.length === 1) {
        throw new StudioApiError({
          code: "mcp_unreachable",
          message: "Lost response",
          retryable: true,
        });
      }
    });

    render(<DirectCapture />);
    fireEvent.change(screen.getByLabelText(/desired outcome/i), {
      target: { value: "Minimize the time it takes to ship" },
    });
    fireEvent.click(screen.getByRole("button", { name: /record outcome/i }));
    await waitFor(() => expect(keys).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: /record outcome/i }));
    await waitFor(() => expect(keys).toHaveLength(2));
    expect(keys[1]).toBe(keys[0]);
  });
});
