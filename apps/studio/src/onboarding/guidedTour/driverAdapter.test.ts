import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDriverJsAdapter } from "./driverAdapter";
import type { GuidedTourStep } from "./types";

describe("createDriverJsAdapter", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("returns a no-op session when no step targets exist in the DOM", () => {
    const adapter = createDriverJsAdapter();
    const onComplete = vi.fn();
    const onDismiss = vi.fn();

    const session = adapter.start(
      [
        {
          id: "missing",
          target: '[data-tour="does-not-exist"]',
          title: "Missing",
          description: "Should be skipped",
        },
      ],
      { reducedMotion: false },
      { onComplete, onDismiss },
    );

    expect(session.isActive()).toBe(false);
    session.destroy();
    expect(onComplete).not.toHaveBeenCalled();
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("filters missing targets, starts driver.js on matching elements, and calls onDismiss on close", () => {
    const target = document.createElement("button");
    target.setAttribute("data-tour", "composer");
    document.body.appendChild(target);

    const steps: GuidedTourStep[] = [
      {
        id: "missing",
        target: '[data-tour="missing"]',
        title: "Missing",
        description: "Skipped",
      },
      {
        id: "composer",
        target: '[data-tour="composer"]',
        title: "Start with a sentence",
        description: "Type here",
      },
    ];

    const adapter = createDriverJsAdapter();
    const onComplete = vi.fn();
    const onDismiss = vi.fn();

    const session = adapter.start(steps, { reducedMotion: true }, { onComplete, onDismiss });
    expect(session.isActive()).toBe(true);
    expect(document.querySelector(".studio-tour-popover")).toBeInTheDocument();

    const closeBtn = document.querySelector<HTMLButtonElement>(".driver-popover-close-btn");
    expect(closeBtn).not.toBeNull();
    closeBtn?.click();

    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("calls onComplete when clicking Done on the final step", () => {
    const target = document.createElement("div");
    target.setAttribute("data-tour", "composer");
    document.body.appendChild(target);

    const adapter = createDriverJsAdapter();
    const onComplete = vi.fn();
    const onDismiss = vi.fn();

    adapter.start(
      [
        {
          id: "composer",
          target: '[data-tour="composer"]',
          title: "Start with a sentence",
          description: "Type here",
        },
      ],
      { reducedMotion: true },
      { onComplete, onDismiss },
    );

    const nextBtn = document.querySelector<HTMLButtonElement>(".driver-popover-next-btn");
    expect(nextBtn).not.toBeNull();
    nextBtn?.click();

    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onDismiss).not.toHaveBeenCalled();
  });
});
