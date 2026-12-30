import { render, screen, fireEvent, within, act } from "@testing-library/react";

import { searchOutcomes } from "../../api/studioApi";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  isUnderserved,
  isUnderservedPoint,
  opportunityScore,
  underservedBoundaryImportance,
  UNDERSERVED_THRESHOLD,
} from "../../lib/odi";
import type { CanvasState, Thesis } from "../../types";
import { OpportunityLandscape, OpportunityPlot, plotX, plotY } from "./OpportunityLandscape";

vi.mock("../../api/studioApi", () => ({
  searchOutcomes: vi.fn(),
  fetchOutcomeHistory: vi.fn().mockResolvedValue([]),
  fetchOutcomeInterval: vi.fn().mockResolvedValue({ outcome_id: "", band: null }),
  fetchOutcomeAlternatives: vi.fn().mockResolvedValue([]),
  fetchExistingSolution: vi.fn().mockResolvedValue("no_link_at_all"),
  fetchAlternativeLinks: vi.fn().mockResolvedValue([]),
}));

// Mock StudioContext
const mockCanvasData = {
  jobs: [{ id: "JOB-1", name: "Deploy Service" }],
  steps: [{ id: "STEP-1", name: "Configure secrets", order: 1 }],
  outcomes: [
    { id: "O-101", statement: "Minimize time spent syncing secrets", importance: 9, satisfaction: 2, opportunity_score: 16 },
    { id: "O-102", statement: "Minimize risk of configuration drift", importance: 8, satisfaction: 7, opportunity_score: 9 },
  ],
  source: "seed" as const,
};

const harness = vi.hoisted(() => ({
  state: {
    canvasState: { kind: "ready", data: null } as unknown as CanvasState,
    canvasCached: false,
    refreshCanvas: vi.fn(),
    requestSimulate: vi.fn(),
    openPanel: vi.fn(),
    sendMessage: vi.fn(),
    pushToast: vi.fn(),
    updateOutcome: vi.fn(),
    deleteOutcome: vi.fn(),
    saveThesis: vi.fn(),
    ask: vi.fn(),
    theses: [] as Thesis[],
    deleteThesis: vi.fn(),
    settings: { mcp_url: "http://localhost:8000/mcp" },
    focusedSubject: null as { kind: string; id: string } | null,
    focusSubject: vi.fn(),
    setPeek: vi.fn(),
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

function renderWith(outcomes: unknown[], source: "seed" | "browser" | "mcp" = "seed") {
  harness.state.canvasState = {
    kind: "ready",
    data: { ...mockCanvasData, outcomes, source },
  } as unknown as CanvasState;
}

describe("OpportunityLandscape Data Visualization", () => {
  beforeEach(() => {
    harness.state.canvasState = { kind: "ready", data: mockCanvasData } as unknown as CanvasState;
    harness.state.focusedSubject = null;
    harness.state.focusSubject.mockClear();
  });

  it("renders opportunity landscape header and mode buttons", () => {
    render(<OpportunityLandscape />);
    expect(screen.getByText("Opportunity Landscape")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Matrix" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cards" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Table" })).toBeInTheDocument();
  });

  it("filters outcomes when searching", () => {
    render(<OpportunityLandscape />);
    const searchInput = screen.getByPlaceholderText(/Search outcomes/i);
    fireEvent.change(searchInput, { target: { value: "drift" } });

    // Table or Matrix details should reflect search filter
    expect(searchInput).toHaveValue("drift");
  });

  it("switches to table view mode", () => {
    render(<OpportunityLandscape />);
    const tableBtn = screen.getByRole("button", { name: "Table" });
    fireEvent.click(tableBtn);

    expect(screen.getByText("Desired Outcome Statement")).toBeInTheDocument();
    expect(screen.getByText("Minimize time spent syncing secrets")).toBeInTheDocument();
    expect(screen.getByText("Minimize risk of configuration drift")).toBeInTheDocument();
  });

  it("hides the ID column from the table", () => {
    render(<OpportunityLandscape />);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));

    expect(screen.queryByText("ID")).toBeNull();
    expect(screen.queryByText("O-101")).toBeNull();
    expect(screen.queryByText("O-102")).toBeNull();
  });

  it("puts the outcome id on the table row title attribute", () => {
    render(<OpportunityLandscape />);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));

    const row = screen.getByRole("row", { name: /Minimize time spent syncing secrets/i });
    expect(row).toHaveAttribute("title", "O-101");
  });

  it("bounds the plot label so a long statement cannot run across the matrix", () => {
    const long = "Minimize the time to reconcile invoices across every regional ledger";
    renderWith([
      { id: "O-LONG", statement: long, importance: 9, satisfaction: 2, opportunity_score: 16 },
    ]);
    const { container } = render(<OpportunityLandscape />);
    fireEvent.mouseEnter(screen.getByRole("button", { name: /O-LONG/ }));

    const bounded = container.querySelector(".landscape-point-label__text")?.textContent ?? "";
    expect(bounded).not.toBe(long);
    expect(bounded.startsWith("Minimize the time")).toBe(true);
    expect(bounded.endsWith("…")).toBe(true);
    expect(bounded.length).toBeLessThan(long.length);
  });

  it("shows Thesis caption instead of the outcome id on thesis cards", () => {
    harness.state.theses = [
      {
        id: "T-1",
        outcome_id: "O-101",
        statement: "Test thesis",
        importance: 8,
        satisfaction: 6,
        opportunity_score: 12,
        rationale: "Test rationale",
        created_at: "2026-01-01T00:00:00Z",
      },
    ];
    render(<OpportunityLandscape />);

    expect(screen.getByText("Thesis")).toBeInTheDocument();
    harness.state.theses = [];
  });

  it("disables search and filters while the canvas loads", () => {
    harness.state.canvasState = { kind: "loading", data: null } as unknown as CanvasState;
    render(<OpportunityLandscape />);

    expect(screen.getByPlaceholderText(/Search outcomes/i)).toBeDisabled();
    expect(screen.getByLabelText(/Score band/i)).toBeDisabled();
  });

  it("selects an outcome from a keyboard-focused table row", () => {
    render(<OpportunityLandscape />);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));

    const row = screen.getByRole("row", { name: /Minimize time spent syncing secrets/i });
    row.focus();
    expect(row).toHaveFocus();

    fireEvent.keyDown(row, { key: "Enter" });

    expect(row).toHaveAttribute("aria-selected", "true");
    expect(harness.state.focusSubject).toHaveBeenCalledWith("outcome", "O-101");
  });

  it("reopens on the outcome from the previous session", () => {
    harness.state.focusedSubject = { kind: "outcome", id: "O-102" };

    render(<OpportunityLandscape />);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));

    expect(screen.getByRole("row", { name: /Minimize risk of configuration drift/i })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("toggles table selection with Space", () => {
    render(<OpportunityLandscape />);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));

    const row = screen.getByRole("row", { name: /Minimize time spent syncing secrets/i });
    fireEvent.keyDown(row, { key: " " });
    expect(row).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(row, { key: " " });
    expect(row).toHaveAttribute("aria-selected", "false");
  });
  it("offers a score band instead of the underserved checkbox", () => {
    render(<OpportunityLandscape />);
    const band = screen.getByLabelText(/Score band/i);
    expect(screen.queryByLabelText(/Show Underserved Only/i)).toBeNull();
    expect(band).toBeInTheDocument();
  });

  it("counts the sources behind each outcome from the evidence list, not a stored counter", () => {
    harness.state.canvasState = {
      kind: "ready",
      data: {
        ...mockCanvasData,
        evidence: [
          { id: "ev-1", outcome_id: "O-101", content: "One." },
          { id: "ev-2", outcome_id: "O-101", content: "Two." },
          { id: "ev-3", outcome_id: "O-102", content: "Three." },
        ],
      },
    } as unknown as CanvasState;
    render(<OpportunityLandscape />);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));

    const row = screen.getByRole("row", { name: /Minimize time spent syncing secrets/i });
    expect(row).toHaveTextContent("2");
  });
});

