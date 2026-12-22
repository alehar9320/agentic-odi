import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  CanvasData,
  Evidence,
  Job,
  Observation,
  Outcome,
  Segment,
  Step,
} from "../../types";

/**
 * The map promises a number; the lens below it renders rows. This suite renders
 * both, from the same store, and asserts the two agree — so a count that drifts
 * from its panel fails here instead of in front of a person.
 *
 * The fixtures are deliberately adversarial. Each case is the shape that made
 * the old rail lie: outcomes with notes but no evidence records, a second job
 * whose steps the job map never shows, notes the memory lens drops.
 */

const studio = vi.hoisted(() => ({
  canvas: null as CanvasData | null,
  canvasState: { kind: "ready", data: null } as unknown,
  memory: [] as Observation[],
  memoryLoading: false,
  messages: [] as { id: string; role: string; content: string }[],
  segments: [] as Segment[],
  segmentsError: null as unknown,
  signals: [] as unknown[],
  unreadSignalCount: 0,
  theses: [] as unknown[],
  strategy: null as unknown,
  settings: {} as Record<string, unknown>,
  activePanel: null as string | null,
  openPanel: vi.fn(),
  closePanel: vi.fn(),
  pushToast: vi.fn(),
  refreshCanvas: vi.fn(),
  refreshSegments: vi.fn(),
  refreshSignals: vi.fn(),
  updateObservation: vi.fn(),
  updateStep: vi.fn(),
  updateOutcome: vi.fn(),
  deleteThesis: vi.fn(),
  focusSubject: vi.fn(),
  focusSignalSubject: vi.fn(),
  markSignalAsRead: vi.fn(),
  dismissSignal: vi.fn(),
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

vi.mock("../../state/StudioContext", () => ({ useStudio: () => studio }));

import { WorkbenchRail } from "./WorkbenchRail";
import { findPanel } from "./panels";

function outcome(id: string, scored = true): Outcome {
  return {
    id,
    statement: `Opportunity ${id}`,
    importance: scored ? 8 : null,
    satisfaction: scored ? 2 : null,
    // The matrix plots the stored score; an unscored outcome is listed under
    // "Not scored" in the same lens rather than invented onto the plot.
    opportunity_score: scored ? 6 : null,
    evidence: "a quote",
  };
}

function evidenceRecords(count: number): Evidence[] {
  return Array.from({ length: count }, (_unused, index) => ({
    id: `E-${index}`,
    name: `Quote ${index}`,
    content: `A customer said ${index}`,
    item_type: "quote",
  }));
}

/** The number the map prints for a destination, exactly as a person reads it. */
function mapCount(id: string): number {
  const chip = screen
    .getByRole("navigation", { name: "Your work" })
    .querySelector<HTMLElement>(`[data-panel="${id}"]`);
  return Number(chip?.querySelector(".rail__count")?.textContent ?? "NaN");
}

function panelRows(container: HTMLElement, selector: string): number {
  return container.querySelectorAll(`[data-testid="panel"] ${selector}`).length;
}

describe("the map counts what the lens shows", () => {
  beforeEach(() => {
    studio.canvas = null;
    studio.memory = [];
    studio.segments = [];
    studio.canvasState = { kind: "ready", data: null };
  });

  const CASES: {
    id: string;
    rows: string;
    given: () => void;
  }[] = [
    {
      id: "records",
      rows: ".records__row-button",
      given: () => {
        studio.canvas = {
          jobs: [{ id: "J-1", name: "Ship" }],
          steps: [{ id: "S-1", job_id: "J-1", name: "Plan" }],
          outcomes: [outcome("O-1"), outcome("O-2")],
          evidence: evidenceRecords(1),
          source: "mcp",
        };
      },
    },
    {
      id: "landscape",
      rows: ".matrix-node",
      given: () => {
        // Every outcome is scored, so every one is a node on the plot.
        studio.canvas = {
          jobs: [],
          steps: [],
          outcomes: [outcome("O-1"), outcome("O-2"), outcome("O-3")],
          source: "mcp",
        };
      },
    },
    {
      id: "jobmap",
      rows: ".step-row",
      given: () => {
        // The map opens on the first job: J-2's step is in the store and not on
        // screen, so it must not be in the number.
        studio.canvas = {
          jobs: [{ id: "J-1", name: "Ship" }, { id: "J-2", name: "Run" }] as Job[],
          steps: [
            { id: "S-1", job_id: "J-1", name: "Plan" },
            { id: "S-2", job_id: "J-1", name: "Build" },
            { id: "S-3", job_id: "J-2", name: "Watch" },
          ] as Step[],
          outcomes: [],
          source: "mcp",
        };
      },
    },
    {
      id: "segments",
      rows: ".ui-card--segment",
      given: () => {
        studio.segments = [
          { id: "SEG-1", name: "Releasers", people: "3 teams", job_statement: "Ship safely", outcome_ids: [], rationale: "r", confidence: 0.8, created_at: "2026-10-01T00:00:00+00:00" },
          { id: "SEG-2", name: "Night ops", people: "9 engineers", job_statement: "Ship safely", outcome_ids: [], rationale: "r", confidence: 0.6, created_at: "2026-10-01T00:00:00+00:00" },
        ] as Segment[];
      },
    },
    {
      id: "evidence",
      rows: "li.evidence",
      given: () => {
        // The case that started this: three outcomes carry a note, twelve
        // records were captured. The chip promised 3 and the lens showed 12.
        studio.canvas = {
          jobs: [],
          steps: [],
          outcomes: [outcome("O-1"), outcome("O-2"), outcome("O-3")],
          evidence: evidenceRecords(12),
          source: "mcp",
        };
      },
    },
    {
      id: "memory",
      rows: "li.memory-item",
      given: () => {
        studio.memory = [
          { id: "M-1", kind: "preference", text: "Owns activation.", data: {}, status: "confirmed", confidence: 0.9, source_turn: 3, created_at: "2026-10-01T00:00:00+00:00", updated_at: "2026-10-01T00:00:00+00:00" },
          { id: "M-2", kind: "preference", text: "Prefers short updates.", data: {}, status: "suggested", confidence: 0.5, source_turn: null, created_at: "2026-10-01T00:00:00+00:00", updated_at: "2026-10-01T00:00:00+00:00" },
          { id: "M-3", kind: "preference", text: "Retired note.", data: {}, status: "dismissed", confidence: 0.2, source_turn: null, created_at: "2026-10-01T00:00:00+00:00", updated_at: "2026-10-01T00:00:00+00:00" },
        ] as Observation[];
      },
    },
  ];

  for (const testCase of CASES) {
    it(`${testCase.id}: one number, that many rows`, async () => {
      testCase.given();
      studio.canvasState = { kind: "ready", data: studio.canvas };

      const { container } = render(
        <>
          <WorkbenchRail />
          <div data-testid="panel">{findPanel(testCase.id as never).render()}</div>
        </>,
      );

      await waitFor(
        () => {
          expect(panelRows(container, testCase.rows)).toBeGreaterThan(0);
        },
        { timeout: 5000 },
      );
      const rows = panelRows(container, testCase.rows);
      expect({ destination: testCase.id, shown: mapCount(testCase.id), rows }).toEqual({
        destination: testCase.id,
        shown: rows,
        rows,
      });
    });
  }
});
