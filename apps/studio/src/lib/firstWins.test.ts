import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

import {
  detectFirstWin,
  FIRST_WIN_LINES,
  FIRST_WINS_STORAGE_KEY,
  FIRST_WINS_VERSION,
  readSeenFirsts,
  useFirstWinNote,
  type FirstWinEvent,
  type FirstWinStorage,
  writeSeenFirsts,
} from "./firstWins";
import type { CanvasData, Evidence } from "../types";

const toasts = vi.hoisted(() => [] as string[]);
vi.mock("../state/notices/NoticesContext", () => ({
  useNoticesActions: () => ({
    pushToast: (_kind: string, line: string) => {
      toasts.push(line);
    },
  }),
}));

const STAGE_IDS = ["define", "locate", "prepare", "confirm", "execute", "monitor", "modify", "conclude"];

function job(id: string): CanvasData["jobs"][number] {
  return { id } as CanvasData["jobs"][number];
}

function step(
  jobId: string,
  stage: string,
  id = `S-${stage}`,
): CanvasData["steps"][number] {
  return { id, job_id: jobId, stage } as CanvasData["steps"][number];
}

function outcome(opts: {
  id?: string;
  opportunity_score?: number | null;
}): CanvasData["outcomes"][number] {
  return {
    id: opts.id ?? "O-1",
    opportunity_score: opts.opportunity_score ?? null,
  } as CanvasData["outcomes"][number];
}

function evidence(opts: { id?: string; content?: string }): Evidence {
  return {
    id: opts.id ?? "E-1",
    content: opts.content ?? "The customer said it takes too long.",
  } as Evidence;
}

function canvas(overrides: {
  jobs?: CanvasData["jobs"];
  steps?: CanvasData["steps"];
  outcomes?: CanvasData["outcomes"];
  evidence?: CanvasData["evidence"];
  source?: CanvasData["source"];
} = {}): CanvasData {
  return {
    jobs: overrides.jobs ?? [],
    steps: overrides.steps ?? [],
    outcomes: overrides.outcomes ?? [],
    evidence: overrides.evidence,
    source: overrides.source ?? "browser",
  } as CanvasData;
}

function completeMapCanvas(): CanvasData {
  return canvas({
    jobs: [job("J-1")],
    steps: STAGE_IDS.map((stage, index) => step("J-1", stage, `STEP-${index}`)),
  });
}

const event = (overrides: Partial<FirstWinEvent> = {}): FirstWinEvent => ({
  briefSavedCount: 0,
  previousBriefSavedCount: 0,
  ...overrides,
});

describe("detectFirstWin", () => {
  it("stays quiet when nothing changed", () => {
    const previous = canvas({
      jobs: [job("J-1")],
      outcomes: [outcome({ opportunity_score: 12 })],
    });
    expect(detectFirstWin(previous, previous, event())).toBeNull();
  });

  it("reports the first scored outcome once", () => {
    const previous = canvas({ outcomes: [outcome({ opportunity_score: null })] });
    const next = canvas({ outcomes: [outcome({ opportunity_score: 12 })] });
    expect(detectFirstWin(previous, next, event())?.id).toBe("first-score");
  });

  it("does not count an unscored outcome as scored", () => {
    const previous = canvas({ outcomes: [] });
    const next = canvas({ outcomes: [outcome({ opportunity_score: null })] });
    expect(detectFirstWin(previous, next, event())).toBeNull();
  });

  it("ignores starter outcomes", () => {
    const previous = canvas({ outcomes: [] });
    const next = canvas({ outcomes: [outcome({ id: "SAMPLE-O-1", opportunity_score: 12 })] });
    expect(detectFirstWin(previous, next, event())).toBeNull();
  });

  it("reports the first real evidence once", () => {
    const previous = canvas({ evidence: [] });
    const next = canvas({ evidence: [evidence({ id: "E-1" })] });
    expect(detectFirstWin(previous, next, event())?.id).toBe("first-evidence");
  });

  it("ignores sample evidence", () => {
    const previous = canvas({ evidence: [] });
    const next = canvas({ evidence: [evidence({ id: "SAMPLE-E-1", content: "x" })] });
    expect(detectFirstWin(previous, next, event())).toBeNull();
  });

  it("ignores evidence with no content", () => {
    const previous = canvas({ evidence: [] });
    const next = canvas({ evidence: [evidence({ id: "E-1", content: "" })] });
    expect(detectFirstWin(previous, next, event())).toBeNull();
  });

  it("reports the first complete job map once", () => {
    const previous = canvas({
      jobs: [job("J-1")],
      steps: [step("J-1", "define"), step("J-1", "locate")],
    });
    const next = completeMapCanvas();
    expect(detectFirstWin(previous, next, event())?.id).toBe("first-map");
  });

  it("does not report an incomplete map", () => {
    const previous = canvas({ jobs: [job("J-1")], steps: [] });
    const next = canvas({
      jobs: [job("J-1")],
      steps: STAGE_IDS.slice(0, 7).map((stage, index) => step("J-1", stage, `STEP-${index}`)),
    });
    expect(detectFirstWin(previous, next, event())).toBeNull();
  });

  it("ignores starter steps for map completion", () => {
    const previous = canvas({ jobs: [job("J-1")], steps: [] });
    const next = canvas({
      jobs: [job("J-1")],
      steps: STAGE_IDS.map((stage, index) => step("J-1", stage, `SAMPLE-STEP-${index}`)),
    });
    expect(detectFirstWin(previous, next, event())).toBeNull();
  });

  it("reports the first brief once on the 0 -> 1 transition", () => {
    const previous = canvas();
    const next = canvas();
    expect(
      detectFirstWin(previous, next, event({ briefSavedCount: 1, previousBriefSavedCount: 0 }))?.id,
    ).toBe("first-brief");
  });

  it("does not replay the brief when the count only grows", () => {
    const previous = canvas();
    const next = canvas();
    expect(
      detectFirstWin(previous, next, event({ briefSavedCount: 2, previousBriefSavedCount: 1 })),
    ).toBeNull();
  });

  it("picks map over score over evidence when several land at once", () => {
    const previous = canvas({ jobs: [job("J-1")], outcomes: [], evidence: [] });
    const next = canvas({
      jobs: [job("J-1")],
      steps: STAGE_IDS.map((stage, index) => step("J-1", stage, `STEP-${index}`)),
      outcomes: [outcome({ opportunity_score: 12 })],
      evidence: [evidence({ id: "E-1" })],
    });
    expect(detectFirstWin(previous, next, event())?.id).toBe("first-map");
  });

  it("picks score over evidence when both land at once", () => {
    const previous = canvas({ outcomes: [], evidence: [] });
    const next = canvas({
      outcomes: [outcome({ opportunity_score: 12 })],
      evidence: [evidence({ id: "E-1" })],
    });
    expect(detectFirstWin(previous, next, event())?.id).toBe("first-score");
  });

  it("returns null when the canvas is empty", () => {
    expect(detectFirstWin(null, canvas(), event())).toBeNull();
    expect(detectFirstWin(canvas(), null, event())).toBeNull();
  });

  it("carries a factual line for each win", () => {
    const previous = canvas({ outcomes: [] });
    const next = canvas({ outcomes: [outcome({ opportunity_score: 12 })] });
    const win = detectFirstWin(previous, next, event());
    expect(win?.id).toBe("first-score");
    expect(win?.line).toBe("First outcome scored. The loop is started.");
  });
});

