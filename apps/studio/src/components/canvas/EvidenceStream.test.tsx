import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { StudioContextValue } from "../../state/StudioContext";
import type { CanvasData, Evidence, StudioError } from "../../types";
import { EvidenceStream } from "./EvidenceStream";

vi.mock("../../state/StudioContext", () => ({
  useStudio: vi.fn(),
}));

import { useStudio } from "../../state/StudioContext";

const evidence: Evidence[] = [
  {
    id: "e1",
    name: "Call with Ada",
    content: "Deploys break whenever a secret rotates.",
    source_name: "Gong",
    item_type: "resource",
    job_id: "j1",
  },
  {
    id: "e2",
    name: "Slack thread",
    content: "Third time this week staging broke.",
    source_name: "Slack",
    item_type: "resource",
    job_id: "j2",
  },
  {
    id: "e3",
    name: "Support ticket",
    content: "We copy secrets by hand.",
    source_name: "Intercom",
    item_type: "note",
    job_id: null,
  },
];

const openPanel = vi.fn();

const failure: StudioError = {
  code: "mcp_unreachable",
  message: "The sidecar could not reach the MCP server.",
  suggestion: "Start the server and retry.",
  retryable: true,
};

// A workspace with jobs, and one with nothing but evidence — the second is the
// shape that makes the canvas's global `empty` kind say the wrong thing here.
const canvasWith = (items: Evidence[]): CanvasData => ({
  jobs: [
    { id: "j1", name: "Ship safely" },
    { id: "j2", name: "Recover fast" },
  ],
  steps: [],
  outcomes: [],
  evidence: items,
  source: "local",
});

const evidenceOnlyCanvas = (items: Evidence[]): CanvasData => ({
  jobs: [],
  steps: [],
  outcomes: [],
  evidence: items,
  source: "local",
});

