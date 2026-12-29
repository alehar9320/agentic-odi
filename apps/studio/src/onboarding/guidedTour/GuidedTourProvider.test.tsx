import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GuidedTourProvider, useGuidedTour } from "./GuidedTourProvider";
import { GUIDED_TOUR_STORAGE_KEY } from "./storage";
import type { TourAdapter, TourAdapterCallbacks } from "./types";

function makeFakeAdapter({ withPopover = false }: { withPopover?: boolean } = {}) {
  let lastCallbacks: TourAdapterCallbacks | null = null;
  let active = false;
  let popover: HTMLElement | null = null;
  let closeButton: HTMLButtonElement | null = null;
  let nextButton: HTMLButtonElement | null = null;

  const destroy = vi.fn(() => {
    active = false;
    popover?.remove();
    popover = null;
  });

  const start = vi.fn((_steps, _options, callbacks: TourAdapterCallbacks) => {
    lastCallbacks = callbacks;
    active = true;
    if (withPopover) {
      popover = document.createElement("div");
      popover.className = "driver-popover";
      popover.tabIndex = -1;
      closeButton = document.createElement("button");
      closeButton.textContent = "Close";
      nextButton = document.createElement("button");
      nextButton.textContent = "Next";
      popover.append(closeButton, nextButton);
      document.body.append(popover);
    }
    return { destroy, isActive: () => active };
  });

  const adapter: TourAdapter = { start };
  return {
    adapter,
    start,
    destroy,
    getPopover: () => popover,
    getCloseButton: () => closeButton,
    getNextButton: () => nextButton,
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
    window.localStorage.clear();
    // jsdom has no layout, so every element reports zero client rects.
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue({
      length: 1,
    } as unknown as DOMRectList);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("never starts on its own, even after a long delay", () => {
    vi.useFakeTimers();
    const fake = makeFakeAdapter();
    render(
      <GuidedTourProvider enabled adapter={fake.adapter}>
        <Probe />
      </GuidedTourProvider>,
    );

    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(fake.start).not.toHaveBeenCalled();
    expect(screen.getByTestId("active")).toHaveTextContent("false");
    expect(document.querySelector(".driver-popover")).toBeNull();
  });

  it("starts only when asked, and Dismiss closes it and persists dismissal", () => {
    const fake = makeFakeAdapter({ withPopover: true });
    render(
      <GuidedTourProvider enabled adapter={fake.adapter}>
        <Probe />
      </GuidedTourProvider>,
    );

    act(() => {
      screen.getByRole("button", { name: "Start" }).click();
    });
    expect(fake.start).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".driver-popover")).toBeInTheDocument();

    act(() => {
      screen.getByRole("button", { name: "Dismiss" }).click();
    });
    expect(document.querySelector(".driver-popover")).toBeNull();
    expect(window.localStorage.getItem(GUIDED_TOUR_STORAGE_KEY)).toBe("dismissed");
    expect(screen.getByTestId("active")).toHaveTextContent("false");
  });

  it("moves focus into the popover and keeps Tab and Shift+Tab inside it", async () => {
    const fake = makeFakeAdapter({ withPopover: true });
    render(
      <GuidedTourProvider enabled adapter={fake.adapter}>
        <Probe />
      </GuidedTourProvider>,
    );

    act(() => {
      screen.getByRole("button", { name: "Start" }).click();
    });

    await waitFor(() => {
      expect(fake.getPopover()?.contains(document.activeElement)).toBe(true);
    });
    const close = fake.getCloseButton();
    const next = fake.getNextButton();
    expect(close).not.toBeNull();
    expect(next).not.toBeNull();

    close?.focus();
    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(next);

    next?.focus();
    fireEvent.keyDown(window, { key: "Tab" });
    expect(document.activeElement).toBe(close);
  });

  it("Escape closes the tour, persists dismissal, and returns focus to the opener", async () => {
    const opener = document.createElement("button");
    opener.textContent = "Opener";
    document.body.append(opener);
    opener.focus();

    const fake = makeFakeAdapter({ withPopover: true });
    render(
      <GuidedTourProvider enabled adapter={fake.adapter}>
        <Probe />
      </GuidedTourProvider>,
    );

    act(() => {
      screen.getByRole("button", { name: "Start" }).click();
    });
    await waitFor(() => {
      expect(fake.getPopover()?.contains(document.activeElement)).toBe(true);
    });

    const event = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    window.dispatchEvent(event);

    expect(fake.getPopover()).toBeNull();
    expect(window.localStorage.getItem(GUIDED_TOUR_STORAGE_KEY)).toBe("dismissed");
    expect(document.activeElement).toBe(opener);
  });
});
