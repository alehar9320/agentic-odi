// Tests for the vendored CodeHeader component: language label, clipboard copy, copied state, and empty-code guard.

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CodeHeader } from "./code-header";

describe("CodeHeader", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("renders the fence language and falls back to 'code' when empty", () => {
    const { rerender } = render(<CodeHeader language="python" code="print(1)" />);
    expect(screen.getByText("python")).toBeInTheDocument();

    rerender(<CodeHeader language="" code="plain" />);
    expect(screen.getByText("code")).toBeInTheDocument();
  });

  it("copies code to the clipboard and shows Copied confirmation temporarily", async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    render(<CodeHeader language="ts" code="const x = 1;" />);
    const button = screen.getByRole("button", { name: "Copy code" });

    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
    });

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith("const x = 1;");
    expect(screen.getByRole("button", { name: "Code copied" })).toHaveTextContent("Copied");

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByRole("button", { name: "Copy code" })).toHaveTextContent("Copy");
  });

  it("ignores clicks when code is empty", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    render(<CodeHeader language="bash" code="" />);
    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));

    expect(writeText).not.toHaveBeenCalled();
  });

  it("lets a streaming block be copied again once more code arrives", async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    const { rerender } = render(<CodeHeader language="ts" code="const x = 1" />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenLastCalledWith("const x = 1");

    rerender(<CodeHeader language="ts" code="const x = 10;" />);
    const button = screen.getByRole("button", { name: "Copy code" });
    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
    });

    expect(writeText).toHaveBeenCalledTimes(2);
    expect(writeText).toHaveBeenLastCalledWith("const x = 10;");
  });

  it("does not copy the same code twice while the confirmation is showing", async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    render(<CodeHeader language="ts" code="const y = 2;" />);
    const button = screen.getByRole("button", { name: "Copy code" });
    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Code copied" }));
      await Promise.resolve();
    });

    expect(writeText).toHaveBeenCalledTimes(1);
  });
});