function renderWith(items: Evidence[] = evidence, overrides: Partial<StudioContextValue> = {}) {
  vi.mocked(useStudio).mockReturnValue({
    openPanel,
    canvasState: { kind: "ready", data: canvasWith(items) },
    promoteEvidence: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as StudioContextValue);
  return render(<EvidenceStream />);
}

const labels = () =>
  screen.getAllByRole("listitem").map((item) => item.querySelector("figcaption")?.textContent);

beforeEach(() => {
  localStorage.clear();
  vi.mocked(useStudio).mockReset();
  openPanel.mockReset();
});

describe("EvidenceStream", () => {
  it("renders each captured record with its source and linked job", () => {
    renderWith([evidence[0]]);

    expect(screen.getByText("Call with Ada")).toBeInTheDocument();
    expect(screen.getByText(/Deploys break whenever a secret rotates/)).toBeInTheDocument();
    expect(screen.getByText(/Linked to Ship safely · Gong · resource/)).toBeInTheDocument();
  });

  it("says plainly when nothing has been captured", () => {
    renderWith([]);

    expect(screen.getByText(/No evidence captured yet/)).toBeInTheDocument();
    expect(screen.queryByRole("listitem")).toBeNull();
    expect(screen.queryByText(/Gong call/i)).toBeNull();
  });

  it("opens Settings from the empty-state call to action", () => {
    renderWith([]);

    fireEvent.click(screen.getByRole("button", { name: /connect a source/i }));

    expect(openPanel).toHaveBeenCalledWith("settings");
  });

  it("says the list is loading rather than empty while the canvas is in flight", () => {
    renderWith(undefined, { canvasState: { kind: "loading", data: null } });

    expect(screen.queryByText(/No evidence captured yet/)).toBeNull();
    expect((screen.getByRole("status")).textContent).toMatch(/loading evidence/i);
    expect(screen.queryByRole("listitem")).toBeNull();
  });

  it("shows the failure and a retry instead of claiming nothing was captured", () => {
    const refreshCanvas = vi.fn().mockResolvedValue(undefined);
    renderWith(undefined, {
      canvasState: { kind: "error", error: failure, data: null },
      refreshCanvas,
    });

    expect(screen.queryByText(/No evidence captured yet/)).toBeNull();
    expect((screen.getByRole("alert")).textContent).toMatch(/could not reach the MCP server/);
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(refreshCanvas).toHaveBeenCalled();
  });

  it("keeps the saved rows and names the failure over them", () => {
    renderWith(undefined, {
      canvasState: { kind: "error", error: failure, data: canvasWith(evidence) },
      canvasCached: true,
    });

    expect(screen.getByRole("listitem", { name: /Call with Ada/ })).toBeInTheDocument();
    expect((screen.getByRole("alert")).textContent).toMatch(/could not reach the MCP server/);
    expect(screen.getByText(/Saved copy on this device/)).toBeInTheDocument();
    expect(screen.queryByText(/No evidence captured yet/)).toBeNull();
  });

  it("draws evidence the canvas calls globally empty", () => {
    renderWith(undefined, {
      canvasState: { kind: "empty", data: evidenceOnlyCanvas([evidence[0]]) },
    });

    expect(screen.getByRole("listitem", { name: /Call with Ada/ })).toBeInTheDocument();
    expect(screen.queryByText(/No evidence captured yet/)).toBeNull();
  });

  it("still offers the empty state to a load that genuinely found nothing", () => {
    renderWith(undefined, {
      canvasState: { kind: "empty", data: evidenceOnlyCanvas([]) },
    });

    expect(screen.getByText(/No evidence captured yet/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /connect a source/i })).toBeInTheDocument();
  });

  it("reorders with the keyboard and remembers the order", () => {
    renderWith();

    fireEvent.keyDown(screen.getByRole("listitem", { name: /Call with Ada/ }), {
      key: "ArrowDown",
    });

    expect(labels()).toEqual(["Slack thread", "Call with Ada", "Support ticket"]);
    expect(JSON.parse(localStorage.getItem("agentic-odi.evidence-order") ?? "[]")).toEqual([
      "e2",
      "e1",
      "e3",
    ]);
  });

  it("leaves arrow keys to the controls inside an open form", () => {
    renderWith();
    fireEvent.click(screen.getByRole("button", { name: /Turn Call with Ada into an outcome/ }));

    for (const control of [
      screen.getByLabelText("Job"),
      screen.getByLabelText("Desired outcome"),
      screen.getByLabelText(/^Importance/),
      screen.getByLabelText(/^Current satisfaction/),
    ]) {
      for (const key of ["ArrowUp", "ArrowDown"]) {
        // fireEvent returns false once the handler has called preventDefault.
        expect(fireEvent.keyDown(control, { key })).toBe(true);
      }
    }

    expect(labels()).toEqual(["Call with Ada", "Slack thread", "Support ticket"]);
    expect(localStorage.getItem("agentic-odi.evidence-order")).toBeNull();
  });

  it("reorders the row itself while its form is open", () => {
    renderWith();
    fireEvent.click(screen.getByRole("button", { name: /Turn Call with Ada into an outcome/ }));

    fireEvent.keyDown(screen.getByRole("listitem", { name: /Call with Ada/ }), {
      key: "ArrowDown",
    });

    expect(labels()).toEqual(["Slack thread", "Call with Ada", "Support ticket"]);
  });

  it("reorders by dragging one record onto another", () => {
    renderWith();

    const first = screen.getByRole("listitem", { name: /Call with Ada/ });
    const last = screen.getByRole("listitem", { name: /Support ticket/ });
    fireEvent.dragStart(first);
    fireEvent.dragOver(last);
    fireEvent.drop(last);

    expect(labels()).toEqual(["Slack thread", "Support ticket", "Call with Ada"]);
    expect(JSON.parse(localStorage.getItem("agentic-odi.evidence-order") ?? "[]")).toEqual([
      "e2",
      "e3",
      "e1",
    ]);
  });

  it("turns a quote into a scored outcome with the right payload", async () => {
    const promoteEvidence = vi.fn().mockResolvedValue(undefined);
    renderWith(undefined, { promoteEvidence });

    fireEvent.click(screen.getByRole("button", { name: /Turn Call with Ada into an outcome/ }));

    expect(screen.getByLabelText("Desired outcome")).toHaveValue(
      "Deploys break whenever a secret rotates.",
    );
    fireEvent.change(screen.getByLabelText("Desired outcome"), {
      target: { value: "Minimize the time it takes to rotate deployment secrets." },
    });
    fireEvent.change(screen.getByLabelText(/^Importance/), { target: { value: "9" } });
    fireEvent.change(screen.getByLabelText(/^Current satisfaction/), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Save outcome" }));

    await waitFor(() =>
      expect(promoteEvidence).toHaveBeenCalledWith("e1", {
        target: "outcome",
        job_id: "j1",
        statement: "Minimize the time it takes to rotate deployment secrets.",
        importance: 9,
        satisfaction: 2,
      }),
    );
  });

  it("restores a stored order on mount", () => {
    localStorage.setItem("agentic-odi.evidence-order", JSON.stringify(["e3", "e2", "e1"]));

    renderWith();

    expect(labels()).toEqual(["Support ticket", "Slack thread", "Call with Ada"]);
  });

  it("links a record back to the tool that owns it", () => {
    renderWith([{ ...evidence[0], url: "https://app.gong.io/calls/104" }]);

    const link = screen.getByRole("link", { name: /open in gong/i });
    expect(link).toHaveAttribute("href", "https://app.gong.io/calls/104");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link).toHaveAttribute("target", "_blank");
  });

  it("renders an unsafe stored URL as text, never a link", () => {
    renderWith([{ ...evidence[0], url: "javascript:alert(1)" }]);

    expect(screen.queryByRole("link", { name: /open in gong/i })).toBeNull();
    expect(document.body.textContent).toContain("Open in Gong");
  });

  it("shows the supported outcome statement instead of the id", () => {
    const itemWithOutcome = { ...evidence[0], outcome_id: "o-1" };
    vi.mocked(useStudio).mockReturnValue({
      openPanel,
      canvasState: {
        kind: "ready",
        data: {
          jobs: [
            { id: "j1", name: "Ship safely" },
            { id: "j2", name: "Recover fast" },
          ],
          steps: [],
          outcomes: [{ id: "o-1", statement: "Get to first value" }],
          evidence: [itemWithOutcome],
          source: "local",
        },
      },
      promoteEvidence: vi.fn().mockResolvedValue(undefined),
    } as unknown as StudioContextValue);
    render(<EvidenceStream />);

    expect(screen.getByText(/Supports/)).toBeInTheDocument();
    const b = screen.getByText("Get to first value");
    expect(b).toHaveAttribute("title", "o-1");
    expect(screen.queryByText("o-1")).toBeNull();
  });

  it("captions an outcome it cannot name instead of printing its id", () => {
    renderWith([{ ...evidence[0], outcome_id: "o-9" }]);

    expect(screen.getByText("an outcome")).toHaveAttribute("title", "o-9");
    expect(screen.queryByText("o-9")).toBeNull();
  });

  it("captions a supported outcome whose statement is blank", () => {
    vi.mocked(useStudio).mockReturnValue({
      openPanel,
      canvasState: {
        kind: "ready",
        data: {
          jobs: [],
          steps: [],
          outcomes: [{ id: "o-1", statement: "   " }],
          evidence: [{ ...evidence[0], outcome_id: "o-1" }],
          source: "local",
        },
      },
      promoteEvidence: vi.fn().mockResolvedValue(undefined),
    } as unknown as StudioContextValue);
    render(<EvidenceStream />);

    expect(screen.getByText("an outcome")).toHaveAttribute("title", "o-1");
    expect(screen.queryByText("o-1")).toBeNull();
  });

  it("captions a job it cannot name instead of printing its id", () => {
    vi.mocked(useStudio).mockReturnValue({
      openPanel,
      canvasState: {
        kind: "ready",
        data: {
          jobs: [{ id: "j1" }],
          steps: [],
          outcomes: [],
          evidence: [evidence[0]],
          source: "local",
        },
      },
      promoteEvidence: vi.fn().mockResolvedValue(undefined),
    } as unknown as StudioContextValue);
    render(<EvidenceStream />);

    expect(screen.getByText("Linked to a job")).toHaveAttribute("title", "j1");
    expect(screen.queryByText(/Linked to j1/)).toBeNull();
  });

  it("does not invent a link for a record captured by hand", () => {
    renderWith([evidence[2]]);

    expect(screen.queryByRole("link")).toBeNull();
  });

  it("announces the new position after a keyboard move", () => {
    renderWith();

    fireEvent.keyDown(screen.getByRole("listitem", { name: /Call with Ada/ }), {
      key: "ArrowDown",
    });

    expect(screen.getByText("Call with Ada moved to position 2 of 3.")).toBeInTheDocument();
  });

  it("announces the boundary instead of moving", () => {
    renderWith();

    // ArrowUp on first item should announce boundary
    fireEvent.keyDown(screen.getByRole("listitem", { name: /Call with Ada/ }), {
      key: "ArrowUp",
    });

    expect(screen.getByText("Already first.")).toBeInTheDocument();

    // ArrowDown on last item should announce boundary
    fireEvent.keyDown(screen.getByRole("listitem", { name: /Support ticket/ }), {
      key: "ArrowDown",
    });

    expect(screen.getByText("Already last.")).toBeInTheDocument();
  });

  it("does not announce when the move is a no-op drop", () => {
    renderWith();

    const first = screen.getByRole("listitem", { name: /Call with Ada/ });
    // Drag and drop on itself should be a no-op
    fireEvent.dragStart(first);
    fireEvent.dragOver(first);
    fireEvent.drop(first);

    // No announcement should be made
    expect(screen.queryByText(/moved to position/)).not.toBeInTheDocument();
    expect(screen.queryByText(/already (first|last)/i)).not.toBeInTheDocument();
  });
});