function memoryStorage(): FirstWinStorage & { value: string | null } {
  const holder = {
    value: null as string | null,
    getItem: () => holder.value,
    setItem: (_key: string, value: string) => {
      holder.value = value;
    },
  };
  return holder;
}

describe("seen-firsts storage", () => {
  it("round-trips known ids", () => {
    const storage = memoryStorage();
    writeSeenFirsts(["first-score", "first-map"], storage);
    expect(readSeenFirsts(storage)).toEqual(["first-score", "first-map"]);
    expect(storage.value).toContain(String(FIRST_WINS_VERSION));
  });

  it("ignores malformed records", () => {
    const storage = memoryStorage();
    storage.value = "not json";
    expect(readSeenFirsts(storage)).toEqual([]);

    storage.value = JSON.stringify({ version: FIRST_WINS_VERSION, ids: ["nonsense", 3] });
    expect(readSeenFirsts(storage)).toEqual([]);
  });

  it("ignores a stale version", () => {
    const storage = memoryStorage();
    storage.value = JSON.stringify({ version: FIRST_WINS_VERSION - 1, ids: ["first-score"] });
    expect(readSeenFirsts(storage)).toEqual([]);
  });

  it("treats missing storage as an empty seen set", () => {
    expect(readSeenFirsts(null)).toEqual([]);
    expect(FIRST_WINS_STORAGE_KEY).toBe("studio.firsts");
  });

  it("does not throw when storage is denied", () => {
    expect(() => readSeenFirsts(null)).not.toThrow();
    expect(() => writeSeenFirsts(["first-score"], null)).not.toThrow();
  });
});

describe("useFirstWinNote", () => {
  beforeEach(() => {
    toasts.length = 0;
    window.localStorage.clear();
  });

  const emptyCanvas = () => canvas();
  const scoredCanvas = () =>
    canvas({ jobs: [job("J-1")], outcomes: [outcome({ opportunity_score: 12 })] });

  it("stays quiet for work that was already on screen when the shell mounted", () => {
    renderHook(({ next }: { next: CanvasData }) => useFirstWinNote(next, 0), {
      initialProps: { next: scoredCanvas() },
    });

    expect(toasts).toEqual([]);
  });

  it("acknowledges a win that lands while the person is here", () => {
    const { rerender } = renderHook(
      ({ next }: { next: CanvasData }) => useFirstWinNote(next, 0),
      { initialProps: { next: emptyCanvas() } },
    );

    rerender({ next: scoredCanvas() });

    expect(toasts).toEqual([FIRST_WIN_LINES["first-score"]]);
  });

  it("does not acknowledge a win this workspace already saw", () => {
    writeSeenFirsts(["first-score"]);
    const { rerender } = renderHook(
      ({ next }: { next: CanvasData }) => useFirstWinNote(next, 0),
      { initialProps: { next: emptyCanvas() } },
    );

    rerender({ next: scoredCanvas() });

    expect(toasts).toEqual([]);
  });
});
