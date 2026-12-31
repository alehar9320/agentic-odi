import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAui } from "@assistant-ui/react";

import { createAttachmentAdapter } from "../../assistant/attachments";
import { StudioRuntimeProvider } from "../../assistant/StudioRuntime";
import { formatClockTime } from "../../lib/relativeTime";
import type { ChatMessage } from "../../types";
import { catalogManifest } from "../../ui/catalog";
import { parseUiSpec, type UiNode } from "../../ui/protocol";
import { Conversation } from "./Conversation";

const harness = vi.hoisted(() => ({
  state: {
    messages: [] as unknown[],
    streaming: false,
    thinkingPhase: null as string | null,
    toolActivity: [] as unknown[],
    offlineReplyFor: null as string | null,
    openPanel: vi.fn<(panel: string) => void>(),
    openDetail: vi.fn<(panel: string, subject?: { kind: string; id: string }) => void>(),
    canvasState: { kind: "ready", data: null } as unknown,
    canvas: null,
    displayName: "",
    regenerateFrom: vi.fn(),
    editFrom: vi.fn(),
    switchBranch: vi.fn(),
    respondToApproval: vi.fn(),
    stopStreaming: vi.fn(),
    sendMessage: vi.fn<(text: string) => Promise<void>>(),
    dismissFailedTurn: vi.fn<(messageId: string | null) => void>(),
    resumeTurn: vi.fn<(messageId: string | null) => Promise<void>>(),
    capabilities: [] as { id: string; status: string }[],
  },
}));

vi.mock("../../state/StudioContext", () => ({
  useStudio: () => harness.state,
}));

// The canvas slice hooks (#1089) read the same mocked studio, so a component
// that migrated to `useCanvasState` sees the canvas its test already sets up.
vi.mock("../../state/canvas/CanvasContext", async () => {
  const { useStudio } = await import("../../state/StudioContext");
  const useCanvasState = () => {
    const studio = useStudio() as unknown as Record<string, unknown>;
    const canvasState = studio.canvasState as { data?: unknown } | undefined;
    const canvas = studio.canvas ?? canvasState?.data ?? null;
    return {
      canvas,
      canvasLoading: studio.canvasLoading === true,
      canvasCached: studio.canvasCached === true,
      canvasState: canvasState ?? { kind: "ready", data: canvas },
      canvasError: studio.canvasError ?? null,
    };
  };
  const useCanvasActions = () => useStudio();
  return { useCanvasState, useCanvasActions };
});

function nodeOf(spec: unknown): UiNode {
  const parsed = parseUiSpec(spec, catalogManifest());
  if (!parsed.ok) {
    throw new Error(parsed.reason);
  }
  return parsed.node;
}

function outcomeCard(actions = false): UiNode {
  return nodeOf({
    type: "outcome-card",
    props: {
      id: "O-1",
      statement: "Minimize the time it takes to propagate secrets",
      importance: 9,
      satisfaction: 3,
      ...(actions
        ? {
            actions: [
              { label: "Simulate this bet", intent: "Simulate O-1", tone: "primary" },
              { label: "Find evidence", intent: "Find evidence for O-1", tone: "ghost" },
            ],
          }
        : {}),
    },
  });
}

function renderTurn(messages: ChatMessage[]) {
  harness.state.messages = messages;
  return render(
    <StudioRuntimeProvider>
      <Conversation />
    </StudioRuntimeProvider>,
  );
}

// The clamp reads real layout, which jsdom does not compute. Each test that
// stubs it registers the way back here, so no later test inherits a fake height.
let restoreLayout: (() => void) | null = null;

afterEach(() => {
  restoreLayout?.();
  restoreLayout = null;
  delete (harness.state as Record<string, unknown>).conversationId;
  delete (harness.state as Record<string, unknown>).openConversation;
  delete (harness.state as Record<string, unknown>).canvas;
  harness.state.capabilities = [];
  harness.state.resumeTurn.mockClear();
  harness.state.sendMessage.mockClear();
});

