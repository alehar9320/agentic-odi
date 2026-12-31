/**
 * One polite live region: a burst is read one sentence at a time, and an
 * identical repeat is announced again instead of deduplicated.
 */

import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Announcer } from "./Announcer";
import { announce } from "../lib/announce";

describe("Announcer", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders one polite live region", () => {
    render(<Announcer />);
    const region = screen.getByRole("status");
    expect(region).toHaveAttribute("aria-live", "polite");
    expect(region).toHaveAttribute("aria-atomic", "true");
  });

  it("speaks a burst one sentence at a time, in order", () => {
    vi.useFakeTimers();
    render(<Announcer />);
    const region = screen.getByRole("status");

    act(() => {
      announce("Copied");
      announce("Exported");
      announce("Saved");
    });

    // One region, one sentence at a time: a burst drains in FIFO order.
    expect(region).toHaveTextContent("Copied");
    act(() => {
      vi.advanceTimersByTime(1200);
    });
    expect(region).toHaveTextContent("Exported");
    act(() => {
      vi.advanceTimersByTime(1200);
    });
    expect(region).toHaveTextContent("Saved");
    act(() => {
      vi.advanceTimersByTime(1200);
    });
    expect(region).toHaveTextContent("");
  });

  it("re-announces an identical sentence instead of deduplicating it", () => {
    vi.useFakeTimers();
    render(<Announcer />);
    const region = screen.getByRole("status");

    act(() => {
      announce("Copied");
      announce("Copied");
    });
    expect(region).toHaveTextContent("Copied");

    // The second sentence clears the region before it restores the same text,
    // so the region mutates and a reader says it again.
    act(() => {
      vi.advanceTimersByTime(1200);
    });
    expect(region).toHaveTextContent("");

    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(region).toHaveTextContent("Copied");
  });
});
