import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { StudioBff } from "../bff/index";
import { drainOutbox } from "../bff/outbox";
import { MemoryLocalStore } from "../bff/store/memoryStore";
import type { OutboxRecord } from "../bff/store/types";
import type { Outcome } from "../types";
import { useCaptureQueue } from "./useCaptureQueue";
import { StudioApiError } from "../api/studioApi";

let activeBff: StudioBff;
let activeStore: MemoryLocalStore;

vi.mock("../bff/index", async () => {
  const actual = await vi.importActual<typeof import("../bff/index")>("../bff/index");
  return {
    ...actual,
    getStudioBff: vi.fn(() => Promise.resolve(activeBff)),
  };
});

const sendQueuedCapture = vi.fn<(record: OutboxRecord, mcpUrl: string) => Promise<Outcome>>();

vi.mock("../api/studioApi", async () => {
  const actual = await vi.importActual<typeof import("../api/studioApi")>("../api/studioApi");
  return {
    ...actual,
    sendQueuedCapture: (record: OutboxRecord, mcpUrl: string) => sendQueuedCapture(record, mcpUrl),
  };
});

function outcome(overrides: Partial<Outcome> = {}): Outcome {
  return {
    id: "srv-out-1",
    job_id: "JOB-1",
    statement: "Minimize the time it takes to ship",
    importance: 8,
    satisfaction: 3,
    opportunity_score: 13,
    ...overrides,
  };
}

const original = Object.getOwnPropertyDescriptor(window.navigator, "onLine");

function setOnLine(value: boolean) {
  Object.defineProperty(window.navigator, "onLine", { value, configurable: true });
}

async function seedPendingCapture(statement = "Minimize the time it takes to ship") {
  const job = await activeBff.data.createJob({ name: "Ship a service" });
  return activeBff.queueCapture({
    job_id: job.id,
    statement,
    importance: 8,
    satisfaction: 3,
  });
}

beforeEach(() => {
  setOnLine(true);
  activeStore = new MemoryLocalStore();
  activeBff = new StudioBff(activeStore);
  sendQueuedCapture.mockReset().mockResolvedValue(outcome());
});

afterEach(() => {
  if (original) {
    Object.defineProperty(window.navigator, "onLine", original);
  }
  vi.unstubAllGlobals();
});

describe("useCaptureQueue", () => {
  it("reads the waiting captures on mount while offline", async () => {
    setOnLine(false);
    await seedPendingCapture();
    const { result } = renderHook(() => useCaptureQueue("http://mcp/mcp"));

    await waitFor(() => expect(result.current.waiting).toBe(1));
    expect(result.current.queued).toHaveLength(1);
    expect(sendQueuedCapture).not.toHaveBeenCalled();
  });

  it("replays what is still waiting on load and preserves the server outcome id", async () => {
    const queued = await seedPendingCapture();
    sendQueuedCapture.mockResolvedValue(outcome({ id: "srv-outcome-42" }));

    const { result } = renderHook(() => useCaptureQueue("http://mcp/mcp"));

    await waitFor(() => expect(sendQueuedCapture).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.waiting).toBe(0));
    const stored = await activeStore.getOutbox(queued.id!);
    expect(stored).toMatchObject({ state: "acknowledged", server_id: "srv-outcome-42" });
  });

  it("surfaces refused captures so they are not silently dropped", async () => {
    setOnLine(false);
    const queued = await seedPendingCapture();
    await activeBff.failQueuedCapture(queued.id!, "Validation failed");
    const { result } = renderHook(() => useCaptureQueue("http://mcp/mcp"));

    await waitFor(() => expect(result.current.failed).toHaveLength(1));
    expect(result.current.failed[0].id).toBe(queued.id);
  });

  it("replays the queue when the browser comes back online", async () => {
    setOnLine(false);
    await seedPendingCapture();
    const { result } = renderHook(() => useCaptureQueue("http://mcp/mcp"));
    await waitFor(() => expect(result.current.waiting).toBe(1));
    expect(sendQueuedCapture).not.toHaveBeenCalled();

    act(() => {
      setOnLine(true);
      window.dispatchEvent(new Event("online"));
    });

    await waitFor(() => expect(sendQueuedCapture).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.waiting).toBe(0));
  });

  it("keeps repeated transport failures pending across more than five attempts", async () => {
    setOnLine(false);
    const queued = await seedPendingCapture();
    sendQueuedCapture.mockRejectedValue(new TypeError("Failed to fetch"));

    const { result } = renderHook(() => useCaptureQueue("http://mcp/mcp"));
    await waitFor(() => expect(result.current.waiting).toBe(1));

    for (let i = 0; i < 6; i += 1) {
      let sent = -1;
      await act(async () => {
        sent = await result.current.replay();
      });
      expect(sent).toBe(0);
    }

    const stored = await activeStore.getOutbox(queued.id!);
    expect(stored).toMatchObject({ state: "pending", attempts: 6 });
    expect(result.current.waiting).toBe(1);
    expect(result.current.failed).toHaveLength(0);
  });

  it("keeps retryable sidecar errors (502) pending instead of marking failed", async () => {
    setOnLine(false);
    const queued = await seedPendingCapture();
    sendQueuedCapture.mockRejectedValue(
      new StudioApiError(
        { code: "mcp_unreachable", message: "MCP unavailable.", retryable: true },
        502,
        true,
      ),
    );

    const { result } = renderHook(() => useCaptureQueue("http://mcp/mcp"));
    await waitFor(() => expect(result.current.waiting).toBe(1));
    await act(async () => {
      expect(await result.current.replay()).toBe(0);
    });

    const stored = await activeStore.getOutbox(queued.id!);
    expect(stored).toMatchObject({ state: "pending" });
    expect(result.current.failed).toHaveLength(0);
  });

  it("marks a non-retryable refused capture failed rather than retrying it forever", async () => {
    setOnLine(false);
    const queued = await seedPendingCapture();
    sendQueuedCapture.mockRejectedValue(
      new StudioApiError({ code: "validation", message: "Refused.", retryable: false }, 422, true),
    );

    const { result } = renderHook(() => useCaptureQueue("http://mcp/mcp"));
    await waitFor(() => expect(result.current.waiting).toBe(1));
    await act(async () => {
      await result.current.replay();
    });

    const stored = await activeStore.getOutbox(queued.id!);
    expect(stored).toMatchObject({ state: "failed", last_error: "Refused." });
    expect(result.current.failed).toHaveLength(1);
  });

  it("refreshes capture status when background outbox sync acknowledges a capture", async () => {
    setOnLine(false);
    await seedPendingCapture();
    const { result } = renderHook(() => useCaptureQueue("http://mcp/mcp"));
    await waitFor(() => expect(result.current.waiting).toBe(1));

    await act(async () => {
      await drainOutbox({
        store: activeStore,
        send: async () => ({ serverId: "srv-bg-1" }),
      });
    });

    await waitFor(() => expect(result.current.waiting).toBe(0));
  });

  it("drops a queued capture and refreshes the count", async () => {
    setOnLine(false);
    const queued = await seedPendingCapture();
    const { result } = renderHook(() => useCaptureQueue("http://mcp/mcp"));
    await waitFor(() => expect(result.current.waiting).toBe(1));

    await act(async () => {
      await result.current.discard(queued.id!);
    });

    expect(result.current.waiting).toBe(0);
    expect(await activeStore.getOutbox(queued.id!)).toBeUndefined();
  });
});