describe("Conversation", () => {
  it("renders prose and surfaces in the agent's order", () => {
    const { container } = renderTurn([
      {
        id: "m-1",
        parentId: null,
        role: "assistant",
        content: "Here is the board. It is the top bet.",
        parts: [
          { kind: "text", text: "Here is the board." },
          { kind: "ui", id: "ui-1", node: outcomeCard() },
          { kind: "text", text: "It is the top bet." },
        ],
      },
    ]);

    const text = (container.querySelector(".conversation") as HTMLElement).textContent ?? "";
    const intro = text.indexOf("Here is the board.");
    const card = text.indexOf("Minimize the time it takes to propagate secrets");
    const outro = text.indexOf("It is the top bet.");

    expect(intro).toBeGreaterThanOrEqual(0);
    expect(card).toBeGreaterThan(intro);
    expect(outro).toBeGreaterThan(card);
  });

  it("names the rating control by the verdict the reply carries", () => {
    renderTurn([
      {
        id: "m-1",
        parentId: null,
        role: "assistant",
        content: "Importance is the first number.",
        rating: "positive",
      },
    ]);

    const helpful = screen.getByRole("button", { name: "Rated helpful" });
    expect(helpful).toBeInTheDocument();
    expect(helpful).toHaveAttribute("data-submitted", "true");
    expect(helpful).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("button", { name: "Rate this answer not helpful" }),
    ).toBeInTheDocument();
  });

  it("offers both ratings on a reply nobody has rated yet", () => {
    renderTurn([
      {
        id: "m-1",
        parentId: null,
        role: "assistant",
        content: "Importance is the first number.",
      },
    ]);

    expect(
      screen.getByRole("button", { name: "Rate this answer helpful" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Rate this answer not helpful" }),
    ).toBeInTheDocument();
  });

  it("keeps history without parts readable", () => {
    const { container } = renderTurn([
      { id: "m-1", parentId: null, role: "assistant", content: "**Scored** three outcomes." },
    ]);

    expect(container.textContent).toContain("Scored");
    expect(container.querySelector("strong")).not.toBeNull();
  });

  it("renders a surface-only turn", () => {
    const { container } = renderTurn([
      {
        id: "m-1",
        parentId: null,
        role: "assistant",
        content: "",
        parts: [{ kind: "ui", id: "ui-1", node: outcomeCard() }],
      },
    ]);

    expect(container.textContent).toContain("Minimize the time it takes to propagate secrets");
  });

  it("keeps reasoning behind a disclosure that opens on request", () => {
    const { container } = renderTurn([
      {
        id: "m-1",
        parentId: null,
        role: "assistant",
        content: "Two outcomes matter.",
        parts: [
          { kind: "reasoning", text: "Weighing the scored outcomes against the job map." },
          { kind: "text", text: "Two outcomes matter." },
        ],
      },
    ]);

    const toggle = screen.getByRole("button", { name: /Thought process/ });
    const panel = container.querySelector(".reasoning__body") as HTMLElement;
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(panel.hidden).toBe(true);

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(panel.hidden).toBe(false);
    expect(panel.textContent).toContain("Weighing the scored outcomes");
  });

  it("opens reasoning while it is written, then reports how long it took", async () => {
    harness.state.streaming = true;
    const turn: ChatMessage[] = [
      {
        id: "a-1",
        parentId: null,
        role: "assistant",
        content: "",
        parts: [{ kind: "reasoning", text: "Weighing the scored outcomes." }],
      },
    ];
    harness.state.messages = turn;
    const { rerender } = render(
      <StudioRuntimeProvider>
        <Conversation />
      </StudioRuntimeProvider>,
    );

    const thinking = screen.getByRole("button", { name: /Thinking/ });
    expect(thinking).toHaveAttribute("aria-expanded", "true");

    harness.state.streaming = false;
    rerender(
      <StudioRuntimeProvider>
        <Conversation />
      </StudioRuntimeProvider>,
    );

    await screen.findByRole("button", { name: /Thought for \d+s/ });
  });

  it("names the phase while a reply has no text yet", () => {
    harness.state.streaming = true;
    harness.state.thinkingPhase = "mcp_tools";
    const { container } = renderTurn([
      { id: "u-1", parentId: null, role: "user", content: "Check this bet" },
      { id: "a-1", parentId: "u-1", role: "assistant", content: "", parts: [] },
    ]);

    expect(screen.getByRole("status")).toHaveTextContent("Opening your studio tools");
    expect(container.querySelector(".message--assistant")).toHaveAttribute(
      "aria-busy",
      "true",
    );

    harness.state.streaming = false;
    harness.state.thinkingPhase = null;
  });

  it("marks a settled reply as no longer busy", () => {
    const { container } = renderTurn([
      { id: "u-1", parentId: null, role: "user", content: "Check this bet" },
      { id: "a-1", parentId: "u-1", role: "assistant", content: "A useful reply." },
    ]);

    expect(container.querySelector(".message--assistant")).toHaveAttribute(
      "aria-busy",
      "false",
    );
  });

  it("renders a source chip for what the turn read", () => {
    const { container } = renderTurn([
      {
        id: "m-1",
        parentId: null,
        role: "assistant",
        content: "One job.",
        parts: [
          { kind: "text", text: "One job." },
          {
            kind: "source",
            id: "src-1",
            title: "get_jobs — JOB-1 Retention",
            filename: "get_jobs",
            mediaType: "application/json",
          },
        ],
      },
    ]);

    const chip = container.querySelector(".source-chip");
    expect(chip?.textContent).toContain("get_jobs — JOB-1 Retention");
  });

  it("labels assistant actions and explains reply alternatives", () => {
    const { container } = renderTurn([
      { id: "u-1", parentId: null, role: "user", content: "Check this bet" },
      { id: "a-1", parentId: "u-1", role: "assistant", content: "A useful reply." },
    ]);

    expect(screen.getByRole("button", { name: "Copy reply" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Regenerate reply" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit message" })).toBeInTheDocument();
    expect(container.querySelector(".branch-picker")).toBeNull();
  });

  it("switches between contextual alternative replies through the thread runtime", () => {
    const firstPath: ChatMessage[] = [
      { id: "u-1", parentId: null, role: "user", content: "Check this bet" },
      { id: "a-1", parentId: "u-1", role: "assistant", content: "First reply." },
    ];
    harness.state.messages = firstPath;
    const { container, rerender } = render(
      <StudioRuntimeProvider>
        <Conversation />
      </StudioRuntimeProvider>,
    );

    expect(container.querySelector(".branch-picker")).toBeNull();

    harness.state.messages = [
      firstPath[0],
      { id: "a-2", parentId: "u-1", role: "assistant", content: "Alternative reply." },
    ];
    rerender(
      <StudioRuntimeProvider>
        <Conversation />
      </StudioRuntimeProvider>,
    );

    // The group is named, and the position stays readable text rather than
    // being replaced by an aria-label of its own.
    expect(screen.getByRole("group", { name: "Reply alternatives" })).toHaveTextContent(
      "Alternative 2 of 2",
    );
    const previous = screen.getByRole("button", { name: "Previous alternative" });
    expect(screen.getByRole("button", { name: "Next alternative" })).toBeInTheDocument();
    expect(previous).not.toBeDisabled();
    fireEvent.click(previous);
    expect(harness.state.switchBranch).toHaveBeenCalledWith(firstPath);
  });

  it("turns a card action into the user's next message", () => {
    harness.state.sendMessage = vi.fn<(text: string) => Promise<void>>();
    renderTurn([
      {
        id: "m-1",
        parentId: null,
        role: "assistant",
        content: "",
        parts: [{ kind: "ui", id: "ui-1", node: outcomeCard(true) }],
      },
    ]);

    fireEvent.click(document.querySelector("button.ui-action") as HTMLButtonElement);

    expect(harness.state.sendMessage).toHaveBeenCalledWith("Simulate O-1");
  });
});

describe("Conversation offline context", () => {
  it("names the provenance on the one reply that needs it and offers the fix", () => {
    harness.state.offlineReplyFor = "m-2";
    const { container } = renderTurn([
      {
        id: "m-1",
        parentId: null,
        role: "assistant",
        content: "From the model.",
        parts: [{ kind: "text", text: "From the model." }],
      },
      {
        id: "m-2",
        parentId: null,
        role: "assistant",
        content: "",
        parts: [{ kind: "ui", id: "ui-1", node: outcomeCard() }],
      },
    ]);

    const chips = container.querySelectorAll("span.message__tag");
    expect(chips).toHaveLength(1);
    expect(chips[0]).toHaveTextContent("Built-in assistant");

    harness.state.offlineReplyFor = null;
    harness.state.openPanel.mockClear();
  });
});


describe("Conversation live regions", () => {
  it("announces tool traces politely as they arrive without making the log live", () => {
    const { container } = renderTurn([
      {
        id: "m-1",
        parentId: null,
        role: "assistant",
        content: "Working",
        parts: [
          { kind: "text", text: "Working" },
          { kind: "tool", id: "call-1", name: "list_jobs", status: "ok" },
        ],
      },
    ]);

    const trace = container.querySelector(".tool-trace") as HTMLElement;
    expect(trace.textContent).toContain("list jobs");
    expect(screen.getByRole("log", { name: "Conversation" })).not.toHaveAttribute("aria-live");
  });

  it("announces only the newest reply, not the history", () => {
    renderTurn([
      { id: "u-1", parentId: null, role: "user", content: "Check this bet" },
      { id: "a-1", parentId: "u-1", role: "assistant", content: "An older reply." },
      { id: "a-2", parentId: "u-1", role: "assistant", content: "The newest reply." },
    ]);

    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("The newest reply.");
    expect(status).not.toHaveTextContent("An older reply.");
    expect(status).not.toHaveTextContent("Check this bet");
  });

  it("holds the live region while a reply streams, then announces it settled", () => {
    harness.state.streaming = true;
    harness.state.thinkingPhase = "model";
    const messages: ChatMessage[] = [
      { id: "u-1", parentId: null, role: "user", content: "Check this bet" },
      { id: "a-1", parentId: "u-1", role: "assistant", content: "Half a reply" },
    ];
    harness.state.messages = messages;
    const { rerender } = render(
      <StudioRuntimeProvider>
        <Conversation />
      </StudioRuntimeProvider>,
    );

    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-busy", "true");
    expect(status).toHaveTextContent("Thinking");
    expect(status).not.toHaveTextContent("Half a reply");

    harness.state.streaming = false;
    harness.state.thinkingPhase = null;
    rerender(
      <StudioRuntimeProvider>
        <Conversation />
      </StudioRuntimeProvider>,
    );

    expect(screen.getByRole("status")).toHaveAttribute("aria-busy", "false");
    expect(screen.getByRole("status")).toHaveTextContent("Half a reply");
  });
});

describe("Conversation failures", () => {
  it("shows the failure, the suggestion, and a retry that re-sends the question", () => {
    harness.state.sendMessage = vi.fn<(text: string) => Promise<void>>();
    const { container } = renderTurn([
      { id: "m-1", parentId: null, role: "user", content: "list the jobs" },
      {
        id: "m-2",
        parentId: "m-1",
        role: "assistant",
        content: "",
        parts: [],
        error: {
          code: "mcp_unreachable",
          message: "The MCP server is unreachable.",
          detail: "connection refused",
          suggestion: "Check that the MCP server is running, then try again.",
          retryable: true,
          request_id: "req-1",
        },
        retryText: "list the jobs",
      },
    ]);

    expect(container.textContent).toContain("The MCP server is unreachable.");
    expect(container.textContent).toContain("Check that the MCP server is running");
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(container.textContent).toContain("req-1");

    const retry = screen.getByRole("button", { name: /retry/i });
    fireEvent.click(retry);

    expect(harness.state.sendMessage).toHaveBeenCalledWith("list the jobs");
  });

  it("offers a Delete on a failed send that names the failed reply (#405)", () => {
    harness.state.dismissFailedTurn = vi.fn<(messageId: string | null) => void>();
    const { container } = renderTurn([
      { id: "m-1", parentId: null, role: "user", content: "list the jobs" },
      {
        id: "m-2",
        parentId: "m-1",
        role: "assistant",
        content: "",
        parts: [],
        error: {
          code: "internal",
          message: "The assistant stopped before answering.",
          suggestion: "Try again — your question is still here.",
          retryable: true,
        },
        retryText: "list the jobs",
      },
    ]);

    const del = screen.getByRole("button", { name: /delete/i });
    fireEvent.click(del);

    // The control asks the store to forget this reply, by id — not a blanket clear.
    expect(harness.state.dismissFailedTurn).toHaveBeenCalledWith("m-2");
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
  });
  it("clamps a pasted document behind a keyboard-reachable Show more (#696)", () => {
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get: () => 400,
    });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get: () => 128,
    });
    // Both stubs shadow jsdom's Element getters; deleting the own properties on
    // HTMLElement.prototype puts the real measurement back for later tests.
    restoreLayout = () => {
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollHeight;
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientHeight;
    };

    const paste = Array.from({ length: 30 }, (_, index) => `Line ${index + 1} of a pasted doc`).join(
      "\n",
    );
    renderTurn([{ id: "m-1", parentId: null, role: "user", content: paste }]);

    const bubble = document.querySelector(".message__bubble") as HTMLElement;
    expect(bubble).toHaveClass("is-clamped");

    const more = screen.getByRole("button", { name: "Show more" });
    expect(more).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(more);

    expect(screen.getByRole("button", { name: "Show less" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(bubble).not.toHaveClass("is-clamped");
    // Clamping is presentation: the whole message is still the message, so Copy
    // (which reads the turn, not the bubble) copies all of it.
    expect(bubble.textContent).toContain("Line 30 of a pasted doc");
    expect(screen.getByRole("button", { name: "Copy message" })).toBeInTheDocument();

  });

  it("leaves a short message alone, with no control to expand (#696)", () => {
    renderTurn([{ id: "m-1", parentId: null, role: "user", content: "Short question." }]);

    expect(document.querySelector(".message__bubble")).not.toHaveClass("is-clamped");
    expect(screen.queryByRole("button", { name: /show more/i })).toBeNull();
  });

});

