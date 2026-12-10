import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

import { fetchBrief, saveBrief, streamChat } from "../api/studioApi";
import { resetStudioBffForTests } from "../bff";
import { ReadinessStep } from "../onboarding/steps";
import type { RawSseEvent } from "../api/sse";

describe("standalone web experience without sidecar", () => {
  beforeEach(async () => {
    await resetStudioBffForTests();
    localStorage.clear();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    delete (globalThis as Record<string, unknown>).LanguageModel;
    await resetStudioBffForTests();
  });

  it("renders ReadinessStep without sidecar-unavailable warnings", () => {
    render(
      <ReadinessStep
        status={{ sidecar: false, mcp: false, model: null }}
        modelMessage=""
        draft={{ base_url: "", model_name: "", api_key: "" }}
        onChange={() => undefined}
        onSaveAndTest={() => undefined}
        onRetry={() => undefined}
        busy={false}
        message={null}
      />,
    );

    expect(screen.getByText("Workspace storage")).toBeInTheDocument();
    expect(screen.getByText(/Ready in this browser/i)).toBeInTheDocument();
    expect(screen.queryByText(/Not reachable/i)).not.toBeInTheDocument();
  });

  it("persists workspace brief and streams browser-local LanguageModel without sidecar", async () => {
    const brief = {
      product_name: "Standalone ODI",
      target_user: "Founders",
      job_statement: "Decide which customer outcome to pursue",
      core_problem: "Scattered interview notes",
    };
    await saveBrief(brief);
    expect(await fetchBrief()).toEqual(brief);

    const destroy = vi.fn();
    (globalThis as Record<string, unknown>).LanguageModel = {
      availability: vi.fn().mockResolvedValue("available"),
      create: vi.fn().mockResolvedValue({
        promptStreaming: async function* () {
          yield "Prioritize ";
          yield "underserved outcomes.";
        },
        destroy,
      }),
    };

    const events: RawSseEvent[] = [];
    await streamChat(
      {
        messages: [{ id: "m1", parentId: null, role: "user", content: "What should we prioritize?" }],
        base_url: "",
        api_key: "",
        model: "",
        mcp_url: "http://localhost:8000/mcp",
      },
      (event) => events.push(event),
    );

    const deltas = events
      .filter((e) => e.event === "delta")
      .map((e) => (e.data as { text: string }).text)
      .join("");
    expect(deltas).toBe("Prioritize underserved outcomes.");
    expect(events.some((e) => e.event === "message")).toBe(true);
    expect(destroy).toHaveBeenCalledOnce();
  });
});
