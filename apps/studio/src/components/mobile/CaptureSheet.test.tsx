import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  canvas: {
    outcomes: [
      { id: "OUT-1", statement: "Minimize the time it takes to onboard" },
      { id: "OUT-2", statement: "Minimize the cost of onboarding" },
    ],
  },
  mcpUrl: "http://mcp.test",
  supported: false,
  listen: vi.fn(),
  addEvidence: vi.fn<(payload: unknown) => Promise<{ ok: boolean }>>(async () => ({ ok: true })),
  asStudioError: (error: unknown) => ({
    code: "unknown",
    message: error instanceof Error ? error.message : "The write did not complete.",
    retryable: false,
  }),
}));

vi.mock("../../state/canvas/CanvasContext", () => ({
  useCanvasState: () => ({
    canvas: harness.canvas,
    canvasLoading: false,
    canvasCached: true,
    canvasState: { kind: "ready", data: harness.canvas },
    canvasError: null,
  }),
}));

vi.mock("../../state/StudioContext", () => ({
  useStudio: () => ({ settings: { mcp_url: harness.mcpUrl } }),
}));

vi.mock("../../api/studioApi", () => ({
  addEvidence: harness.addEvidence,
  asStudioError: harness.asStudioError,
}));

vi.mock("../../assistant/dictation", () => ({
  dictationSupported: () => harness.supported,
  createDictationAdapter: () => (harness.supported ? { listen: harness.listen } : null),
}));

import { CaptureSheet } from "./CaptureSheet";

function fakeSession() {
  const handlers: {
    speech: ((result: { transcript: string; isFinal?: boolean }) => void) | null;
    end: ((result: { transcript: string }) => void) | null;
  } = { speech: null, end: null };
  const session = {
    status: { type: "running" as const },
    stop: vi.fn(async () => {}),
    cancel: vi.fn(),
    onSpeechStart: () => () => {},
    onSpeechEnd: (callback: (result: { transcript: string }) => void) => {
      handlers.end = callback;
      return () => {};
    },
    onSpeech: (callback: (result: { transcript: string; isFinal?: boolean }) => void) => {
      handlers.speech = callback;
      return () => {};
    },
  };
  return { session, handlers };
}

afterEach(() => {
  harness.supported = false;
  harness.listen.mockReset();
  harness.addEvidence.mockClear();
});

describe("CaptureSheet", () => {
  it("offers typing where dictation is unsupported, and says so", () => {
    harness.supported = false;
    render(<CaptureSheet open onClose={() => {}} />);

    expect(screen.getByText(/Spoken capture isn’t available in this browser/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^quote$/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /record/i })).toBeNull();
  });

  it("files a typed quote unattached, with the spoken-capture source and no audio", async () => {
    harness.supported = false;
    const onClose = vi.fn();
    render(<CaptureSheet open onClose={onClose} />);

    fireEvent.change(screen.getByLabelText(/^quote$/i), {
      target: { value: "Onboarding is slow and the docs are worse" },
    });
    fireEvent.click(screen.getByRole("button", { name: /file quote/i }));

    await waitFor(() => expect(harness.addEvidence).toHaveBeenCalledTimes(1));
    const payload = harness.addEvidence.mock.calls[0][0] as Record<string, unknown>;

    expect(payload).toMatchObject({
      source_name: "spoken capture",
      content: "Onboarding is slow and the docs are worse",
      item_type: "quote",
      mcp_url: "http://mcp.test",
    });
    expect(payload.outcome_id).toBeUndefined();
    // Nothing about the recording travels with the quote.
    expect(payload).not.toHaveProperty("audio");
    expect(payload).not.toHaveProperty("blob");
    expect(payload).not.toHaveProperty("file");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("turns speech into an editable transcript and files it against an outcome", async () => {
    harness.supported = true;
    const { session, handlers } = fakeSession();
    harness.listen.mockReturnValue(session);
    render(<CaptureSheet open onClose={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: /^record$/i }));
    expect(harness.listen).toHaveBeenCalledTimes(1);

    act(() => {
      handlers.speech?.({ transcript: "The onboarding is slow", isFinal: true });
    });
    expect(screen.getByText("The onboarding is slow")).toBeInTheDocument();

    act(() => {
      handlers.end?.({ transcript: "The onboarding is slow" });
    });

    // The transcript is editable before it is filed.
    const quote = screen.getByLabelText(/^quote$/i);
    fireEvent.change(quote, { target: { value: "The onboarding is very slow" } });
    fireEvent.change(screen.getByLabelText(/attach to/i), { target: { value: "OUT-1" } });
    fireEvent.click(screen.getByRole("button", { name: /file quote/i }));

    await waitFor(() => expect(harness.addEvidence).toHaveBeenCalledTimes(1));
    const payload = harness.addEvidence.mock.calls[0][0] as Record<string, unknown>;
    expect(payload).toMatchObject({
      source_name: "spoken capture",
      content: "The onboarding is very slow",
      outcome_id: "OUT-1",
    });
  });

  it("asks before discarding a quote that has text", () => {
    harness.supported = false;
    const onClose = vi.fn();
    render(<CaptureSheet open onClose={onClose} />);

    fireEvent.change(screen.getByLabelText(/^quote$/i), { target: { value: "half a quote" } });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    expect(screen.getByText(/Discard this quote\?/i)).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /keep editing/i }));
    expect(screen.queryByText(/Discard this quote\?/i)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: /^discard$/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