describe("OpportunityLandscape accessibility", () => {
  beforeEach(() => {
    harness.state.canvasState = { kind: "ready", data: mockCanvasData } as unknown as CanvasState;
  });

  it("names the matrix and summarizes it for assistive technology", () => {
    const { container } = render(<OpportunityLandscape />);

    const map = screen.getByRole("img", { name: "Opportunity map" });
    expect(map.tagName).toBe("svg");
    expect(map.querySelector("desc")?.textContent).toMatch(
      /2 outcomes plotted, 1 of them underserved, 0 not plotted because a rating is missing/,
    );
    expect(container.querySelector(".opportunity-matrix")).not.toBeNull();
  });

  it("lists the plotted outcomes as text, not only as pixels", () => {
    render(<OpportunityLandscape />);

    const list = screen.getByRole("list", { name: "Opportunities on the map" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("O-101");
    expect((items[0]).textContent).toMatch(/Minimize time spent syncing secrets/);
    expect((items[0]).textContent).toMatch(/underserved/i);
  });

  it("labels the search field", () => {
    render(<OpportunityLandscape />);

    expect(screen.getByRole("textbox", { name: /search outcomes/i })).toBeInTheDocument();
  });

  it("turns each plotted outcome into a named, selectable control", () => {
    render(<OpportunityLandscape />);

    const node = screen.getByRole("button", {
      name: /O-101.*Minimize time spent syncing secrets.*score 16.*underserved/i,
    });
    expect(node).toHaveAttribute("tabindex", "0");
    expect(node).toHaveAttribute("aria-pressed", "false");

    fireEvent.keyDown(node, { key: "Enter" });

    expect(node).toHaveAttribute("aria-pressed", "true");
  });

  it("selects an outcome with Space from the plot", () => {
    render(<OpportunityLandscape />);

    const node = screen.getByRole("button", { name: /O-102/ });
    fireEvent.keyDown(node, { key: " " });

    expect(node).toHaveAttribute("aria-pressed", "true");
  });

  it("peeks the selected outcome without shrinking the grid", () => {
    render(<OpportunityLandscape />);

    fireEvent.click(screen.getByRole("button", { name: /O-102/ }));

    expect(harness.state.setPeek).toHaveBeenCalledWith({ kind: "card", id: "O-102" });
  });

  it("moves between plotted outcomes with arrow keys using a roving tab index", () => {
    render(<OpportunityLandscape />);

    const first = screen.getByRole("button", { name: /O-101/ });
    const second = screen.getByRole("button", { name: /O-102/ });
    expect(first).toHaveAttribute("tabindex", "0");
    expect(second).toHaveAttribute("tabindex", "-1");

    act(() => first.focus());
    fireEvent.keyDown(first, { key: "ArrowRight" });

    expect(second).toHaveFocus();
    expect(second).toHaveAttribute("tabindex", "0");
    expect(first).toHaveAttribute("tabindex", "-1");

    fireEvent.keyDown(second, { key: "ArrowLeft" });

    expect(first).toHaveFocus();
  });
});

describe("OpportunityLandscape sample and method", () => {
  beforeEach(() => {
    harness.state.canvasState = {
      kind: "ready",
      data: {
        jobs: [{ id: "JOB-1", name: "Deploy Service" }],
        steps: [],
        outcomes: [
          {
            id: "O-201",
            statement: "Minimize time spent syncing secrets",
            importance: 9,
            satisfaction: 2,
            opportunity_score: 16,
            score_method: "estimate",
          },
          {
            id: "O-202",
            statement: "Minimize risk of configuration drift",
            importance: 8,
            satisfaction: 4,
            opportunity_score: 12,
            score_method: "survey",
            importance_n: 40,
            satisfaction_n: 40,
          },
          {
            id: "O-203",
            statement: "Minimize the number of manual approvals",
            importance: 7,
            satisfaction: 3,
            opportunity_score: 11,
            score_method: "survey",
            importance_n: 40,
            satisfaction_n: 12,
          },
        ],
        source: "seed" as const,
      },
    } as unknown as CanvasState;
  });

  it("shows est. for an estimate and n=40 (survey) for a survey", () => {
    render(<OpportunityLandscape />);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));

    expect(screen.getByText("est.")).toBeInTheDocument();
    expect(screen.getByText("n=40 (survey)")).toBeInTheDocument();
  });

  it("shows both counts when the dimensions differ instead of a fabricated shared n", () => {
    render(<OpportunityLandscape />);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));

    expect(screen.getByText("n=40/12 (survey)")).toBeInTheDocument();
  });
});

describe("OpportunityLandscape canvas states", () => {
  beforeEach(() => {
    harness.state.canvasCached = false;
  });

  it("shows the failure and a retry instead of the metrics when the canvas failed", () => {
    harness.state.canvasState = {
      kind: "error",
      data: null,
      error: {
        code: "mcp_unreachable",
        message: "The MCP server is unreachable.",
        suggestion: "Check that the MCP server is running, then try again.",
        retryable: true,
      },
    } as unknown as CanvasState;
    harness.state.refreshCanvas = vi.fn();

    render(<OpportunityLandscape />);

    expect(screen.getByText("The MCP server is unreachable.")).toBeInTheDocument();
    expect(screen.queryByText("Avg score")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(harness.state.refreshCanvas).toHaveBeenCalled();
  });

  it("invites the user to capture something when the canvas is empty", () => {
    harness.state.canvasState = {
      kind: "empty",
      data: { jobs: [], steps: [], outcomes: [], source: "local" },
    } as unknown as CanvasState;
    harness.state.openPanel = vi.fn();

    render(<OpportunityLandscape />);

    expect(screen.getByText("Nothing captured yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Capture an outcome" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Export brief" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: /search outcomes/i })).toBeNull();
    expect(screen.queryByText("Avg score")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Capture an outcome" }));
    expect(harness.state.openPanel).toHaveBeenCalledWith("capture");
  });

  it("counts the empty instruction once", () => {
    harness.state.canvasState = {
      kind: "empty",
      data: { jobs: [], steps: [], outcomes: [], source: "local" },
    } as unknown as CanvasState;

    render(<OpportunityLandscape />);

    expect(screen.getAllByText(/capture an outcome/i)).toHaveLength(2);
    expect(screen.queryByText("Capture an outcome to see it here.")).toBeNull();
  });

  it("shows why the seed board is standing in when the canvas says so", () => {
    harness.state.canvasState = {
      kind: "ready",
      data: { ...mockCanvasData, warnings: ["MCP endpoint unreachable"] },
    } as unknown as CanvasState;

    render(<OpportunityLandscape />);

    expect(screen.getByText(/mcp endpoint unreachable/i)).toBeInTheDocument();
  });

  it("says when the board is demo data rather than the user's work", () => {
    render(<OpportunityLandscape />);

    expect(screen.getByText(/demo data/i)).toBeInTheDocument();
    expect(screen.getByText(/nothing here comes from your research/i)).toBeInTheDocument();
  });

  it("points a demo canvas at the settings panel", () => {
    harness.state.openPanel = vi.fn();
    render(<OpportunityLandscape />);

    fireEvent.click(screen.getByRole("button", { name: /connect a data source/i }));

    expect(harness.state.openPanel).toHaveBeenCalledWith("settings");
  });

  it("shows no sample-data notice for a live canvas", () => {
    harness.state.canvasState = {
      kind: "ready",
      data: { ...mockCanvasData, source: "mcp" },
    } as unknown as CanvasState;

    render(<OpportunityLandscape />);

    expect(screen.queryByText(/demo data/i)).toBeNull();
  });

  it("draws the held data on a warm reload instead of a skeleton", () => {
    harness.state.canvasState = {
      kind: "loading",
      data: mockCanvasData,
    } as unknown as CanvasState;

    const { container } = render(<OpportunityLandscape />);

    expect(container.querySelector(".opportunity-matrix")).not.toBeNull();
    expect(container.querySelector(".skeleton")).toBeNull();
  });

  it("draws the saved copy and says when it was saved", () => {
    harness.state.canvasState = {
      kind: "loading",
      data: {
        ...mockCanvasData,
        provenance: {
          kind: "live",
          reason: "store",
          generated_at: new Date(Date.now() - 4 * 60_000).toISOString(),
          record_counts: { jobs: 1, steps: 1, outcomes: 2, evidence: 0 },
        },
      },
    } as unknown as CanvasState;
    harness.state.canvasCached = true;

    const { container } = render(<OpportunityLandscape />);

    expect(container.querySelector(".opportunity-matrix")).not.toBeNull();
    expect(container.querySelector(".skeleton")).toBeNull();
    expect(screen.getByText("Saved 4 minutes ago")).toBeInTheDocument();
  });

  it("keeps the skeleton when a genuinely empty store is still loading", () => {
    harness.state.canvasState = {
      kind: "loading",
      data: { jobs: [], steps: [], outcomes: [], source: "local" },
    } as unknown as CanvasState;

    const { container } = render(<OpportunityLandscape />);

    expect(container.querySelector(".skeleton")).not.toBeNull();
  });

  it("does not caption a saved copy that the warning strip has displaced", () => {
    harness.state.canvasState = {
      kind: "loading",
      data: {
        ...mockCanvasData,
        warnings: ["MCP endpoint unreachable"],
        provenance: {
          kind: "seed",
          reason: "mcp_unreachable",
          generated_at: new Date(Date.now() - 4 * 60_000).toISOString(),
          record_counts: { jobs: 1, steps: 1, outcomes: 2, evidence: 0 },
        },
      },
    } as unknown as CanvasState;
    harness.state.canvasCached = true;

    render(<OpportunityLandscape />);

    expect(screen.getByText(/mcp endpoint unreachable/i)).toBeInTheDocument();
    expect(screen.queryByText(/saved/i)).toBeNull();
  });
});

describe("OpportunityLandscape stored versus displayed score", () => {
  beforeEach(() => {
    harness.state.canvasState = { kind: "ready", data: mockCanvasData } as unknown as CanvasState;
    harness.state.focusedSubject = null;
  });

  // #563: the table sorts on the stored number and prints the rounded one. The lower
  // score is deliberately first in the input, so a sort that compared displayed values
  // would tie here and leave the rows in the order they arrived.
  it("ranks two outcomes that display identically by their stored scores", () => {
    renderWith([
      {
        id: "O-LOW",
        statement: "Minimize the time to export a report",
        importance: 8,
        satisfaction: 4,
        opportunity_score: 12.98,
      },
      {
        id: "O-HIGH",
        statement: "Minimize the time to sync a secret",
        importance: 9,
        satisfaction: 4,
        opportunity_score: 13.04,
      },
    ]);
    render(<OpportunityLandscape />);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));

    const body = screen.getAllByRole("row").slice(1);
    expect(body).toHaveLength(2);
    for (const row of body) {
      expect(within(row as HTMLElement).getByText("13.0")).toBeInTheDocument();
    }
    expect(body[0]).toHaveAttribute("title", "O-HIGH");
    expect(body[1]).toHaveAttribute("title", "O-LOW");
  });

  // 12.94, 12.94 and 13.0 average to 12.96, which reads "13.0". Round each score first
  // and the tile averages 12.9, 12.9 and 13.0 to 12.93, which reads "12.9" — the display
  // step would have moved the number it is only supposed to print.
  it("averages the stored scores and rounds once, at display", () => {
    renderWith(
      [12.94, 12.94, 13.0].map((score, index) => ({
        id: `O-${index}`,
        statement: `Outcome ${index}`,
        importance: 8,
        satisfaction: 4,
        opportunity_score: score,
      })),
    );
    render(<OpportunityLandscape />);

    const tile = screen.getByText("Avg score").parentElement;
    expect(tile?.textContent).toContain("13.0");
  });
});

describe("OpportunityLandscape advances column", () => {
  beforeEach(() => {
    harness.state.canvasState = { kind: "ready", data: mockCanvasData } as unknown as CanvasState;
    harness.state.focusedSubject = null;
  });

  it("shows the objective an outcome advances, in the table view", () => {
    renderWith([
      {
        id: "O-101",
        statement: "Minimize time spent syncing secrets",
        importance: 9,
        satisfaction: 2,
        opportunity_score: 16,
        trace: [{ field: "method", key: "abc123", text: "Cut release time in half" }],
      },
    ]);
    render(<OpportunityLandscape />);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));

    expect(screen.getByText(/Advances Cut release time in half \(method\)/i)).toBeInTheDocument();
  });

  it("says plainly that an unlinked outcome advances nothing yet", () => {
    render(<OpportunityLandscape />);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));

    expect(screen.getAllByText("Advances nothing yet").length).toBeGreaterThan(0);
  });

  it("keeps the frozen text of a reworded vision as drift evidence", () => {
    renderWith([
      {
        id: "O-101",
        statement: "Minimize time spent syncing secrets",
        importance: 9,
        satisfaction: 2,
        opportunity_score: 16,
        trace: [{ field: "method", key: "old-key", text: "Old objective wording" }],
      },
    ]);
    render(<OpportunityLandscape />);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));

    expect(screen.getByText(/Old objective wording \(method\)/i)).toBeInTheDocument();
    expect(screen.queryByText(/new objective/i)).toBeNull();
  });
});

