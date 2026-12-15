import { afterEach, describe, expect, it } from "vitest";

import { announce, resetAnnouncer } from "./announce";

afterEach(() => {
  document.body.innerHTML = "";
  resetAnnouncer();
});

describe("announce", () => {
  it("creates one polite live region and reuses it", () => {
    announce("Saved.");
    announce("Saved again.");

    const regions = document.querySelectorAll("#studio-announcer");
    expect(regions).toHaveLength(1);
    expect(regions[0].getAttribute("aria-live")).toBe("polite");
    expect(regions[0].getAttribute("aria-atomic")).toBe("true");
    expect(regions[0].textContent).toBe("Saved again.");
  });

  it("does nothing for an empty message", () => {
    announce(null);
    expect(document.querySelector("#studio-announcer")).toBeNull();
  });
});
