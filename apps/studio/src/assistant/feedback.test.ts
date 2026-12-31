import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadMessage } from "@assistant-ui/react";

const recordFeedback = vi.hoisted(() => vi.fn());

vi.mock("../api/studioApi", () => ({ recordFeedback }));

import { createFeedbackAdapter } from "./feedback";

const message = { id: "m-1" } as ThreadMessage;

const saved = {
  id: "f-1",
  conversation_id: "c-1",
  message_id: "m-1",
  type: "positive" as const,
  comment: null,
  created_at: "2026-01-01T00:00:00Z",
};

beforeEach(() => {
  recordFeedback.mockReset();
});

describe("createFeedbackAdapter", () => {
  it("sends the next verdict for a reply only after the previous one settles", async () => {
    const order: string[] = [];
    let releaseFirst!: () => void;
    recordFeedback
      .mockImplementationOnce(async () => {
        order.push("start-1");
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
        order.push("end-1");
        return saved;
      })
      .mockImplementationOnce(async () => {
        order.push("start-2");
        return { ...saved, type: "negative" as const };
      });

    const adapter = createFeedbackAdapter({ conversationId: () => "c-1" });
    adapter.submit({ message, type: "positive" });
    adapter.submit({ message, type: "negative" });

    await vi.waitFor(() => expect(order).toEqual(["start-1"]));
    releaseFirst();
    await vi.waitFor(() => expect(order).toEqual(["start-1", "end-1", "start-2"]));
    expect(recordFeedback).toHaveBeenNthCalledWith(1, {
      conversation_id: "c-1",
      message_id: "m-1",
      type: "positive",
      comment: null,
    });
    expect(recordFeedback).toHaveBeenNthCalledWith(2, {
      conversation_id: "c-1",
      message_id: "m-1",
      type: "negative",
      comment: null,
    });
  });

  it("reports a refused write once and still sends the next verdict", async () => {
    const onError = vi.fn();
    recordFeedback
      .mockRejectedValueOnce(new Error("denied"))
      .mockResolvedValueOnce({ ...saved, type: "negative" as const });

    const adapter = createFeedbackAdapter({ conversationId: () => "c-1", onError });
    adapter.submit({ message, type: "positive" });
    adapter.submit({ message, type: "negative" });

    await vi.waitFor(() => expect(recordFeedback).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    expect(onError).toHaveBeenCalledWith("The rating could not be saved on this device.");
  });

  it("does not write when there is no conversation yet", async () => {
    const adapter = createFeedbackAdapter({ conversationId: () => null });
    adapter.submit({ message, type: "positive" });
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(recordFeedback).not.toHaveBeenCalled();
  });
});
