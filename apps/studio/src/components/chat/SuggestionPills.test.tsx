import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { NOTES_PROMPT, StudioRuntimeProvider, suggestionsFor } from "../../assistant/StudioRuntime";
import type { StudioContextValue } from "../../state/StudioContext";
import { SuggestionPills } from "./composerParts";

vi.mock("../../state/StudioContext", () => ({
  useStudio: vi.fn(),
}));

import { useStudio } from "../../state/StudioContext";

const FIRST_STARTER = "Sort through customer notes";

const stubContext = (overrides: Record<string, unknown> = {}) =>
  ({
    messages: [],
    canvas: null,
    llmHealth: { healthy: true, message: "" },
    streaming: false,
    openPanel: vi.fn(),
    sendMessage: vi.fn(async () => {}),
    ...overrides,
  }) as unknown as StudioContextValue;

function renderPills() {
  return render(
    <StudioRuntimeProvider>
      <SuggestionPills />
    </StudioRuntimeProvider>,
  );
}

describe("SuggestionPills starters", () => {
  beforeEach(() => {
    vi.mocked(useStudio).mockReturnValue(stubContext());
  });

  it("sends the starter's exported prompt verbatim", () => {
    const sendMessage = vi.fn(async () => {});
    vi.mocked(useStudio).mockReturnValue(stubContext({ sendMessage }));

    renderPills();
    fireEvent.click(screen.getByRole("button", { name: new RegExp(FIRST_STARTER) }));

    // Exactly one call: the assistant-ui primitive appends the starter's own
    // prompt and the runtime hands it to sendMessage with no attachments.
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith(NOTES_PROMPT, []);
  });

  it("enqueues a starter clicked while a reply streams", () => {
    const sendMessage = vi.fn(async () => {});
    // #410: every send enters the turn queue, so mid-run suggestions stay
    // live instead of being blocked by a running thread.
    const queue = {
      items: [],
      steerItems: [],
      enqueue: vi.fn(),
      steer: vi.fn(),
      move: vi.fn(),
      edit: vi.fn(),
      remove: vi.fn(),
    };
    vi.mocked(useStudio).mockReturnValue(stubContext({ streaming: true, sendMessage, queue }));

    renderPills();
    fireEvent.click(screen.getByRole("button", { name: new RegExp(FIRST_STARTER) }));

    // The pill stays live mid-answer (#410): the follow-up is accepted into
    // the queue lane with its own prompt intact instead of the click being
    // swallowed by a disabled button.
    expect(queue.steer).toHaveBeenCalledTimes(1);
    const queued = queue.steer.mock.calls[0][0] as { content: Array<{ type: string; text: string }> };
    expect(queued.content[0].text).toBe(NOTES_PROMPT);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("renders the starters as cards in a list with data-tour", () => {
    renderPills();

    const list = screen.getByRole("list");
    expect(list).toHaveClass("composer__starters");
    expect(list).toHaveAttribute("data-tour", "starters");
    const items = Array.from(list.querySelectorAll("li"));
    expect(items).toHaveLength(3);
    for (const item of items) {
      expect(item.querySelector(".suggestion--card")).not.toBeNull();
      expect(item.querySelector(".suggestion--pill")).toBeNull();
    }
    expect(screen.queryByText("Produces")).toBeNull();
  });

  it("shows each starter's artifact preview instead of hiding it", () => {
    renderPills();

    expect(screen.getByText("Example: Key patterns · top priorities · open questions")).toBeVisible();
  });

  it("keeps the landscape opener outside the starter grid", () => {
    const openPanel = vi.fn();
    vi.mocked(useStudio).mockReturnValue(stubContext({ openPanel }));

    renderPills();

    const list = screen.getByRole("list");
    const opener = screen.getByRole("button", {
      name: /review the opportunity landscape/i,
    });
    expect(list.contains(opener)).toBe(false);
    expect(opener).toHaveAttribute("type", "button");

    fireEvent.click(opener);
    expect(openPanel).toHaveBeenCalledWith("landscape");
  });

  it("hides starter pills once a conversation has messages", () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({ messages: [{ id: "m-1", parentId: null, role: "user", content: "Hi" }] }),
    );
    renderPills();

    expect(screen.queryByRole("list")).toBeNull();
  });

  it("names each card with its title and artifact preview", () => {
    renderPills();

    const card = screen.getByRole("button", { name: new RegExp(FIRST_STARTER) });
    expect(card).toHaveAccessibleName(/Sort through customer notes/);
    expect(card).toHaveAccessibleName(/Example: Key patterns/);
  });

  it("keeps the empty-stage starter cards in order inside the list", () => {
    renderPills();

    const list = screen.getByRole("list");
    const titles = Array.from(list.querySelectorAll(".suggestion__title")).map(
      (node) => node.textContent,
    );
    expect(titles).toEqual(
      suggestionsFor({ jobCount: 0, outcomeCount: 0 }).map((suggestion) => suggestion.title),
    );
    expect(screen.getByRole("button", { name: /review the opportunity landscape/i })).not.toBe(
      null,
    );
    expect(list.contains(screen.getByRole("button", { name: /review the opportunity landscape/i }))).toBe(
      false,
    );
  });
});
