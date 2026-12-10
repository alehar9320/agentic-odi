import { describe, expect, it } from "vitest";

import type { ChatMessage } from "../types";
import { MAX_SEARCH_HITS, searchMessages, stepMatchIndex } from "./conversationSearch";

function msg(id: string, role: ChatMessage["role"], content: string): ChatMessage {
  return { id, parentId: null, role, content };
}

describe("searchMessages", () => {
  it("returns no hits for empty or whitespace queries", () => {
    const thread = [msg("m1", "user", "Check latency budget")];
    expect(searchMessages(thread, "")).toEqual([]);
    expect(searchMessages(thread, "   ")).toEqual([]);
  });

  it("finds case-insensitive matches across turns with truncated context and monotonic positions", () => {
    const padding = "alpha ".repeat(10);
    const thread: ChatMessage[] = [
      msg("m1", "user", `${padding}Measure Latency during deploy across clusters`),
      msg("m2", "assistant", "latency budgets stay under 200ms and LATENCY alerts fire early"),
    ];

    const hits = searchMessages(thread, "latency");

    expect(hits).toHaveLength(3);
    expect(hits[0].messageId).toBe("m1");
    expect(hits[0].match).toBe("Latency");
    expect(hits[0].before.startsWith("…")).toBe(true);
    expect(hits[1].messageId).toBe("m2");
    expect(hits[1].match).toBe("latency");
    expect(hits[2].messageId).toBe("m2");
    expect(hits[2].match).toBe("LATENCY");
    expect(hits[0].position).toBeLessThanOrEqual(hits[1].position);
    expect(hits[1].position).toBeLessThanOrEqual(hits[2].position);
    expect(hits.every((h) => h.position >= 0 && h.position <= 100)).toBe(true);
  });

  it("caps matches at MAX_SEARCH_HITS", () => {
    const repeated = Array.from({ length: 250 }, () => "needle").join(" ");
    const hits = searchMessages([msg("m1", "assistant", repeated)], "needle");
    expect(hits).toHaveLength(MAX_SEARCH_HITS);
  });
});

describe("stepMatchIndex", () => {
  it("returns -1 when count is zero and wraps around non-empty lists", () => {
    expect(stepMatchIndex(0, 1, 0)).toBe(-1);
    expect(stepMatchIndex(2, 1, 3)).toBe(0);
    expect(stepMatchIndex(0, -1, 3)).toBe(2);
    expect(stepMatchIndex(-1, 1, 3)).toBe(1);
  });
});