describe("OpportunityLandscape motion preference", () => {
  function stubMotion(reduced: boolean) {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: reduced && query.includes("prefers-reduced-motion"),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    }));
  }

  beforeEach(() => {
    harness.state.canvasState = { kind: "ready", data: mockCanvasData } as unknown as CanvasState;
    harness.state.focusedSubject = null;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps a calm, static ring with no animation when motion is allowed", () => {
    stubMotion(false);
    const { container } = render(<OpportunityLandscape />);

    expect(container.querySelectorAll("animate")).toHaveLength(0);
    expect(container.querySelectorAll(".landscape-point__ring").length).toBeGreaterThan(0);
  });

  it("keeps the same still ring and no animation when motion is reduced", () => {
    stubMotion(true);
    const { container } = render(<OpportunityLandscape />);

    expect(container.querySelectorAll("animate")).toHaveLength(0);
    expect(container.querySelectorAll(".landscape-point__ring").length).toBeGreaterThan(0);
  });

  it("does not move the nodes when the pulse is removed", () => {
    stubMotion(false);
    const moving = render(<OpportunityLandscape />);
    const positions = Array.from(moving.container.querySelectorAll("circle"), (circle) =>
      `${circle.getAttribute("cx")},${circle.getAttribute("cy")}`,
    );
    moving.unmount();

    stubMotion(true);
    const still = render(<OpportunityLandscape />);
    const stillPositions = Array.from(still.container.querySelectorAll("circle"), (circle) =>
      `${circle.getAttribute("cx")},${circle.getAttribute("cy")}`,
    );

    expect(stillPositions).toEqual(positions);
  });
});

