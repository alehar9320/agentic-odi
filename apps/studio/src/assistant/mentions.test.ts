import { describe, expect, it } from "vitest";

import type { CanvasData } from "../types";
import {
  MAX_MENTION_ITEMS,
  MENTION_DIRECTIVE_FORMATTER,
  toMentionItems,
} from "./mentions";

function canvasWithRecords(overrides: Partial<CanvasData> = {}): CanvasData {
  return {
    jobs: [{ id: "JOB-1", name: "Provision API credentials" }],
    steps: [{ id: "STEP-1", job_id: "JOB-1", name: "Locate token drawer" }],
    outcomes: [
      {
        id: "OUT-1",
        job_id: "JOB-1",
        statement: "Minimize time to rotate expired secrets",
        opportunity_score: 14.5,
      },
    ],
    evidence: [{ id: "EV-1", name: "Call with Acme", source_name: "Gong" }],
    source: "mcp",
    ...overrides,
  };
}

describe("toMentionItems (#426)", () => {
  it("extracts jobs, steps, outcomes, and evidence with kind, label, and hint", () => {
    const items = toMentionItems(canvasWithRecords());

    expect(items).toEqual([
      {
        id: "JOB-1",
        kind: "job",
        label: "Provision API credentials",
        hint: "Job",
      },
      {
        id: "STEP-1",
        kind: "step",
        label: "Locate token drawer",
        hint: "Step · Provision API credentials",
      },
      {
        id: "OUT-1",
        kind: "outcome",
        label: "Minimize time to rotate expired secrets",
        hint: "Outcome · Opp 14.5",
      },
      {
        id: "EV-1",
        kind: "evidence",
        label: "Call with Acme",
        hint: "Evidence · Gong",
      },
    ]);
  });

  it("orders matches by exact id, then starts-with prefix, then recency", () => {
    const canvas = canvasWithRecords({
      outcomes: [
        { id: "OUT-10", statement: "Earlier rotate flow mention" },
        { id: "OUT-2", statement: "Alpha rotate flow" },
        { id: "alpha", statement: "Exact lowercase alpha id" },
        { id: "OUT-9", statement: "Latest rotate flow" },
      ],
    });

    const alphaMatches = toMentionItems(canvas, "alpha");
    expect(alphaMatches.map((item) => item.id)).toEqual(["alpha", "OUT-2"]);

    const outMatches = toMentionItems(canvas, "rotate");
    expect(outMatches.map((item) => item.id)).toEqual(["OUT-9", "OUT-2", "OUT-10"]);
  });

  it("caps mention suggestions at MAX_MENTION_ITEMS (50)", () => {
    const jobs = Array.from({ length: 65 }, (_, index) => ({
      id: `JOB-${index + 1}`,
      name: `Job number ${index + 1}`,
    }));
    const items = toMentionItems(canvasWithRecords({ jobs, steps: [], outcomes: [], evidence: [] }));

    expect(items).toHaveLength(MAX_MENTION_ITEMS);
    expect(items[0]?.id).toBe("JOB-65");
  });

  it("serializes @<id> and parses word-boundary mentions without breaking emails", () => {
    expect(
      MENTION_DIRECTIVE_FORMATTER.serialize({
        id: "OUT-1",
        type: "outcome",
        label: "Minimize time",
      }),
    ).toBe("@OUT-1");

    expect(MENTION_DIRECTIVE_FORMATTER.parse("Contact alice@example.com about @OUT-1")).toEqual([
      { kind: "text", text: "Contact alice@example.com about " },
      { kind: "mention", type: "record", id: "OUT-1", label: "@OUT-1" },
    ]);
  });

  it("preserves colons and inner dots in record ids without swallowing trailing punctuation", () => {
    expect(MENTION_DIRECTIVE_FORMATTER.parse("Check @job:one and @v1.2.")).toEqual([
      { kind: "text", text: "Check " },
      { kind: "mention", type: "record", id: "job:one", label: "@job:one" },
      { kind: "text", text: " and " },
      { kind: "mention", type: "record", id: "v1.2", label: "@v1.2" },
      { kind: "text", text: "." },
    ]);
  });

  it("handles partial canvas objects with omitted collections safely", () => {
    expect(toMentionItems({ source: "seed" } as CanvasData)).toEqual([]);
  });
});