describe("transcript day dividers (#694 D14)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("puts one separator between calendar days and none inside a day", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 22, 9, 0));
    try {
      renderTurn([
        {
          id: "u-1",
          parentId: null,
          role: "user",
          content: "Before midnight",
          createdAt: new Date(2026, 9, 21, 23, 50).toISOString(),
        },
        {
          id: "a-1",
          parentId: "u-1",
          role: "assistant",
          content: "Still the same evening",
          createdAt: new Date(2026, 9, 21, 23, 55).toISOString(),
        },
        {
          id: "u-2",
          parentId: "a-1",
          role: "user",
          content: "After midnight",
          createdAt: new Date(2026, 9, 22, 0, 10).toISOString(),
        },
      ]);

      const separators = screen.getAllByRole("separator");
      expect(separators).toHaveLength(1);
      expect(separators[0]).toHaveAttribute("aria-label", "Today");
    } finally {
      vi.useRealTimers();
    }
  });

  it("separates nothing when a thread stays inside one day", () => {
    renderTurn([
      {
        id: "u-1",
        parentId: null,
        role: "user",
        content: "Morning",
        createdAt: new Date(2026, 8, 3, 9, 0).toISOString(),
      },
      {
        id: "a-1",
        parentId: "u-1",
        role: "assistant",
        content: "Afternoon",
        createdAt: new Date(2026, 8, 3, 15, 0).toISOString(),
      },
    ]);

    expect(screen.queryAllByRole("separator")).toHaveLength(0);
  });
});