describe("OpportunityLandscape score rendering", () => {
  beforeEach(() => {
    harness.state.canvasState = { kind: "ready", data: mockCanvasData } as unknown as CanvasState;
    harness.state.focusedSubject = null;
  });

  // The metric tile typed "10" by hand while the boundary lived in lib/odi.ts, so
  // the copy could disagree with the rule it claims to describe.
  it("labels the underserved metric with the exported threshold", () => {
    render(<OpportunityLandscape />);

    expect(
      screen.getByText(`Underserved (>${UNDERSERVED_THRESHOLD})`),
    ).toBeInTheDocument();
  });

  it("shows the average opportunity score to one decimal", () => {
    render(<OpportunityLandscape />);

    const tile = screen.getByText("Avg score").parentElement;
    expect(tile?.textContent).toContain("12.5");
  });

  // One unscored record must not drag the headline down as if it were a zero.
  // 16 and an unrated outcome average to 16.0, not 8.0, and the caption names
  // the split so the number can be explained from the screen.
  it("averages only the stored scores and names how many scored", () => {
    renderWith([
      {
        id: "O-SCORED",
        statement: "Minimize the time to sync a secret",
        importance: 9,
        satisfaction: 2,
        opportunity_score: 12,
      },
      {
        id: "O-UNSCORED",
        statement: "Minimize the time to answer a ticket",
        importance: 5,
        satisfaction: 5,
        opportunity_score: null,
      },
    ]);
    render(<OpportunityLandscape />);

    const tile = screen.getByText("Avg score").parentElement;
    expect(tile?.textContent).toContain("12.0");
    expect(tile?.textContent).not.toContain("6.0");
    expect(screen.getByText("1 scored · 1 not scored")).toBeInTheDocument();
  });

  // With nothing scored there is no mean. The tile says so in words rather than
  // printing a fabricated 0.0, NaN, or N/A that reads as a number.
  it("says Not scored when no outcome carries a score, with no numeric delta", () => {
    renderWith([
      {
        id: "O-UNSCORED",
        statement: "Minimize the time to answer a ticket",
        importance: 5,
        satisfaction: 5,
        opportunity_score: null,
      },
    ]);
    render(<OpportunityLandscape />);

    const tile = screen.getByText("Avg score").parentElement;
    expect(within(tile as HTMLElement).getByText("Not scored")).toBeInTheDocument();
    expect(tile?.textContent).not.toContain("0.0");
    expect(tile?.textContent).not.toContain("NaN");
    expect(tile?.textContent).not.toContain("scored ·");
  });

  it("shows the scored caption the same string a screen reader reads", () => {
    render(<OpportunityLandscape />);

    expect(screen.getByText("2 scored · 0 not scored")).toBeInTheDocument();
  });

  // An outcome the sidecar never scored shows "—" and "Not scored" in the table,
  // never a fabricated "0.0" / "NORMAL".
  it("shows an unscored outcome as — and Not scored in the table rather than as a zero", () => {
    harness.state.canvasState = {
      kind: "ready",
      data: {
        ...mockCanvasData,
        outcomes: [
          {
            id: "O-108",
            statement: "Minimize unanswered support tickets",
            importance: 5,
            satisfaction: 5,
            opportunity_score: null,
          },
        ],
      },
    } as unknown as CanvasState;
    render(<OpportunityLandscape />);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));

    const row = screen.getByRole("row", { name: /minimize unanswered support tickets/i });
    // Both the Opp. Score and the Backed by columns say — for an unscored row;
    // neither invents a zero or a confidence level.
    expect(within(row).getAllByText("—")).toHaveLength(2);
    expect(within(row).getByText("Not scored")).toBeInTheDocument();
  });

  it("orders scored outcomes descending, then unscored rows last", () => {
    harness.state.canvasState = {
      kind: "ready",
      data: {
        ...mockCanvasData,
        outcomes: [
          { id: "O-UNC", statement: "Unrated outcome", importance: 5, satisfaction: 5, opportunity_score: null },
          { id: "O-LOW", statement: "Low scored outcome", importance: 4, satisfaction: 4, opportunity_score: 8 },
          { id: "O-HIGH", statement: "High scored outcome", importance: 9, satisfaction: 2, opportunity_score: 16 },
        ],
      },
    } as unknown as CanvasState;
    render(<OpportunityLandscape />);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));

    const rows = screen.getAllByRole("row").slice(1);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveAttribute("title", "O-HIGH");
    expect(rows[1]).toHaveAttribute("title", "O-LOW");
    expect(rows[2]).toHaveAttribute("title", "O-UNC");
    expect(within(rows[2]).getByText("Not scored")).toBeInTheDocument();
    expect(within(rows[0]).getByText("16.0")).toBeInTheDocument();
    expect(within(rows[0]).getByText("Underserved")).toBeInTheDocument();
  });

  it("backs each scored row with the same confidence reading the card shows", () => {
    harness.state.canvasState = {
      kind: "ready",
      data: {
        ...mockCanvasData,
        outcomes: [
          {
            id: "O-VERIFIED",
            statement: "Verified outcome",
            importance: 9,
            satisfaction: 2,
            opportunity_score: 16,
            claim_check: {
              asked: ["How often?"],
              answers: ["Every week."],
              skips: [],
              verified: true,
            },
          },
          {
            id: "O-GUESSED",
            statement: "Guessed outcome",
            importance: 8,
            satisfaction: 7,
            opportunity_score: 9,
          },
        ],
      },
    } as unknown as CanvasState;
    render(<OpportunityLandscape />);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));

    const verified = screen.getByRole("row", { name: /verified outcome/i });
    const guessed = screen.getByRole("row", { name: /guessed outcome/i });

    expect(within(verified).getByText("Verified")).toBeInTheDocument();
    // A bare number is a hypothesis, and the table says so rather than leaving
    // the column blank or letting it read like the verified row.
    expect(within(guessed).getByText("Hypothesis")).toBeInTheDocument();
  });

  // The matrix draws a point only for an outcome the store actually scored. An
  // unscored outcome used to be placed at (5,5) with a computed fallback score.
  it("plots no point for an unscored outcome", () => {
    renderWith([
      { id: "O-SCORED", statement: "Scored outcome", importance: 9, satisfaction: 2, opportunity_score: 16 },
      { id: "O-UNSCORED", statement: "Unscored outcome", importance: null, satisfaction: null, opportunity_score: null },
    ]);
    const { container } = render(<OpportunityLandscape />);

    const nodes = container.querySelectorAll(".matrix-node");
    expect(nodes).toHaveLength(1);
    expect(nodes[0]).toHaveAccessibleName(/^O-SCORED,/);
    // The summary counts the plotted points and names the remainder, so it
    // cannot claim two plotted outcomes or hide the unplotted one.
    expect(container.querySelector("#opportunity-map-desc")?.textContent).toBe(
      "1 outcomes plotted, 1 of them underserved, 1 not plotted because a rating is missing.",
    );
  });

  it("lists unscored outcomes below the matrix with a Score me action", () => {
    renderWith([
      { id: "O-SCORED", statement: "Scored outcome", importance: 9, satisfaction: 2, opportunity_score: 16 },
      { id: "O-UNSCORED", statement: "Minimize the time to answer a ticket", importance: null, satisfaction: null, opportunity_score: null },
    ]);
    render(<OpportunityLandscape />);

    const list = screen.getByRole("region", { name: "Not plotted outcomes" });
    expect(within(list).getByText("Not plotted — missing ratings (1)")).toBeInTheDocument();
    expect(within(list).getByText(/O-UNSCORED/)).toBeInTheDocument();
    expect(within(list).getByText(/Minimize the time to answer a ticket/)).toBeInTheDocument();
    expect(within(list).getByText(/missing importance and satisfaction/)).toBeInTheDocument();
    expect(within(list).getByRole("button", { name: "Score me" })).toBeInTheDocument();
  });

  it("opens the score form when Score me is pressed, without inventing a rating", () => {
    harness.state.focusSubject.mockClear();
    renderWith([
      { id: "O-SCORED", statement: "Scored outcome", importance: 9, satisfaction: 2, opportunity_score: 16 },
      { id: "O-UNSCORED", statement: "Minimize the time to answer a ticket", importance: null, satisfaction: null, opportunity_score: null },
    ]);
    render(<OpportunityLandscape />);

    fireEvent.click(screen.getByRole("button", { name: "Score me" }));

    // The scoring affordance opens for that outcome, and nothing is written:
    // opening the form is not a score.
    expect(screen.getByRole("button", { name: "Save scores" })).toBeInTheDocument();
    expect(harness.state.focusSubject).toHaveBeenCalledWith("outcome", "O-UNSCORED");
    expect(harness.state.updateOutcome).not.toHaveBeenCalled();
  });

  it("hides the not-plotted list when every outcome carries a score", () => {
    render(<OpportunityLandscape />);
    expect(screen.queryByRole("region", { name: "Not plotted outcomes" })).toBeNull();
  });

  // Step 3 of #648: each not-plotted row names which rating is missing, so a
  // reader can tell an unrated outcome from a half-rated one.
  it("names the missing rating on each not-plotted row", () => {
    renderWith([
      { id: "O-SCORED", statement: "Scored outcome", importance: 9, satisfaction: 2, opportunity_score: 16 },
      { id: "O-MISS-SAT", statement: "Half-rated outcome", importance: 8, satisfaction: null, opportunity_score: null },
      { id: "O-MISS-BOTH", importance: null, satisfaction: null, opportunity_score: null },
    ]);
    render(<OpportunityLandscape />);

    const list = screen.getByRole("region", { name: "Not plotted outcomes" });
    expect(within(list).getByText("Not plotted — missing ratings (2)")).toBeInTheDocument();
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("O-MISS-SAT");
    expect(rows[0]).toHaveTextContent("missing satisfaction");
    expect(rows[0]).not.toHaveTextContent("missing importance");
    expect(rows[1]).toHaveTextContent("O-MISS-BOTH");
    expect(rows[1]).toHaveTextContent("Outcome");
    expect(rows[1]).toHaveTextContent("missing importance and satisfaction");
  });

  // Step 5 of #648: with outcomes present but nothing plottable, say so in
  // words instead of drawing an empty chart that looks broken.
  it("explains an empty plot instead of rendering an empty chart", () => {
    renderWith([
      { id: "O-UNRATED-1", statement: "First unrated outcome", importance: null, satisfaction: 4, opportunity_score: null },
      { id: "O-UNRATED-2", statement: "Second unrated outcome", importance: 7, satisfaction: null, opportunity_score: null },
    ]);
    render(<OpportunityLandscape />);

    expect(
      screen.getByText("Nothing can be plotted until an outcome has both ratings."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: "Opportunity map" })).toBeNull();
    expect(screen.getByRole("region", { name: "Not plotted outcomes" })).toBeInTheDocument();
  });

  it("lists an outcome missing a rating even when opportunity_score is present, and falls back for blank statements", () => {
    renderWith([
      { id: "O-SCORED", statement: "Scored outcome", importance: 9, satisfaction: 2, opportunity_score: 16 },
      { id: "O-PARTIAL", statement: "   ", importance: 8, satisfaction: null, opportunity_score: 12 },
    ]);
    const { container } = render(<OpportunityLandscape />);

    expect(container.querySelectorAll(".matrix-node")).toHaveLength(1);
    expect(container.querySelector("#opportunity-map-desc")?.textContent).toBe(
      "1 outcomes plotted, 1 of them underserved, 1 not plotted because a rating is missing.",
    );
    const list = screen.getByRole("region", { name: "Not plotted outcomes" });
    expect(within(list).getByText("Not plotted — missing ratings (1)")).toBeInTheDocument();
    const rows = within(list).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("O-PARTIAL");
    expect(rows[0]).toHaveTextContent("Outcome");
    expect(rows[0]).toHaveTextContent("missing satisfaction");
  });
});

