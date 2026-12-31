import { afterEach, describe, expect, it, vi } from "vitest";

import { announce, resetAnnouncer } from "./announce";

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
  resetAnnouncer();
});

describe("announce", () => {
  it("clears synchronously and restores the message on a later task", () => {
    vi.useFakeTimers();

    announce("Saved.");
    const regions = document.querySelectorAll("#studio-announcer");
    expect(regions).toHaveLength(1);
    expect(regions[0].getAttribute("aria-live")).toBe("polite");
    expect(regions[0].getAttribute("aria-atomic")).toBe("true");
    expect(regions[0].textContent).toBe("");

    vi.runAllTimers();
    expect(regions[0].textContent).toBe("Saved.");

    // Repeating the same sentence clears first so assistive tech sees a change.
    announce("Saved.");
    expect(regions[0].textContent).toBe("");

    vi.runAllTimers();
    expect(regions[0].textContent).toBe("Saved.");
  });

  it("cancels a stale pending announcement when a newer one arrives", () => {
    vi.useFakeTimers();

    announce("First.");
    announce("Second.");
    const region = document.querySelector("#studio-announcer");
    expect(region?.textContent).toBe("");

    vi.runAllTimers();
    expect(region?.textContent).toBe("Second.");
  });

  it("cancels pending announcements on resetAnnouncer", () => {
    vi.useFakeTimers();

    announce("Pending.");
    const region = document.querySelector("#studio-announcer");
    expect(region?.textContent).toBe("");

    resetAnnouncer();
    vi.runAllTimers();
    expect(region?.textContent).toBe("");
  });

  it("does nothing for an empty message", () => {
    announce(null);
    expect(document.querySelector("#studio-announcer")).toBeNull();
  });
});
