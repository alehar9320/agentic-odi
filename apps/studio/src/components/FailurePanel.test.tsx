import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { StudioError } from "../types";
import { FailurePanel } from "./FailurePanel";

const baseError: StudioError = {
  code: "sidecar_unreachable",
  message: "The Living Studio sidecar is not answering.",
  retryable: true,
};

describe("FailurePanel copy details", () => {
  let writeText: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
  });

  it("copies message, detail, and request id as plain text and confirms in place", async () => {
    render(
      <FailurePanel
        error={{
          ...baseError,
          detail: "ECONNREFUSED 127.0.0.1:8100",
          request_id: "req-42",
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Copy details" }));

    expect(writeText).toHaveBeenCalledWith(
      "The Living Studio sidecar is not answering.\nECONNREFUSED 127.0.0.1:8100\nRequest id: req-42",
    );
    expect(await screen.findByRole("button", { name: "Details copied" })).toBeInTheDocument();
  });

  it("omits the control when there is nothing more than the message", () => {
    render(<FailurePanel error={baseError} />);
    expect(screen.queryByRole("button", { name: "Copy details" })).toBeNull();
  });

  it("says the copy failed when the clipboard refuses", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    render(<FailurePanel error={{ ...baseError, detail: "ECONNREFUSED 127.0.0.1:8100" }} />);

    fireEvent.click(screen.getByRole("button", { name: "Copy details" }));

    expect(await screen.findByRole("button", { name: "Copy failed" })).toBeInTheDocument();
    expect(screen.queryByText("Copied")).toBeNull();
  });

  it("includes only the parts the error actually carries", async () => {
    render(<FailurePanel error={{ ...baseError, request_id: "req-9" }} />);

    fireEvent.click(screen.getByRole("button", { name: "Copy details" }));

    expect(writeText).toHaveBeenCalledWith(
      "The Living Studio sidecar is not answering.\nRequest id: req-9",
    );
    expect(await screen.findByRole("button", { name: "Details copied" })).toBeInTheDocument();
  });

  it("resets copy feedback immediately when the error payload changes", async () => {
    const { rerender } = render(
      <FailurePanel error={{ ...baseError, detail: "first error", request_id: "req-1" }} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Copy details" }));
    expect(await screen.findByRole("button", { name: "Details copied" })).toBeInTheDocument();

    rerender(
      <FailurePanel error={{ ...baseError, detail: "second error", request_id: "req-2" }} />,
    );

    expect(screen.getByRole("button", { name: "Copy details" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Details copied" })).toBeNull();
    expect(screen.queryByText("Copied")).toBeNull();
  });

  it("ignores a pending copy from a previous error payload after replacement", async () => {
    let resolvePending!: () => void;
    writeText.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolvePending = resolve;
        }),
    );

    const { rerender } = render(
      <FailurePanel error={{ ...baseError, detail: "first error", request_id: "req-1" }} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Copy details" }));

    rerender(
      <FailurePanel error={{ ...baseError, detail: "second error", request_id: "req-2" }} />,
    );

    resolvePending();
    await Promise.resolve();
    await Promise.resolve();

    expect(screen.getByRole("button", { name: "Copy details" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Details copied" })).toBeNull();
    expect(screen.queryByText("Copied")).toBeNull();
  });
});
