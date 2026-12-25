import { beforeEach, describe, expect, it } from "vitest";

import { dismissBriefing, readDismissedBriefings } from "./briefing";

describe("briefing dismissal", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("remembers a dismissed run id", () => {
    expect(readDismissedBriefings()).toEqual([]);

    dismissBriefing("run-1");

    expect(readDismissedBriefings()).toEqual(["run-1"]);
  });

  it("keeps dismissal per run, so a later run still shows", () => {
    dismissBriefing("run-1");
    dismissBriefing("run-2");

    expect(readDismissedBriefings()).toEqual(["run-1", "run-2"]);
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
