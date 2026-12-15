import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GuidedTourProvider, useGuidedTour } from "./GuidedTourProvider";
import { GUIDED_TOUR_STORAGE_KEY } from "./storage";
import type { TourAdapter, TourAdapterCallbacks } from "./types";

function makeFakeAdapter() {
  let lastCallbacks: TourAdapterCallbacks | null = null;
  let active = false;
  const destroy = vi.fn(() => {
    active = false;
  });
  const start = vi.fn((_steps, _options, callbacks: TourAdapterCallbacks) => {
    lastCallbacks = callbacks;
    active = true;
    return {
      destroy,
      isActive: () => active,
    };
  });
  const adapter: TourAdapter = { start };
  return {
    adapter,
    start,
    destroy,
    triggerComplete: () => {
      active = false;
      lastCallbacks?.onComplete();
    },
    triggerDismiss: () => {
      active = false;
      lastCallbacks?.onDismiss();
    },
  };
}

function Probe() {
  const { enabled, active, startGuidedTour, dismissGuidedTour } = useGuidedTour();
  return (
    <div>
      <span data-testid="enabled">{String(enabled)}</span>
      <span data-testid="active">{String(active)}</span>
      <button type="button" onClick={startGuidedTour}>
        Start
      </button>
      <button type="button" onClick={dismissGuidedTour}>
        Dismiss
      </button>
    </div>
  );
}

describe("GuidedTourProvider", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("auto-starts once after delay on a fresh visit and persists completion", () => {
    const fake = makeFakeAdapter();
    render(
      <GuidedTourProvider enabled autoStart delayMs={200} adapter={fake.adapter}>
        <Probe />
      </GuidedTourProvider>,
    );

    expect(fake.start).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(fake.start).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("active")).toHaveTextContent("true");

    act(() => {
      fake.triggerComplete();
    });
    expect(window.localStorage.getItem(GUIDED_TOUR_STORAGE_KEY)).toBe("completed");
    expect(screen.getByTestId("active")).toHaveTextContent("false");
  });

  it("does not auto-start when already dismissed or completed", () => {
    window.localStorage.setItem(GUIDED_TOUR_STORAGE_KEY, "dismissed");
    const fake = makeFakeAdapter();
    render(
      <GuidedTourProvider enabled autoStart delayMs={100} adapter={fake.adapter}>
        <Probe />
      </GuidedTourProvider>,
    );

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(fake.start).not.toHaveBeenCalled();

    // Manual replay still works even after dismissal.
    act(() => {
      screen.getByRole("button", { name: "Start" }).click();
    });
    expect(fake.start).toHaveBeenCalledTimes(1);
  });

  it("does not auto-start when blocked by a modal or when autoStart is false", () => {
    const fake = makeFakeAdapter();
    render(
      <GuidedTourProvider enabled autoStart blocked delayMs={100} adapter={fake.adapter}>
        <Probe />
      </GuidedTourProvider>,
    );

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(fake.start).not.toHaveBeenCalled();
  });

  it("handles localStorage errors gracefully without crashing", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("QuotaExceeded");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceeded");
    });

    const fake = makeFakeAdapter();
    render(
      <GuidedTourProvider enabled autoStart delayMs={50} adapter={fake.adapter}>
        <Probe />
      </GuidedTourProvider>,
    );

    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(fake.start).toHaveBeenCalledTimes(1);
    act(() => {
      fake.triggerDismiss();
    });
    expect(screen.getByTestId("active")).toHaveTextContent("false");
  });
});
