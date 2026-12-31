import { afterEach, describe, expect, it, vi } from "vitest";

import { announce, resetAnnouncer, subscribeToAnnouncements } from "./announce";

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
  resetAnnouncer();
});

describe("announce", () => {
  it("hands a sentence to the subscribed region", () => {
    const heard = vi.fn();
    subscribeToAnnouncements(heard);
    announce("Copied");
    expect(heard).toHaveBeenCalledWith("Copied");
  });

  it("trims and ignores an empty sentence", () => {
    const heard = vi.fn();
    subscribeToAnnouncements(heard);
    announce("   ");
    announce(null);
    announce("  Saved  ");
    expect(heard).toHaveBeenCalledTimes(1);
    expect(heard).toHaveBeenCalledWith("Saved");
  });

  it("stops delivering to a subscriber after cleanup", () => {
    const heard = vi.fn();
    const unsubscribe = subscribeToAnnouncements(heard);
    unsubscribe();
    announce("too late");
    expect(heard).not.toHaveBeenCalled();
  });

  it("does not let a stale cleanup disconnect the current region", () => {
    const first = vi.fn();
    const second = vi.fn();
    const unsubscribeFirst = subscribeToAnnouncements(first);
    subscribeToAnnouncements(second);
    unsubscribeFirst();
    announce("still heard");
    expect(second).toHaveBeenCalledWith("still heard");
    expect(first).not.toHaveBeenCalled();
  });

  it("clears synchronously and restores the message on a later task when no subscriber is mounted", () => {
    vi.useFakeTimers();

    announce("Saved.");
    const regions = document.querySelectorAll("#studio-announcer");
    expect(regions).toHaveLength(1);
    expect(regions[0].getAttribute("aria-live")).toBe("polite");
    expect(regions[0].getAttribute("aria-atomic")).toBe("true");
    expect(regions[0].textContent).toBe("");

    vi.runAllTimers();
    expect(regions[0].textContent).toBe("Saved.");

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

  it("does nothing for an empty message without a subscriber", () => {
    announce(null);
    expect(document.querySelector("#studio-announcer")).toBeNull();
  });
});
