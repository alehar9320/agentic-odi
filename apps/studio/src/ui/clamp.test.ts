import { describe, expect, it } from "vitest";

import { clamp } from "./clamp";

describe("clamp", () => {
  it("keeps a value inside the bounds", () => {
    expect(clamp(2, 0, 10)).toBe(2);
  });

  it("raises a value below the minimum to the minimum", () => {
    expect(clamp(-1, 0, 10)).toBe(0);
  });

  it("lowers a value above the maximum to the maximum", () => {
    expect(clamp(11, 0, 10)).toBe(10);
  });
});