describe("message timestamps (#694 D15)", () => {
  it("keeps the exact time off the page until the message is asked for", () => {
    const at = new Date(2026, 9, 22, 9, 30).toISOString();
    const clock = formatClockTime(at);

    renderTurn([
      { id: "u-1", parentId: null, role: "user", content: "A question", createdAt: at },
      { id: "a-1", parentId: "u-1", role: "assistant", content: "An answer", createdAt: at },
    ]);

    const times = Array.from(document.querySelectorAll("time.message__time")) as HTMLTimeElement[];
    expect(times).toHaveLength(2);
    for (const time of times) {
      expect(time).toHaveAttribute("datetime", at);
      expect(time.textContent).toBe(clock);
      // It lives with the actions, which the stylesheet only reveals on hover
      // or focus, so it is never on the page at rest.
      expect(time.closest(".message__actions")).not.toBeNull();
    }

    expect(screen.getByRole("group", { name: `Reply actions, ${clock}` })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: `Message actions, ${clock}` })).toBeInTheDocument();
  });
});

describe("turn anatomy (#737)", () => {
  it("names your own turn and draws your initial", () => {
    harness.state.displayName = "Ada Lovelace";
    renderTurn([
      {
        id: "u-1",
        parentId: null,
        role: "user",
        content: "A question",
        createdAt: new Date(2026, 9, 22, 9, 30).toISOString(),
      },
    ]);

    expect(screen.getByText("Ada Lovelace")).toBeInTheDocument();
    const initial = document.querySelector(".message__avatar--user");
    expect(initial).not.toBeNull();
    expect(initial?.textContent).toBe("A");
  });

  it("says 'You' rather than inventing a name nobody gave", () => {
    harness.state.displayName = "";
    renderTurn([{ id: "u-1", parentId: null, role: "user", content: "A question" }]);

    expect(screen.getByText("You")).toBeInTheDocument();
    expect(document.querySelector(".message__avatar--user")?.textContent).toBe("Y");
  });

  it("renders no time element at all when a restored turn has none", () => {
    harness.state.displayName = "Ada";
    renderTurn([
      { id: "u-1", parentId: null, role: "user", content: "A question" },
      { id: "a-1", parentId: "u-1", role: "assistant", content: "An answer" },
    ]);

    expect(document.querySelectorAll("time.message__time")).toHaveLength(0);
  });

  it("opens a finding's breakdown without sending a message", () => {
    harness.state.openDetail.mockClear();
    harness.state.sendMessage.mockClear();

    renderTurn([
      {
        id: "m-1",
        parentId: null,
        role: "assistant",
        content: "",
        parts: [
          {
            kind: "ui",
            id: "ui-1",
            node: nodeOf({
              type: "finding-card",
              props: {
                headline: "Waiting on IT approval",
                detail: "The drop-off is internal waiting.",
                metric: { label: "Drop-off at Step 2", value: "34%" },
                actions: [
                  {
                    kind: "detail",
                    label: "View breakdown",
                    target: { panel: "jobmap", subject: { kind: "step", id: "S-2" } },
                    tone: "primary",
                  },
                ],
              },
            }),
          },
        ],
      },
    ]);

    fireEvent.click(screen.getByRole("button", { name: "View breakdown" }));

    expect(harness.state.openDetail).toHaveBeenCalledWith("jobmap", {
      kind: "step",
      id: "S-2",
    });
    expect(harness.state.sendMessage).not.toHaveBeenCalled();
  });
});

