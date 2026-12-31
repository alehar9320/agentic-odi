import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { COPY_CONFIRMATION_MS, useCopyConfirmation } from "./useCopyConfirmation";

describe("useCopyConfirmation", () => {
  let writeText: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
  });

  it("confirms for 1600ms and then reads Copy again", async () => {
    expect(COPY_CONFIRMATION_MS).toBe(1600);
    vi.useFakeTimers();
    const { result } = renderHook(() => useCopyConfirmation());

    await act(async () => {
      await result.current.copy("hello");
    });
    expect(writeText).toHaveBeenCalledWith("hello");
    expect(result.current.copied).toBe(true);

    act(() => {
      vi.advanceTimersByTime(COPY_CONFIRMATION_MS);
    });
    expect(result.current.copied).toBe(false);
  });

  it("re-triggers on a second copy instead of stacking timers", async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useCopyConfirmation());

    await act(async () => {
      await result.current.copy("one");
    });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    await act(async () => {
      await result.current.copy("two");
    });

    // The first timer would have fired at 1600ms; the second copy restarts it.
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(result.current.copied).toBe(true);
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(result.current.copied).toBe(false);
  });

  it("stays quiet when the clipboard refuses", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    const { result } = renderHook(() => useCopyConfirmation());

    let ok = true;
    await act(async () => {
      ok = await result.current.copy("nope");
    });
    expect(ok).toBe(false);
    expect(result.current.copied).toBe(false);
  });

  it("says a refused copy failed for the same window, then clears", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    vi.useFakeTimers();
    const { result } = renderHook(() => useCopyConfirmation());

    await act(async () => {
      await result.current.copy("nope");
    });
    expect(result.current.failed).toBe(true);
    expect(result.current.copied).toBe(false);

    act(() => {
      vi.advanceTimersByTime(COPY_CONFIRMATION_MS);
    });
    expect(result.current.failed).toBe(false);
  });

  it("clears feedback when the scope changes and ignores stale async completions", async () => {
    let resolveFirst!: () => void;
    writeText.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveFirst = resolve;
        }),
    );

    const { result, rerender } = renderHook(({ scope }: { scope: string }) => useCopyConfirmation(scope), {
      initialProps: { scope: "error-a" },
    });

    let firstPromise!: Promise<boolean>;
    act(() => {
      firstPromise = result.current.copy("error-a");
    });

    rerender({ scope: "error-b" });

    await act(async () => {
      resolveFirst();
      await firstPromise;
    });

    expect(result.current.copied).toBe(false);
    expect(result.current.failed).toBe(false);
  });
});