describe("OpportunityLandscape underserved boundary", () => {
  beforeEach(() => {
    harness.state.canvasState = { kind: "ready", data: mockCanvasData } as unknown as CanvasState;
    harness.state.focusedSubject = null;
  });

  function pointInPolygon(px: number, py: number, points: string): boolean {
    const verts = points.split(" ").map((pair) => {
      const [x, y] = pair.split(",").map(Number);
      return [x, y] as [number, number];
    });
    let inside = false;
    for (let i = 0, j = verts.length - 1; i < verts.length; j = i++) {
      const [xi, yi] = verts[i];
      const [xj, yj] = verts[j];
      if (yi > py !== yj > py) {
        const xIntersect = xj + ((py - yj) / (yi - yj)) * (xi - xj);
        if (px < xIntersect) {
          inside = !inside;
        }
      }
    }
    return inside;
  }

  it("renders the underserved polygon sampled from the score formula", () => {
    const { container } = render(<OpportunityLandscape />);
    const polygon = container.querySelector("polygon");
    expect(polygon).not.toBeNull();
    // Every boundary vertex sits on `importance = (10 + satisfaction) / 2`, the
    // solution of `2 × importance − satisfaction = 10` for importance, so the
    // drawn zone cannot drift from `isUnderserved(opportunityScore(...))`.
    const vertices = (polygon?.getAttribute("points") ?? "")
      .split(" ")
      .map((pair) => pair.split(",").map(Number));
    const boundary = vertices.slice(1, -1); // drop the two top-of-plot corners
    expect(boundary.length).toBe(11);
    boundary.forEach(([x, y], step) => {
      const satisfaction = (step / (boundary.length - 1)) * 10;
      expect(x).toBeCloseTo(plotX(satisfaction), 3);
      expect(y).toBeCloseTo(plotY(Math.min(underservedBoundaryImportance(satisfaction), 10)), 3);
    });
    // The fixed four-point polygon this replaced used to end at (480,40); the
    // sampled path now closes the region across the whole satisfaction domain.
    expect(polygon?.getAttribute("points")).toBe(
      "40,20 40,180 84,166 128,152 172,138 216,124 260,110 304,96 348,82 392,68 436,54 480,40 480,20",
    );
  });

  it("keeps the underserved zone label truthful", () => {
    render(<OpportunityLandscape />);
    expect(screen.getByText(`Underserved (>${UNDERSERVED_THRESHOLD})`)).toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: "Opportunity map" }).querySelector("desc")?.textContent,
    ).toMatch(/1 of them underserved/);
  });

  it("maps importance and satisfaction to plot coordinates", () => {
    expect(plotX(0)).toBeCloseTo(40);
    expect(plotY(5)).toBeCloseTo(180);
    expect(plotX(10)).toBeCloseTo(480);
    expect(plotY(10)).toBeCloseTo(40);
  });

  it("classifies boundary points consistently with isUnderserved", () => {
    const cases: [number, number, boolean][] = [
      [9, 2, true], // importance 9, satisfaction 2 -> inside / underserved
      [3, 8, false], // importance 3, satisfaction 8 -> outside / served
      [8, 6, false], // on the line, score 10 -> not underserved
    ];
    for (const [importance, satisfaction, underserved] of cases) {
      expect(isUnderserved(opportunityScore(importance, satisfaction))).toBe(underserved);
    }
    expect(opportunityScore(8, 6)).toBe(10);
    expect(isUnderserved(10)).toBe(false);
  });

  it("places (9,2) inside the shaded polygon and (3,8) outside", () => {
    const { container } = render(<OpportunityLandscape />);
    const polygon = container.querySelector("polygon")!;
    const points = polygon.getAttribute("points")!;
    expect(pointInPolygon(plotX(2), plotY(9), points)).toBe(true);
    expect(pointInPolygon(plotX(8), plotY(3), points)).toBe(false);
  });

  // The shaded region is a half-plane above `importance = (10 + satisfaction) / 2`,
  // so a pair straddling that line at one satisfaction must land on opposite
  // sides. At satisfaction 8.6 the boundary is importance 9.3.
  it("straddles the boundary at a fixed satisfaction", () => {
    const { container } = render(<OpportunityLandscape />);
    const points = container.querySelector("polygon")!.getAttribute("points")!;
    expect(pointInPolygon(plotX(8.6), plotY(9.4), points)).toBe(true);
    expect(pointInPolygon(plotX(8.6), plotY(9.2), points)).toBe(false);
    expect(isUnderservedPoint(9.4, 8.6)).toBe(true);
    expect(isUnderservedPoint(9.2, 8.6)).toBe(false);
  });

  it("offers the decision brief in the header", () => {
    harness.state.openPanel.mockClear();
    render(<OpportunityLandscape />);

    fireEvent.click(screen.getByRole("button", { name: "Export brief" }));

    expect(harness.state.openPanel).toHaveBeenCalledWith("brief");
  });

  it("offers no brief or share on an empty canvas", () => {
    harness.state.canvasState = { kind: "empty", data: null } as unknown as CanvasState;

    render(<OpportunityLandscape />);

    expect(screen.queryByRole("button", { name: "Export brief" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
    expect(screen.getByRole("button", { name: "Capture an outcome" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Capture an outcome" }));
    expect(harness.state.openPanel).toHaveBeenCalledWith("capture");
  });

  it("renders the Band and Sample columns in the table view", () => {
    harness.state.canvasState = {
      kind: "ready",
      data: {
        ...mockCanvasData,
        outcomes: [
          {
            id: "O-201",
            statement: "Minimize time spent syncing secrets",
            importance: 8,
            satisfaction: 4,
            opportunity_score: 12,
            score_method: "survey",
            importance_n: 40,
            satisfaction_n: 40,
            opportunity_low: 10.5,
            opportunity_high: 13.5,
          },
        ],
      },
    } as unknown as CanvasState;

    render(<OpportunityLandscape />);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));

    expect(screen.getByText("Band")).toBeInTheDocument();
    expect(screen.getByText("10.5–13.5")).toBeInTheDocument();
    expect(screen.getByText("n=40 (survey)")).toBeInTheDocument();
  });

  it("ranks a measured need above a thin higher point estimate", () => {
    harness.state.canvasState = {
      kind: "ready",
      data: {
        ...mockCanvasData,
        outcomes: [
          {
            id: "O-THIN",
            statement: "Minimize the risk of a thin high guess",
            importance: 9,
            satisfaction: 3,
            opportunity_score: 15,
            score_method: "estimate",
          },
          {
            id: "O-MEASURED",
            statement: "Minimize the risk of a measured need",
            importance: 8,
            satisfaction: 5,
            opportunity_score: 11,
            score_method: "survey",
            importance_n: 40,
            satisfaction_n: 40,
            opportunity_low: 10,
            opportunity_high: 12,
          },
        ],
      },
    } as unknown as CanvasState;

    render(<OpportunityLandscape />);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));

    const rows = screen.getAllByRole("row");
    // Row 0 is the header; the measured need must come before the thin guess.
    expect(rows[1]).toHaveTextContent("Minimize the risk of a measured need");
    expect(rows[2]).toHaveTextContent("Minimize the risk of a thin high guess");
  });
});

describe("OpportunityLandscape M2-14 advisory chip", () => {
  beforeEach(() => {
    harness.state.canvasState = {
      kind: "ready",
      data: {
        jobs: [{ id: "JOB-1", name: "Deploy Service" }],
        steps: [],
        outcomes: [
          {
            id: "O-MEASURED",
            statement: "Minimize time spent syncing secrets",
            importance: 9,
            satisfaction: 2,
            opportunity_score: 16,
            score_method: "survey",
            importance_n: 40,
            satisfaction_n: 40,
          },
          {
            id: "O-THIN",
            statement: "Minimize risk of configuration drift",
            importance: 8,
            satisfaction: 7,
            opportunity_score: 9,
            score_method: "survey",
            importance_n: 4,
            satisfaction_n: 4,
          },
          {
            id: "O-ESTIMATE",
            statement: "Minimize the cost of rollbacks",
            importance: 7,
            satisfaction: 3,
            opportunity_score: 11,
            score_method: "estimate",
          },
        ],
        source: "seed" as const,
      },
    } as unknown as CanvasState;
  });

  it("marks exactly the outcomes the shared advisory flags, never the estimate", () => {
    render(<OpportunityLandscape />);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));

    // The thin survey row is flagged; the measured row and the estimate are not.
    expect(screen.getByTestId("advisory-O-THIN")).toBeInTheDocument();
    expect(screen.queryByTestId("advisory-O-MEASURED")).not.toBeInTheDocument();
    expect(screen.queryByTestId("advisory-O-ESTIMATE")).not.toBeInTheDocument();
  });

  it("puts the advisory sentence in the chip's title so it is readable on hover", () => {
    render(<OpportunityLandscape />);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));

    const chip = screen.getByTestId("advisory-O-THIN");
    expect(chip.getAttribute("title")).toContain("below the advisory threshold");
    expect(chip.getAttribute("title")).toContain("4");
  });
});

