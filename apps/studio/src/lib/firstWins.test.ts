import { describe, it, expect, beforeEach } from "vitest";
import {
  FIRST_WINS_STORAGE_KEY,
  FIRST_WINS_VERSION,
  acknowledgeFirst,
  loadSeen,
} from "./firstWins";

describe("firstWins", () => {
  let store: Record<string, string>;

  beforeEach(() => {
    store = {};
  });

  const storage = () => ({
    getItem: (k: string) => (k in store ? store[k] : null),
    setItem: (k: string, v: string) => {
      store[k] = v;
    },
  });

  it("acknowledges a first win once", () => {
    const s = storage();
    expect(acknowledgeFirst("firstScoredOutcome", s)).toContain("First outcome scored");
    expect(acknowledgeFirst("firstScoredOutcome", s)).toBeNull();
  });

  it("persists seen set versioned", () => {
    const s = storage();
    acknowledgeFirst("firstCustomerWords", s);
    const seen = loadSeen(s);
    expect(seen.firstCustomerWords).toBe(true);
    expect(JSON.parse(store[FIRST_WINS_STORAGE_KEY]).version).toBe(FIRST_WINS_VERSION);
  });

  it("treats malformed storage as first run", () => {
    store[FIRST_WINS_STORAGE_KEY] = "{bad";
    const s = storage();
    expect(loadSeen(s).firstBriefSaved).toBe(false);
    expect(acknowledgeFirst("firstBriefSaved", s)).not.toBeNull();
  });

  it("returns null storage safely", () => {
    expect(acknowledgeFirst("firstCompleteMap", null)).not.toBeNull();
    expect(() => acknowledgeFirst("firstCompleteMap", null)).not.toThrow();
  });
});