describe("message roots are MessagePrimitive.Root (#994)", () => {
  it("renders each turn through the primitive, as an article with its own id", () => {
    const { container } = renderTurn([
      { id: "u-1", parentId: null, role: "user", content: "A question" },
      { id: "a-1", parentId: "u-1", role: "assistant", content: "An answer" },
    ]);

    // The primitive stamps `data-message-id` on the root it renders, so the
    // three message roots are the primitive's, not a hand-written wrapper.
    const roots = Array.from(container.querySelectorAll(".conversation > .message"));
    expect(roots.map((root) => root.getAttribute("data-message-id"))).toEqual(["u-1", "a-1"]);
    for (const root of roots) {
      expect(root.tagName).toBe("ARTICLE");
    }
    expect(roots[0]).toHaveClass("message--user");
    expect(roots[1]).toHaveClass("message--assistant");
    expect(container.querySelectorAll("article.message").length).toBe(
      container.querySelectorAll(".message").length,
    );
  });

  it("keeps the notice turn an article too", () => {
    harness.state.messages = [
      { id: "s-1", parentId: null, role: "system", content: "A notice" },
    ];
    render(
      <StudioRuntimeProvider>
        <Conversation />
      </StudioRuntimeProvider>,
    );

    const notice = document.querySelector(".message--notice") as HTMLElement;
    expect(notice.tagName).toBe("ARTICLE");
    expect(notice.getAttribute("data-message-id")).toBe("s-1");
  });

  it("opens the reply overflow menu and exports the ODI message as Markdown", async () => {
    const originalCreateObjectUrl = URL.createObjectURL;
    const originalRevokeObjectUrl = URL.revokeObjectURL;
    let capturedBlob: Blob | null = null;
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: vi.fn((blob: Blob) => {
        capturedBlob = blob;
        return "blob:odi-reply";
      }),
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    try {
      renderTurn([
        { id: "u-1", parentId: null, role: "user", content: "Which bet next?" },
        {
          id: "a-1",
          parentId: "u-1",
          role: "assistant",
          content: "Start with secret propagation.",
          parts: [
            { text: "Start with secret propagation.", kind: "text" },
            { kind: "ui", id: "ui-1", node: outcomeCard() },
          ],
        },
      ]);

      const trigger = screen.getByRole("button", { name: "More reply actions" });
      fireEvent.keyDown(trigger, { key: "Enter" });

      const item = await screen.findByRole("menuitem", { name: "Export Markdown" });
      fireEvent.click(item);

      await waitFor(() => expect(capturedBlob).not.toBeNull());
      expect(clickSpy).toHaveBeenCalledOnce();
      const text = await capturedBlob!.text();
      expect(text).toContain("# Agentic ODI reply");
      expect(text).toContain("Start with secret propagation.");
      expect(text).toContain('"type": "outcome-card"');
    } finally {
      clickSpy.mockRestore();
      Object.defineProperty(URL, "createObjectURL", {
        configurable: true,
        writable: true,
        value: originalCreateObjectUrl,
      });
      Object.defineProperty(URL, "revokeObjectURL", {
        configurable: true,
        writable: true,
        value: originalRevokeObjectUrl,
      });
    }
  });

  it("exports a reply whose parts are claims only, with no text part", async () => {
    const originalCreateObjectUrl = URL.createObjectURL;
    const originalRevokeObjectUrl = URL.revokeObjectURL;
    let capturedBlob: Blob | null = null;
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      writable: true,
      value: vi.fn((blob: Blob) => {
        capturedBlob = blob;
        return "blob:odi-claims-reply";
      }),
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    try {
      renderTurn([
        { id: "u-1", parentId: null, role: "user", content: "Which bet next?" },
        {
          id: "a-1",
          parentId: "u-1",
          role: "assistant",
          content: "",
          parts: [
            {
              kind: "claims",
              content: "Start with [secret propagation](c-1).",
              claims: [
                {
                  index: 0,
                  text: "Start with secret propagation.",
                  status: "cited",
                  evidence: [{ id: "c-1", name: "Interview 4", source_name: "interview" }],
                },
              ],
            },
          ],
        },
      ]);

      const trigger = screen.getByRole("button", { name: "More reply actions" });
      fireEvent.keyDown(trigger, { key: "Enter" });

      const item = await screen.findByRole("menuitem", { name: "Export Markdown" });
      expect(item).toBeEnabled();
      fireEvent.click(item);

      await waitFor(() => expect(capturedBlob).not.toBeNull());
      expect(clickSpy).toHaveBeenCalledOnce();
      const text = await capturedBlob!.text();
      expect(text).toContain("# Agentic ODI reply");
      expect(text).toContain("Start with secret propagation.");
    } finally {
      clickSpy.mockRestore();
      Object.defineProperty(URL, "createObjectURL", {
        configurable: true,
        writable: true,
        value: originalCreateObjectUrl,
      });
      Object.defineProperty(URL, "revokeObjectURL", {
        configurable: true,
        writable: true,
        value: originalRevokeObjectUrl,
      });
    }
  });

  it("exposes refetchThread to threads.reloadMainThread when conversationId and openConversation exist", async () => {
    const openConversation = vi.fn(async () => {});
    Object.assign(harness.state, {
      conversationId: "conv-9",
      openConversation,
    });
    harness.state.messages = [{ id: "u-1", parentId: null, role: "user", content: "Hello" }];

    let refetchCapability = false;
    let reloadFn: (() => Promise<void>) | null = null;
    function Probe() {
      const aui = useAui();
      refetchCapability = aui.thread().getState().capabilities.refetchThread;
      reloadFn = () => aui.threads().reloadMainThread();
      return null;
    }

    render(
      <StudioRuntimeProvider>
        <Probe />
      </StudioRuntimeProvider>,
    );

    expect(refetchCapability).toBe(true);
    await reloadFn!();
    expect(openConversation).toHaveBeenCalledWith("conv-9", { syncRoute: false });
  });

  it("never refetches the thread mid-reply, so a running answer is not aborted", async () => {
    const openConversation = vi.fn(async () => {});
    Object.assign(harness.state, {
      conversationId: "conv-9",
      openConversation,
      streaming: true,
    });
    harness.state.messages = [{ id: "u-1", parentId: null, role: "user", content: "Hello" }];

    let reloadFn: (() => Promise<void>) | null = null;
    function Probe() {
      const aui = useAui();
      reloadFn = () => aui.threads().reloadMainThread();
      return null;
    }

    try {
      render(
        <StudioRuntimeProvider>
          <Probe />
        </StudioRuntimeProvider>,
      );

      await reloadFn!();
      expect(openConversation).not.toHaveBeenCalled();
    } finally {
      harness.state.streaming = false;
    }
  });

  it("renders word-boundary @id mentions as chips inside the markdown (#426)", async () => {
    harness.state.canvas = {
      source: "seed",
      jobs: [],
      steps: [],
      evidence: [],
      outcomes: [{ id: "OUT-1", job_id: "JOB-1", statement: "Rotate secrets" }],
    } as never;
    const { container } = renderTurn([
      {
        id: "u-mention-1",
        parentId: null,
        role: "user",
        content: "Review @OUT-1 about **urgent** and @NOPE-9 with alice@example.com",
      },
    ]);

    const chip = await waitFor(() => {
      const node = container.querySelector('[data-slot="directive-text-chip"]');
      expect(node).not.toBeNull();
      return node;
    });
    expect(chip).toHaveAttribute("data-directive-id", "OUT-1");
    expect(chip).toHaveTextContent("@OUT-1");
    expect(chip).toHaveAttribute("aria-label", "Mention @OUT-1");

    const bubble = container.querySelector(".message--user .message__bubble") as HTMLElement;
    // The text around a chip keeps its markdown, and an id the canvas does not
    // hold stays plain text.
    expect(bubble.querySelector("strong")).toHaveTextContent("urgent");
    expect(bubble.querySelectorAll('[data-directive-id="NOPE-9"]')).toHaveLength(0);
    expect(bubble.textContent).toContain("@NOPE-9");
    expect(bubble.textContent).toContain("alice@example.com");
  });

  it("renders sent user attachments and prepared thumbnails through AttachmentPrimitive (#859)", async () => {
    const adapter = createAttachmentAdapter();
    const image = new File(["png"], "wireframe.png", { type: "image/png" });
    const gen = adapter.add({ file: image });
    let pendingId = "";
    if (Symbol.asyncIterator in gen) {
      for await (const state of gen) {
        pendingId = state.id;
      }
    }

    const { container } = renderTurn([
      {
        id: "u-att-1",
        parentId: null,
        role: "user",
        content: "See attached",
        attachments: [
          {
            id: pendingId,
            name: "wireframe.png",
            contentType: "image/png",
            size: image.size,
          },
          {
            id: "restored-only",
            name: "restored.md",
            contentType: "text/markdown",
            size: 1200,
          },
        ],
      },
    ]);

    const chips = container.querySelectorAll(".message--user .attachment-chip");
    expect(chips).toHaveLength(2);
    expect(chips[0]?.textContent).toContain("wireframe.png");
    expect(chips[0]?.querySelector("img.attachment-chip__thumb")).not.toBeNull();
    expect(chips[1]?.textContent).toContain("restored.md");
    expect(chips[1]?.querySelector("img.attachment-chip__thumb")).toBeNull();
  });

  it("offers Resume instead of Retry only when both a cursor and the chat-resume capability are available (#424)", () => {
    const failedTurn: ChatMessage[] = [
      { id: "u-1", parentId: null, role: "user", content: "Hello" },
      {
        id: "a-1",
        parentId: "u-1",
        role: "assistant",
        content: "Half ",
        parts: [{ kind: "text", text: "Half " }],
        error: {
          code: "internal",
          message: "That reply could not be resumed.",
          retryable: true,
        },
        retryText: "Hello",
        resumeFrom: "a-1:5",
      },
    ];

    harness.state.capabilities = [{ id: "chat-resume", status: "available" }];
    const { unmount } = renderTurn(failedTurn);
    const resumeButton = screen.getByRole("button", { name: "Resume" });
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    fireEvent.click(resumeButton);
    expect(harness.state.resumeTurn).toHaveBeenCalledWith("a-1");
    unmount();

    // Without an available chat-resume advertisement, no Resume control appears even with a cursor.
    harness.state.capabilities = [{ id: "chat-resume", status: "unavailable" }];
    renderTurn(failedTurn);
    expect(screen.queryByRole("button", { name: "Resume" })).toBeNull();
    const retryButton = screen.getByRole("button", { name: "Retry" });
    fireEvent.click(retryButton);
    expect(harness.state.sendMessage).toHaveBeenCalledWith("Hello");
  });
});