describe("OpportunityPlot highlight", () => {
  const outcomes = mockCanvasData.outcomes;

  it("marks exactly the highlighted outcome and no other", () => {
    const { container } = render(
      <OpportunityPlot
        outcomes={outcomes}
        selectedOutcomeId={null}
        highlightedOutcomeId="O-101"
        onSelectOutcome={() => {}}
        onHoverOutcome={() => {}}
        activeOutcome={null}
        compact
      />,
    );

    const highlighted = container.querySelectorAll(".matrix-node--highlighted");
    expect(highlighted).toHaveLength(1);
    expect(highlighted[0]).toHaveAttribute("data-highlighted", "true");
    expect(highlighted[0]).toHaveAccessibleName(/^O-101,/);
  });

  // Step 2 of #648: out-of-range stored ratings clamp to the plot edge for
  // the SVG transform only; the text list keeps the stored numbers.
  it("clamps the transform to 0..10 while keeping stored ratings in the text list", () => {
    const { container } = render(
      <OpportunityPlot
        outcomes={[
          { id: "O-RANGE", statement: "Out of range outcome", importance: 15, satisfaction: -3, opportunity_score: 16 },
        ]}
        selectedOutcomeId={null}
        onSelectOutcome={() => {}}
        onHoverOutcome={() => {}}
        activeOutcome={null}
        compact
      />,
    );

    const node = container.querySelector(".matrix-node");
    expect(node).not.toBeNull();
    expect((node as HTMLElement).style.left).toBe(`${(plotX(0) / 500) * 100}%`);
    // jsdom serializes percentages rounded, so compare numerically.
    expect(parseFloat((node as HTMLElement).style.top)).toBeCloseTo((plotY(10) / 360) * 100, 3);
    const list = screen.getByRole("list", { name: "Opportunities on the map" });
    expect(list).toHaveTextContent("importance 15, satisfaction -3");
  });

  it("marks nothing when no outcome is highlighted", () => {
    const { container } = render(
      <OpportunityPlot
        outcomes={outcomes}
        selectedOutcomeId={null}
        onSelectOutcome={() => {}}
        onHoverOutcome={() => {}}
        activeOutcome={null}
        compact
      />,
    );

    expect(container.querySelectorAll(".matrix-node--highlighted")).toHaveLength(0);
  });
});

describe("OpportunityLandscape review fixes", () => {
  beforeEach(() => {
    harness.state.canvasState = { kind: "ready", data: mockCanvasData } as unknown as CanvasState;
    harness.state.focusedSubject = null;
    harness.state.focusSubject.mockClear();
  });

  it("preserves the Plot all choice when a search temporarily matches nothing", () => {
    const many = Array.from({ length: 201 }, (_, i) => ({
      id: `O-${i}`,
      statement: `Outcome number ${i}`,
      importance: 9,
      satisfaction: 2,
      opportunity_score: 16 - i * 0.01,
    }));
    renderWith(many, "browser");

    const { container } = render(<OpportunityLandscape />);
    expect(container.querySelectorAll(".matrix-node")).toHaveLength(200);

    fireEvent.click(screen.getByRole("button", { name: /plot all 201/i }));
    expect(container.querySelectorAll(".matrix-node")).toHaveLength(201);

    const search = screen.getByPlaceholderText(/search outcomes/i);
    fireEvent.change(search, { target: { value: "zzzz-no-match" } });
    expect(screen.getByText(/no opportunities match/i)).toBeInTheDocument();

    fireEvent.change(search, { target: { value: "" } });
    expect(container.querySelectorAll(".matrix-node")).toHaveLength(201);
  });

  it("keeps the default 200-point cap after an empty search when Plot all was not selected", () => {
    const many = Array.from({ length: 201 }, (_, i) => ({
      id: `O-${i}`,
      statement: `Outcome number ${i}`,
      importance: 9,
      satisfaction: 2,
      opportunity_score: 16 - i * 0.01,
    }));
    renderWith(many);

    const { container } = render(<OpportunityLandscape />);
    expect(container.querySelectorAll(".matrix-node")).toHaveLength(200);

    const search = screen.getByPlaceholderText(/search outcomes/i);
    fireEvent.change(search, { target: { value: "zzzz-no-match" } });
    fireEvent.change(search, { target: { value: "" } });
    expect(container.querySelectorAll(".matrix-node")).toHaveLength(200);
  });

  it("clips the grid and underserved zone without clipping endpoint markers at satisfaction 10", () => {
    renderWith([
      { id: "O-EDGE", statement: "Edge outcome", importance: 10, satisfaction: 10, opportunity_score: 10 },
    ]);

    const { container } = render(<OpportunityLandscape />);
    const dot = container.querySelector(".landscape-point__dot");
    const zone = container.querySelector(".landscape-plot__zone");
    expect(dot).not.toBeNull();
    expect(zone).not.toBeNull();
    expect(zone?.closest("[clip-path]")).not.toBeNull();
    expect(dot?.closest("[clip-path]")).toBeNull();
  });

  it("updates the detail heading to match the resolved outcome while retaining selection across filters", () => {
    renderWith([
      { id: "O-A", statement: "Alpha workflow", importance: 9, satisfaction: 2, opportunity_score: 16 },
      { id: "O-B", statement: "Beta workflow", importance: 8, satisfaction: 3, opportunity_score: 13 },
    ], "browser");

    const { container } = render(<OpportunityLandscape />);
    const eyebrow = () => container.querySelector(".landscape-detail__eyebrow")?.textContent;

    expect(eyebrow()).toBe("Top opportunity");

    fireEvent.mouseEnter(screen.getByRole("button", { name: /^O-B,/ }));
    expect(eyebrow()).toBe("Inspected outcome");
    fireEvent.mouseLeave(screen.getByRole("button", { name: /^O-B,/ }));
    expect(eyebrow()).toBe("Top opportunity");

    fireEvent.click(screen.getByRole("button", { name: /^O-A,/ }));
    expect(eyebrow()).toBe("Selected outcome");

    const search = screen.getByPlaceholderText(/search outcomes/i);
    fireEvent.change(search, { target: { value: "Beta" } });
    expect(eyebrow()).toBe("Top opportunity");
    expect(container.querySelector(".landscape-detail .card__statement")).toHaveTextContent(
      "Beta workflow",
    );

    fireEvent.change(search, { target: { value: "" } });
    expect(eyebrow()).toBe("Selected outcome");
    expect(container.querySelector(".landscape-detail .card__statement")).toHaveTextContent(
      "Alpha workflow",
    );
  });

  it("selects the point whose center was clicked even when nearby points are under 17px apart", () => {
    const onSelect = vi.fn();
    const first = {
      id: "O-NEAR-1",
      statement: "First nearby outcome",
      importance: 5,
      satisfaction: 5.0,
      opportunity_score: 5,
    };
    const second = {
      id: "O-NEAR-2",
      statement: "Second nearby outcome",
      importance: 5,
      satisfaction: 5.6,
      opportunity_score: 5,
    };
    const { container } = render(
      <OpportunityPlot
        outcomes={[first, second]}
        selectedOutcomeId={null}
        onSelectOutcome={onSelect}
        onHoverOutcome={() => {}}
        activeOutcome={null}
      />,
    );

    const plot = container.querySelector(".opportunity-matrix__plot") as HTMLElement;
    vi.spyOn(plot, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 292,
      height: (292 * 360) / 500,
      right: 292,
      bottom: (292 * 360) / 500,
      x: 0,
      y: 0,
      toJSON: () => {},
    });

    // Click at O-NEAR-1's exact center even though the click event lands on O-NEAR-2.
    const secondButton = screen.getByRole("button", { name: /^O-NEAR-2,/ });
    const centerX = (plotX(5.0) / 500) * 292;
    const centerY = (plotY(5) / 360) * ((292 * 360) / 500);
    fireEvent.click(secondButton, { detail: 1, clientX: centerX, clientY: centerY });
    expect(onSelect).toHaveBeenLastCalledWith("O-NEAR-1");

    // Keyboard activation (detail=0) always selects the focused button's own outcome.
    fireEvent.click(secondButton, { detail: 0, clientX: centerX, clientY: centerY });
    expect(onSelect).toHaveBeenLastCalledWith("O-NEAR-2");
  });

  it("exposes sample count and low-sample advisory without pointer hover in compact tables and detail cards", () => {
    renderWith([
      {
        id: "O-THIN",
        statement: "Thin survey outcome",
        importance: 9,
        satisfaction: 2,
        opportunity_score: 16,
        score_method: "survey",
        importance_n: 4,
        satisfaction_n: 4,
      },
    ]);

    const { container } = render(<OpportunityLandscape />);
    expect(screen.getByTestId("outcome-advisory")).toHaveTextContent("n<20");
    expect(screen.getByTestId("outcome-advisory")).toHaveTextContent(
      "below the advisory threshold of 20",
    );
    expect(container.querySelector(".landscape-detail")).toHaveTextContent("n=4 (survey)");

    fireEvent.click(screen.getByRole("button", { name: "Table" }));
    const compactMeta = container.querySelector(".landscape-table__compact-meta");
    expect(compactMeta).not.toBeNull();
    expect(compactMeta).toHaveTextContent("Sample: n=4 (survey)");
    expect(compactMeta).toHaveTextContent("n<20");
    expect(compactMeta).toHaveTextContent("below the advisory threshold of 20");
  });
});

