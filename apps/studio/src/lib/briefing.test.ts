import { describe, expect, it } from "vitest";

import { dismissBriefing, isBriefingDismissed, readDismissedBriefings } from "./briefing";

describe("briefing dismissal", () => {
  it("remembers a dismissed run id", () => {
    expect(isBriefingDismissed("run-1")).toBe(false);

    dismissBriefing("run-1");

    expect(isBriefingDismissed("run-1")).toBe(true);
    expect(isBriefingDismissed("run-2")).toBe(false);
  });

  it("keeps dismissal per run, so a later run still shows", () => {
    dismissBriefing("run-1");

    expect(readDismissedBriefings()).toEqual(["run-1"]);
    expect(isBriefingDismissed("run-2")).toBe(false);
  });

  it("does not double-record the same run", () => {
    dismissBriefing("run-1");
    dismissBriefing("run-1");

    expect(readDismissedBriefings()).toEqual(["run-1"]);
  });

  it("ignores a malformed stored value", () => {
    window.localStorage.setItem("agentic-odi.briefing.dismissed", "{not json");

    expect(readDismissedBriefings()).toEqual([]);
  });
});
