import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Outcome } from "../types";
import { useCaptureQueue } from "./useCaptureQueue";

const bff = {
  listQueuedCaptures: vi.fn<() => Promise<Outcome[]>>(),
  listFailedCaptures: vi.fn<() => Promise<Outcome[]>>(),
  discardQueuedCapture: vi.fn<(id: string) => Promise<void>>(),
};

vi.mock("../bff/index", () => ({
  getStudioBff: vi.fn(() => Promise.resolve(bff)),
}));

function outcome(overrides: Partial<Outcome> = {}): Outcome {
  return {
    id: "cap-1",
    job_id: "JOB-1",
    statement: "Minimize the time it takes to ship",
    importance: 8,
    satisfaction: 3,
    opportunity_score: 13,
    ...overrides,
  };
}

beforeEach(() => {
  bff.listQueuedCaptures.mockReset().mockResolvedValue([]);
  bff.listFailedCaptures.mockReset().mockResolvedValue([]);
  bff.discardQueuedCapture.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("useCaptureQueue", () => {
  it("reads the waiting captures on mount", async () => {
    bff.listQueuedCaptures.mockResolvedValue([outcome()]);
    const { result } = renderHook(() => useCaptureQueue());

    await waitFor(() => expect(result.current.waiting).toBe(1));
    expect(result.current.queued).toHaveLength(1);
  });

  it("surfaces refused captures so they are not silently dropped", async () => {
    bff.listFailedCaptures.mockResolvedValue([outcome({ id: "cap-refused" })]);
    const { result } = renderHook(() => useCaptureQueue());

    await waitFor(() => expect(result.current.failed).toHaveLength(1));
    expect(result.current.failed[0].id).toBe("cap-refused");
  });

  it("refreshes the count when the browser comes back online", async () => {
    bff.listQueuedCaptures.mockResolvedValue([outcome()]);
    const { result } = renderHook(() => useCaptureQueue());
    await waitFor(() => expect(result.current.waiting).toBe(1));

    bff.listQueuedCaptures.mockResolvedValue([]);
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });

    await waitFor(() => expect(result.current.waiting).toBe(0));
  });

  it("drops a queued capture and refreshes the count", async () => {
    bff.listQueuedCaptures.mockResolvedValue([outcome()]);
    const { result } = renderHook(() => useCaptureQueue());
    await waitFor(() => expect(result.current.waiting).toBe(1));

    bff.listQueuedCaptures.mockResolvedValue([]);
    await act(async () => {
      await result.current.discard("cap-1");
    });

    expect(bff.discardQueuedCapture).toHaveBeenCalledWith("cap-1");
    expect(result.current.waiting).toBe(0);
  });
});