describe("OpportunityLandscape score explanation trigger (#499)", () => {
  beforeEach(() => {
    // A stored canvas, not the seed board: seed rows carry no explain trigger.
    harness.state.canvasState = {
      kind: "ready",
      data: { ...mockCanvasData, source: "store" },
    } as unknown as CanvasState;
  });

  it("opens the read-only explanation from the table score cell", async () => {
    render(<OpportunityLandscape />);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));

    const trigger = screen.getByRole("button", { name: /Explain score 16/i });
    fireEvent.click(trigger);

    expect(await screen.findByText(/not a probability/i)).toBeInTheDocument();
    // The explain path is read-only (#499): no editor, no write on open.
    expect(screen.queryByRole("button", { name: "Save scores" })).toBeNull();
    expect(screen.queryByLabelText("Importance slider")).toBeNull();
    expect(harness.state.updateOutcome).not.toHaveBeenCalled();
  });

  it("keeps Enter and Space on the score cell from selecting the row while keeping row Enter selection", () => {
    render(<OpportunityLandscape />);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));

    const trigger = screen.getByRole("button", { name: /Explain score 16/i });
    const row = trigger.closest("tr");
    expect(row).not.toBeNull();

    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(row?.getAttribute("aria-selected")).not.toBe("true");

    fireEvent.keyDown(trigger, { key: " " });
    expect(row?.getAttribute("aria-selected")).not.toBe("true");

    // Pressing Enter on the row itself still selects it.
    if (row) {
      fireEvent.keyDown(row, { key: "Enter" });
      expect(row.getAttribute("aria-selected")).toBe("true");
    }
  });

  it("gives a seed row a plain score, like the card badge", () => {
    harness.state.canvasState = { kind: "ready", data: mockCanvasData } as unknown as CanvasState;
    render(<OpportunityLandscape />);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));

    expect(screen.queryByRole("button", { name: /Explain score/i })).toBeNull();
    expect(screen.getByText("16.0")).toBeInTheDocument();
  });
});

