import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { NOTES_PROMPT, StudioRuntimeProvider } from "../../assistant/StudioRuntime";
import type { StudioContextValue } from "../../state/StudioContext";
import { SuggestionPills } from "./composerParts";

vi.mock("../../state/StudioContext", () => ({
  useStudio: vi.fn(),
}));

import { useStudio } from "../../state/StudioContext";

const FIRST_STARTER = "Turn 40 interview notes into one bet";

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

  it("renders the starters as cards in a list, not pills", () => {
    renderPills();

    const list = screen.getByRole("list");
    expect(list).toHaveClass("composer__starters");
    expect(document.querySelector(".composer__pills")).toBeNull();
    expect(list.querySelectorAll("li")).toHaveLength(3);
  });

  it("keeps the landscape action outside the card list", () => {
    renderPills();

    const list = screen.getByRole("list");
    const landscape = screen.getByRole("button", { name: "Where to focus" });
    expect(list.contains(landscape)).toBe(false);
  });

  it("names each card with its title and artifact line, not the title alone", () => {
    renderPills();

    const card = screen.getByRole("button", { name: new RegExp(FIRST_STARTER) });
    expect(card).toHaveAccessibleName(/Turn 40 interview notes into one bet/);
    expect(card).toHaveAccessibleName(/One outcome · its score · the evidence still missing/);
    expect(card.querySelector("button, a")).toBeNull();
  });

  it("labels the artifact preview as an example of what comes back", () => {
    renderPills();

    const card = screen.getByRole("button", { name: new RegExp(FIRST_STARTER) });
    expect(within(card).getByText("Produces")).toBeInTheDocument();
    expect(card).toHaveAccessibleName(/Example: One outcome/);
  });
});
