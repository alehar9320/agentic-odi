import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { StudioContextValue } from "../../state/StudioContext";
import type { ChatMessage } from "../../types";
import { ConversationSearchBar } from "./ConversationSearchBar";

vi.mock("../../state/StudioContext", () => ({
  useStudio: vi.fn(),
}));

import { useStudio } from "../../state/StudioContext";

const SAMPLE_MESSAGES: ChatMessage[] = [
  { id: "m-1", parentId: null, role: "user", content: "Check secret rotation latency" },
  {
    id: "m-2",
    parentId: "m-1",
    role: "assistant",
    content: "Latency stays low when secrets cache locally",
  },
  {
    id: "m-3",
    parentId: "m-2",
    role: "assistant",
    content: "Third mention of latency across the run",
  },
];

function stubContext(messages: ChatMessage[] = SAMPLE_MESSAGES): StudioContextValue {
  return { messages } as unknown as StudioContextValue;
}

describe("ConversationSearchBar", () => {
  beforeEach(() => {
    vi.mocked(useStudio).mockReturnValue(stubContext());
    document.body.innerHTML = "";
  });

  it("finds matches, steps forward and wraps with Next/Prev and Enter/Shift+Enter, and scrolls target", () => {
    const firstEl = document.createElement("article");
    firstEl.setAttribute("data-message-id", "m-1");
    firstEl.scrollIntoView = vi.fn();
    const secondEl = document.createElement("article");
    secondEl.setAttribute("data-message-id", "m-2");
    secondEl.scrollIntoView = vi.fn();
    document.body.append(firstEl, secondEl);

    const onClose = vi.fn();
    render(<ConversationSearchBar onClose={onClose} />);

    const input = screen.getByRole("searchbox", { name: "Find in conversation" });
    fireEvent.change(input, { target: { value: "latency" } });

    expect(screen.getByText("1/3")).toBeInTheDocument();
    expect(firstEl.scrollIntoView).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Next match" }));
    expect(screen.getByText("2/3")).toBeInTheDocument();
    expect(secondEl.scrollIntoView).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByText("3/3")).toBeInTheDocument();

    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(screen.getByText("2/3")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Previous match" }));
    expect(screen.getByText("1/3")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Previous match" }));
    expect(screen.getByText("3/3")).toBeInTheDocument();
  });

  it("shows 0 when nothing matches and invokes onClose on Escape or close button", () => {
    const onClose = vi.fn();
    render(<ConversationSearchBar onClose={onClose} />);

    const input = screen.getByRole("searchbox", { name: "Find in conversation" });
    fireEvent.change(input, { target: { value: "nonexistent-needle" } });

    expect(screen.getByText("0")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next match" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Previous match" })).toBeDisabled();

    fireEvent.keyDown(input, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Close conversation search" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