describe("OpportunityLandscape store-backed narrowing (#680)", () => {
  const searchMock = vi.mocked(searchOutcomes);
  const serverItem = {
    id: "O-900",
    statement: "Minimize the server-side statement",
    importance: 9,
    satisfaction: 2,
    opportunity_score: 16,
  };
  const facets = { stage: { Define: 2 }, theme: {}, confidence: { scored: 1, unscored: 0 } };

  function renderLive() {
    harness.state.canvasState = {
      kind: "ready",
      data: { ...mockCanvasData, source: "mcp" },
    } as unknown as CanvasState;
    return render(<OpportunityLandscape />);
  }

  beforeEach(() => {
    searchMock.mockReset();
    searchMock.mockResolvedValue({ items: [serverItem], total: 1, facets });
    harness.state.canvasState = { kind: "ready", data: mockCanvasData } as unknown as CanvasState;
    harness.state.focusedSubject = null;
  });

  it("says a demonstration board cannot be narrowed and never asks the store", async () => {
    render(<OpportunityLandscape />);
    fireEvent.change(screen.getByLabelText(/Score band/i), {
      target: { value: "underserved" },
    });

    expect(
      await screen.findByText(/demonstration board cannot be narrowed/i),
    ).toBeInTheDocument();
    expect(searchMock).not.toHaveBeenCalled();
  });

  it("issues the search text to the store and draws the server answer", async () => {
    renderLive();
    fireEvent.change(screen.getByPlaceholderText(/Search outcomes/i), {
      target: { value: "server-side" },
    });

    expect((await screen.findAllByText(/server-side statement/i)).length).toBeGreaterThan(0);
    expect(searchMock).toHaveBeenCalledWith(
      expect.objectContaining({ text: "server-side" }),
      expect.any(String),
    );
  });

  it("sends the underserved band as min_score=10", async () => {
    renderLive();
    fireEvent.change(screen.getByLabelText(/Score band/i), {
      target: { value: "underserved" },
    });

    expect((await screen.findAllByText(/server-side statement/i)).length).toBeGreaterThan(0);
    expect(searchMock).toHaveBeenCalledWith(
      expect.objectContaining({ minScore: 10 }),
      expect.any(String),
    );
  });

  it("shows the server failure panel and retries the same query", async () => {
    searchMock
      .mockRejectedValueOnce(new Error("sidecar down"))
      .mockResolvedValue({ items: [serverItem], total: 1, facets });
    renderLive();
    fireEvent.change(screen.getByPlaceholderText(/Search outcomes/i), {
      target: { value: "server-side" },
    });

    expect(await screen.findByText(/could not be completed/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));

    expect((await screen.findAllByText(/server-side statement/i)).length).toBeGreaterThan(0);
    expect(searchMock).toHaveBeenCalledTimes(2);
  });

  it("pages from the store total", async () => {
    searchMock.mockResolvedValue({ items: [serverItem], total: 120, facets });
    renderLive();
    fireEvent.change(screen.getByLabelText(/Score band/i), {
      target: { value: "underserved" },
    });

    expect(await screen.findByText(/Page 1 of 3/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Next page/i }));

    await vi.waitFor(() =>
      expect(searchMock).toHaveBeenCalledWith(
        expect.objectContaining({ offset: 50 }),
        expect.any(String),
      ),
    );
  });

  it("narrows by a stage facet supplied by the sidecar", async () => {
    renderLive();
    fireEvent.change(screen.getByLabelText(/Score band/i), {
      target: { value: "underserved" },
    });

    const facet = await screen.findByRole("button", { name: /Define \(2\)/ });
    // The stage row's All count is the stage dimension's own total (2), not the
    // confidence facet's total (1) — each facet row counts with its own filter
    // removed, so the two rows legitimately differ.
    expect(screen.getByRole("button", { name: "All (2)" })).toBeInTheDocument();
    fireEvent.click(facet);

    await vi.waitFor(() =>
      expect(searchMock).toHaveBeenCalledWith(
        expect.objectContaining({ stage: "Define" }),
        expect.any(String),
      ),
    );
  });

  it("keeps narrowing active during a warm canvas refresh without falling back to local rows", async () => {
    const unscoredServerItem = {
      id: "O-UNSCORED",
      statement: "Unscored server outcome",
      importance: null,
      satisfaction: null,
      opportunity_score: null,
    };
    searchMock.mockResolvedValue({
      items: [unscoredServerItem],
      total: 1,
      facets: { stage: {}, stage_total: 1, theme: {}, confidence: { scored: 0, unscored: 1 } },
    });

    const liveData = { ...mockCanvasData, source: "mcp" as const };
    harness.state.canvasState = { kind: "ready", data: liveData } as unknown as CanvasState;
    const { rerender } = render(<OpportunityLandscape />);

    fireEvent.change(screen.getByLabelText(/Score recorded/i), {
      target: { value: "unscored" },
    });
    expect((await screen.findAllByText(/Unscored server outcome/i)).length).toBeGreaterThan(0);

    // Warm refresh sets kind="loading" while retaining the cached canvas data.
    harness.state.canvasState = { kind: "loading", data: liveData } as unknown as CanvasState;
    rerender(<OpportunityLandscape />);

    expect(screen.getAllByText(/Unscored server outcome/i).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Minimize time spent syncing secrets/i)).toBeNull();
  });

  it("prefers the fresh search result over a stale canvas snapshot when selecting an outcome", async () => {
    const staleCanvasItem = {
      id: "O-101",
      statement: "Minimize time spent syncing secrets",
      importance: 6,
      satisfaction: 3,
      opportunity_score: 9,
    };
    const freshServerItem = {
      id: "O-101",
      statement: "Minimize time spent syncing secrets",
      importance: 9,
      satisfaction: 2,
      opportunity_score: 16,
    };
    searchMock.mockResolvedValue({ items: [freshServerItem], total: 1, facets });
    harness.state.canvasState = {
      kind: "ready",
      data: { ...mockCanvasData, outcomes: [staleCanvasItem], source: "mcp" },
    } as unknown as CanvasState;

    const { container } = render(<OpportunityLandscape />);
    fireEvent.change(screen.getByPlaceholderText(/Search outcomes/i), {
      target: { value: "syncing" },
    });

    const node = await screen.findByRole("button", { name: /^O-101,/ });
    fireEvent.click(node);

    expect(container.querySelector(".landscape-detail")).toHaveTextContent("16.0");
    expect(container.querySelector(".landscape-detail")).not.toHaveTextContent("9.0");
  });

  it("includes unstaged outcomes in the stage All button using stage_total", async () => {
    const unstagedItem = {
      id: "O-UNSTAGED",
      statement: "Unstaged outcome without step",
      importance: 9,
      satisfaction: 2,
      opportunity_score: 16,
    };
    searchMock.mockResolvedValue({
      items: [unstagedItem],
      total: 1,
      facets: {
        stage: { define: 0 },
        stage_total: 2,
        theme: {},
        confidence: { scored: 1, unscored: 0 },
      },
    });
    renderLive();
    fireEvent.change(screen.getByLabelText(/Score band/i), {
      target: { value: "underserved" },
    });

    expect(await screen.findByRole("button", { name: "All (2)" })).toBeInTheDocument();
  });

  it("refreshes the store search when refreshed canvas data arrives after a warm refresh", async () => {
    const initialData = { ...mockCanvasData, source: "mcp" as const };
    const refreshedData = {
      ...initialData,
      outcomes: [initialData.outcomes[1]],
    };
    const deletedItem = {
      id: "O-DEL",
      statement: "Outcome slated for removal",
      importance: 9,
      satisfaction: 2,
      opportunity_score: 16,
    };
    const keptItem = {
      id: "O-KEEP",
      statement: "Outcome kept after refresh",
      importance: 8,
      satisfaction: 3,
      opportunity_score: 13,
    };

    searchMock
      .mockResolvedValueOnce({ items: [deletedItem, keptItem], total: 2, facets })
      .mockResolvedValueOnce({ items: [keptItem], total: 1, facets });

    harness.state.canvasState = { kind: "ready", data: initialData } as unknown as CanvasState;
    const { rerender } = render(<OpportunityLandscape />);

    fireEvent.change(screen.getByLabelText(/Score band/i), {
      target: { value: "underserved" },
    });
    expect((await screen.findAllByText(/Outcome slated for removal/i)).length).toBeGreaterThan(0);
    expect(searchMock).toHaveBeenCalledTimes(1);

    // Warm refresh enters loading with the previous canvas reference: retain the
    // matching page and do not issue a premature extra search.
    harness.state.canvasState = { kind: "loading", data: initialData } as unknown as CanvasState;
    rerender(<OpportunityLandscape />);
    expect(screen.getAllByText(/Outcome slated for removal/i).length).toBeGreaterThan(0);
    expect(searchMock).toHaveBeenCalledTimes(1);

    // When the refresh completes with new canvas data, re-query the store.
    harness.state.canvasState = { kind: "ready", data: refreshedData } as unknown as CanvasState;
    rerender(<OpportunityLandscape />);

    await vi.waitFor(() => expect(searchMock).toHaveBeenCalledTimes(2));
    await vi.waitFor(() =>
      expect(screen.queryByText(/Outcome slated for removal/i)).toBeNull(),
    );
    expect(screen.getAllByText(/Outcome kept after refresh/i).length).toBeGreaterThan(0);
  });

  it("includes score 10 in the local 10+ score band on browser boards", () => {
    renderWith(
      [
        {
          id: "O-EXACT-10",
          statement: "Boundary score ten outcome",
          importance: 6,
          satisfaction: 2,
          opportunity_score: 10,
        },
        {
          id: "O-BELOW-10",
          statement: "Served outcome below ten",
          importance: 8,
          satisfaction: 7,
          opportunity_score: 9,
        },
      ],
      "browser",
    );

    render(<OpportunityLandscape />);
    fireEvent.click(screen.getByRole("button", { name: "Table" }));
    fireEvent.change(screen.getByLabelText(/Score band/i), {
      target: { value: "underserved" },
    });

    expect(searchMock).not.toHaveBeenCalled();
    expect(screen.getByText(/Boundary score ten outcome/i)).toBeInTheDocument();
    expect(screen.queryByText(/Served outcome below ten/i)).toBeNull();
  });

  it("applies the recorded-score filter locally on browser boards", () => {
    renderWith(
      [
        {
          id: "O-SCORED",
          statement: "Recorded ratings outcome",
          importance: 9,
          satisfaction: 2,
          opportunity_score: 16,
        },
        {
          id: "O-UNSCORED",
          statement: "Missing ratings outcome",
          importance: null,
          satisfaction: null,
          opportunity_score: null,
        },
      ],
      "browser",
    );

    render(<OpportunityLandscape />);
    fireEvent.click(screen.getByRole("button", { name: "Cards" }));
    fireEvent.change(screen.getByLabelText(/Score recorded/i), {
      target: { value: "unscored" },
    });

    expect(searchMock).not.toHaveBeenCalled();
    expect(screen.getByText(/Missing ratings outcome/i)).toBeInTheDocument();
    expect(screen.queryByText(/Recorded ratings outcome/i)).toBeNull();

    fireEvent.change(screen.getByLabelText(/Score recorded/i), {
      target: { value: "scored" },
    });
    expect(screen.getByText(/Recorded ratings outcome/i)).toBeInTheDocument();
    expect(screen.queryByText(/Missing ratings outcome/i)).toBeNull();
  });

  it("exposes stage filter pills on an unnarrowed live board before any other filter is active", async () => {
    harness.state.canvasState = {
      kind: "ready",
      data: {
        jobs: [{ id: "JOB-1", name: "Deploy Service" }],
        steps: [
          { id: "STEP-DEF", job_id: "JOB-1", name: "Define goals", order: 1, stage: "define" },
          { id: "STEP-EXE", job_id: "JOB-1", name: "Execute deploy", order: 2, stage: "execute" },
        ],
        outcomes: [
          {
            id: "O-101",
            job_id: "JOB-1",
            step_id: "STEP-DEF",
            statement: "Minimize time to define deploy criteria",
            importance: 9,
            satisfaction: 2,
            opportunity_score: 16,
          },
          {
            id: "O-102",
            job_id: "JOB-1",
            step_id: null,
            statement: "Minimize risk of configuration drift",
            importance: 8,
            satisfaction: 7,
            opportunity_score: 9,
          },
        ],
        source: "mcp",
      },
    } as unknown as CanvasState;

    render(<OpportunityLandscape />);

    expect(screen.getByRole("button", { name: "All (2)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "define (1)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "execute (0)" })).toBeInTheDocument();
    expect(searchMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "define (1)" }));

    await vi.waitFor(() =>
      expect(searchMock).toHaveBeenCalledWith(
        expect.objectContaining({ stage: "define" }),
        expect.any(String),
      ),
    );
  });

  it("shows an inline clear button while searching and returns focus to the input", () => {
    harness.state.canvasState = {
      kind: "ready",
      data: {
        jobs: [{ id: "JOB-1", name: "Deploy Service" }],
        steps: [],
        outcomes: [
          {
            id: "O-101",
            job_id: "JOB-1",
            step_id: null,
            statement: "Minimize time to diagnose rollout regressions",
            importance: 9,
            satisfaction: 2,
            opportunity_score: 16,
          },
        ],
        source: "browser",
      },
    } as unknown as CanvasState;

    render(<OpportunityLandscape />);

    const input = screen.getByLabelText("Search outcomes");
    expect(screen.queryByRole("button", { name: "Clear search" })).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: "regressions" } });
    const clearButton = screen.getByRole("button", { name: "Clear search" });
    expect(clearButton).toBeInTheDocument();

    fireEvent.click(clearButton);
    expect(input).toHaveValue("");
    expect(input).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Clear search" })).not.toBeInTheDocument();
  });
});
