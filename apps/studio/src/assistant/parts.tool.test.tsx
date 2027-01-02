/**
 * What a tool call leaves behind: the failure itself, the refusal, the success.
 *
 * The error is the one moment the tool's own words matter, so these tests pin
 * that a long message survives conversion-to-render whole and stays selectable
 * and copiable, that a refusal keeps the reason the person gave, and that each
 * state is named in text rather than only in colour.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToolCallMessagePartProps } from "@assistant-ui/react";

import { ToolPart } from "./parts";

const running = { type: "running" } as const;

function props(overrides: Partial<ToolCallMessagePartProps> = {}): ToolCallMessagePartProps {
  return {
    toolName: "delete_job",
    args: {},
    argsText: "{}",
    status: { type: "complete" } as const,
    addResult: vi.fn(),
    resume: vi.fn(),
    respondToApproval: vi.fn(async () => undefined),
    ...overrides,
  } as unknown as ToolCallMessagePartProps;
}

const error = {
  code: "mcp_tool_failed",
  message: "",
  detail: null,
  suggestion: null,
  retryable: true,
  request_id: null,
};

afterEach(() => {
  delete (navigator as { clipboard?: unknown }).clipboard;
});

describe("ToolPart outcome", () => {
  it("renders a failed call's full error, selectable and copiable", async () => {
    const message = "Error: the job service did not respond. ".repeat(12) + "x".repeat(20);
    expect(message).toHaveLength(500);
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

    const { container } = render(
      <ToolPart
        {...props({
          toolName: "get_jobs",
          isError: true,
          result: {
            status: "error",
            isError: true,
            error: { ...error, message },
            durationMs: 2500,
          },
        })}
      />,
    );

    const block = container.querySelector(".tool-error");
    expect(block).not.toBeNull();
    expect(block?.getAttribute("aria-label")).toBe("get jobs failed");

    const pre = container.querySelector("pre");
    // The whole message, not a preview and not a truncation of its own.
    expect(pre?.textContent).toBe(message);
    expect(pre?.textContent).toHaveLength(500);

    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    expect(writeText).toHaveBeenCalledWith(message);

    // No retry control in this slice.
    expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();
    // Where a person would look for one, the copy says when it arrives.
    expect(screen.getByText(/retry arrives with #82/i)).toBeInTheDocument();
  });

  it("names a refusal and keeps the reason the person gave", () => {
    const reason =
      "The user said: this deletes the wrong account. Do not retry it without being asked.";
    const { container } = render(
      <ToolPart
        {...props({
          toolName: "delete_job",
          result: {
            status: "declined",
            preview: `The user declined to run delete_job, so nothing was changed. ${reason}`,
          },
        })}
      />,
    );

    expect(screen.getByText(/Declined/)).toBeInTheDocument();
    const preview = container.querySelector(".tool-trace__preview--full");
    expect(preview?.textContent).toContain(reason);
    // Where a person would look for retry, the copy says when it arrives.
    expect(screen.getByText(/retry arrives with #82/i)).toBeInTheDocument();
  });

  it("names a successful call", () => {
    render(
      <ToolPart
        {...props({
          toolName: "list_jobs",
          result: { status: "ok", preview: "3 jobs" },
        })}
      />,
    );

    expect(screen.getByText(/Succeeded/)).toBeInTheDocument();
    expect(screen.getByText("3 jobs")).toBeInTheDocument();

    // The hue is the second signal; the words are the first. A failure and a
    // success differ by class and by what they say, so dropping either one
    // fails here.
    render(
      <ToolPart
        {...props({ toolName: "list_jobs", isError: true, result: { status: "error", preview: "boom" } })}
      />,
    );
    const [okRow, failedRow] = Array.from(document.querySelectorAll(".tool-trace"));
    expect(failedRow?.className).not.toBe(okRow?.className);
    expect(failedRow?.textContent).toContain("Failed");
    expect(okRow?.textContent).toContain("Succeeded");
  });

  it("labels a failure even when no message survived", () => {
    render(<ToolPart {...props({ toolName: "get_jobs", isError: true, result: { status: "error" } })} />);

    expect(screen.getByText(/Failed/)).toBeInTheDocument();
  });

  it("labels a running call", () => {
    render(<ToolPart {...props({ toolName: "get_jobs", status: running })} />);

    expect(screen.getByText(/Working/)).toBeInTheDocument();
  });

  it("moves focus to the error block when an allowed call fails", async () => {
    const respondToApproval = vi.fn(async () => undefined);
    const { rerender } = render(
      <ToolPart
        {...props({ approval: { id: "apv_1", prompt: "Allow?" }, respondToApproval })}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Allow" }));

    // The gate is spent and the result replaces it, exactly as the runtime
    // does it: the error arrives on the same part the card was rendered for.
    const failed = { status: "error", error: { ...error, message: "the job service did not respond" } };
    rerender(
      <ToolPart
        {...props({
          approval: { id: "apv_1", prompt: "Allow?", approved: true },
          result: failed,
          isError: true,
        })}
      />,
    );

    const block = screen.getByRole("group", { name: "delete job failed" });
    await waitFor(() => expect(document.activeElement).toBe(block));
  });
});
