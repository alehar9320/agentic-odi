import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  WINDOW_SIZE_STORAGE_KEY,
  MIN_WINDOW_WIDTH,
  MIN_WINDOW_HEIGHT,
  MAX_WINDOW_WIDTH,
  MAX_WINDOW_HEIGHT,
  WINDOW_RESIZE_DEBOUNCE_MS,
  clampWindowSize,
  parseStoredWindowSize,
  createDebouncedWindowSizeSaver,
} from "./windowSize";

describe("windowSize constants", () => {
  it("defines expected constants", () => {
    expect(WINDOW_SIZE_STORAGE_KEY).toBe("studio:window-size");
    expect(MIN_WINDOW_WIDTH).toBe(900);
    expect(MIN_WINDOW_HEIGHT).toBe(600);
    expect(MAX_WINDOW_WIDTH).toBe(7680);
    expect(MAX_WINDOW_HEIGHT).toBe(4320);
    expect(WINDOW_RESIZE_DEBOUNCE_MS).toBe(200);
  });
});

describe("clampWindowSize", () => {
  it("returns null for non-finite or non-positive dimensions", () => {
    expect(clampWindowSize({})).toBeNull();
    expect(clampWindowSize({ width: NaN, height: 700 })).toBeNull();
    expect(clampWindowSize({ width: 1000, height: Infinity })).toBeNull();
    expect(clampWindowSize({ width: -100, height: 700 })).toBeNull();
    expect(clampWindowSize({ width: 1000, height: 0 })).toBeNull();
    expect(clampWindowSize({ width: 1000 })).toBeNull();
    expect(clampWindowSize({ height: 700 })).toBeNull();
  });

  it("rounds and clamps dimensions within bounds", () => {
    expect(clampWindowSize({ width: 500, height: 400 })).toEqual({
      width: MIN_WINDOW_WIDTH,
      height: MIN_WINDOW_HEIGHT,
    });
    expect(clampWindowSize({ width: 9000, height: 5000 })).toEqual({
      width: MAX_WINDOW_WIDTH,
      height: MAX_WINDOW_HEIGHT,
    });
    expect(clampWindowSize({ width: 1280.6, height: 800.4 })).toEqual({
      width: 1281,
      height: 800,
    });
  });
});

describe("parseStoredWindowSize", () => {
  it("returns null for null, invalid JSON, or non-objects", () => {
    expect(parseStoredWindowSize(null)).toBeNull();
    expect(parseStoredWindowSize("not-json")).toBeNull();
    expect(parseStoredWindowSize("123")).toBeNull();
    expect(parseStoredWindowSize('"string"')).toBeNull();
    expect(parseStoredWindowSize("[]")).toBeNull();
  });

  it("parses and clamps valid stored JSON object", () => {
    expect(
      parseStoredWindowSize(JSON.stringify({ width: 1440, height: 900 }))
    ).toEqual({ width: 1440, height: 900 });
    expect(
      parseStoredWindowSize(JSON.stringify({ width: 500, height: 500 }))
    ).toEqual({ width: MIN_WINDOW_WIDTH, height: MIN_WINDOW_HEIGHT });
  });
});

describe("createDebouncedWindowSizeSaver", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("debounces saveFn calls by delayMs (default WINDOW_RESIZE_DEBOUNCE_MS)", () => {
    const saveFn = vi.fn();
    const saver = createDebouncedWindowSizeSaver(saveFn);

    saver.schedule();
    saver.schedule();
    expect(saveFn).not.toHaveBeenCalled();

    vi.advanceTimersByTime(WINDOW_RESIZE_DEBOUNCE_MS - 1);
    expect(saveFn).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(saveFn).toHaveBeenCalledTimes(1);
  });

  it("flush immediately calls saveFn and cancels pending timer", () => {
    const saveFn = vi.fn();
    const saver = createDebouncedWindowSizeSaver(saveFn, 500);

    saver.schedule();
    expect(saveFn).not.toHaveBeenCalled();

    saver.flush();
    expect(saveFn).toHaveBeenCalledTimes(1);

    // advancing time should not trigger another call
    vi.advanceTimersByTime(500);
    expect(saveFn).toHaveBeenCalledTimes(1);
  });

  it("cancel clears pending timer without calling saveFn", () => {
    const saveFn = vi.fn();
    const saver = createDebouncedWindowSizeSaver(saveFn, 500);

    saver.schedule();
    saver.cancel();

    vi.advanceTimersByTime(500);
    expect(saveFn).not.toHaveBeenCalled();
  });
});
