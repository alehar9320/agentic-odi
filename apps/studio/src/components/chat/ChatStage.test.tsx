import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { StudioRuntimeProvider } from "../../assistant/StudioRuntime";
import type { ChatMessage } from "../../types";
import { ChatStage } from "./ChatStage";

const harness = vi.hoisted(() => ({
  state: {
    messages: [] as unknown[],
    threadRestoring: false,
    restoreFailed: false,
    streaming: false,
    thinkingPhase: null as string | null,
    toolActivity: [] as unknown[],
    offlineReplyFor: null as string | null,
    sendMessage: vi.fn<(text: string) => Promise<void>>(),
    regenerateFrom: vi.fn<(messageId: string | null) => Promise<void>>(),
    editFrom: vi.fn<(messageId: string | null, text: string) => Promise<void>>(),
    switchBranch: vi.fn(),
    respondToApproval: vi.fn<(approvalId: string, approved: boolean) => Promise<void>>(),
    stopStreaming: vi.fn(),
    openPanel: vi.fn(),
    closePanel: vi.fn(),
    clearChat: vi.fn(),
    pushNotice: vi.fn(),
    openSetup: vi.fn(),
    setupOpen: false,
    saveBrief: vi.fn(),
    deleteEvidence: vi.fn<(id: string) => Promise<void>>(),
    deleteJob: vi.fn<(id: string) => Promise<void>>(),
    deleteOutcome: vi.fn<(id: string) => Promise<void>>(),
    deleteStep: vi.fn<(id: string) => Promise<void>>(),
    canvas: null as unknown,
    displayName: "",
    brief: null as unknown,
    settings: { base_url: "http://llm", api_key: "k", model_name: "m", mcp_url: "http://mcp" },
    mcpReachable: true,
    llmHealth: { healthy: true, message: "ok" },
    hostPolicyReason: null as null | {
      sentence: string;
      action: { label: string; kind: "add-model" };
    },
    connectorSuggestions: [] as string[],
    presets: [] as unknown[],
    dismissConnectorSuggestion: vi.fn(),
    refreshConnectors: vi.fn(),
    pushToast: vi.fn(),
    importInterview: vi.fn<(payload: unknown) => Promise<unknown>>(),
  },
}));

vi.mock("../../state/StudioContext", () => ({
  useStudio: () => harness.state,
}));

// The stage is rendered without the shell here, so the tour stays off; the
// onboarding flow itself has its own suite.
vi.mock("../../onboarding/context", () => ({
  useOnboarding: () => ({ enabled: false, openTour: vi.fn() }),
}));

const FAILED_TURN: ChatMessage[] = [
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
];

describe("ChatStage", () => {
  afterEach(() => {
    harness.state.messages = [];
    harness.state.threadRestoring = false;
    harness.state.restoreFailed = false;
    harness.state.streaming = false;
    harness.state.brief = null;
    harness.state.canvas = null;
    harness.state.hostPolicyReason = null;
    vi.restoreAllMocks();
  });

  it("holds the hero until boot has looked for a stored thread (#695 D17)", () => {
    harness.state.threadRestoring = true;

    const { container } = render(
      <StudioRuntimeProvider>
        <ChatStage />
      </StudioRuntimeProvider>,
    );

    // The stage is there, but the invitation is not — a reload with a thread
    // must never paint home and then swap it out.
    expect(container.querySelector(".chat--empty")).not.toBeNull();
    expect(screen.queryByRole("heading", { name: /what do you want to win/i })).toBeNull();
    expect(screen.getByRole("textbox")).toBeInTheDocument();
  });

  it("names a model endpoint the page's policy refused, beside the composer", () => {
    // #1295: with no model, the chat still has its local surfaces — but the
    // reason the provider is unreachable is the page's own policy, and that is
    // what the note says.
    harness.state.hostPolicyReason = {
      sentence:
        "This hosted page can only call approved model providers. https://example-llm.invalid isn't one of them.",
      action: { label: "Use a supported provider", kind: "add-model" },
    };

    render(
      <StudioRuntimeProvider>
        <ChatStage />
      </StudioRuntimeProvider>,
    );

    expect(screen.getByText(/approved model providers/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Use a supported provider" })).toBeInTheDocument();
  });

  it("paints home once with a quiet line when a restore fails (#695 D17)", () => {
    harness.state.threadRestoring = false;
    harness.state.restoreFailed = true;

    const { container } = render(
      <StudioRuntimeProvider>
        <ChatStage />
      </StudioRuntimeProvider>,
    );

    expect(
      screen.getByRole("heading", { name: /what do you want to win/i }),
    ).toBeInTheDocument();
    const note = container.querySelector(".chat__restore-note");
    expect(note).toHaveTextContent("could not be reopened");
  });

  it("shows no restore note when the restore was clean (#695 D17)", () => {
    harness.state.threadRestoring = false;
    harness.state.restoreFailed = false;

    const { container } = render(
      <StudioRuntimeProvider>
        <ChatStage />
      </StudioRuntimeProvider>,
    );

    expect(container.querySelector(".chat__restore-note")).toBeNull();
  });

  it("hides shortcut hint and model picker on an empty stage with an online model, and discloses them on typing", () => {
    render(
      <StudioRuntimeProvider>
        <ChatStage />
      </StudioRuntimeProvider>,
    );

    expect(screen.queryByText(/for commands/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /Choose a model/i })).toBeNull();

    const composer = screen.getByRole("textbox", { name: /message the studio/i });
    fireEvent.change(composer, { target: { value: "Our onboarding" } });

    expect(screen.getByText(/for commands/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Choose a model/i })).toBeInTheDocument();
  });

  it("keeps the offline Local guidance indicator visible on an empty stage", () => {
    harness.state.llmHealth = { healthy: false, message: "offline" };

    render(
      <StudioRuntimeProvider>
        <ChatStage />
      </StudioRuntimeProvider>,
    );

    expect(screen.getByText("Local guidance")).toBeInTheDocument();
    expect(screen.queryByText(/for commands/i)).toBeNull();
  });

  it("shows a jump-to-latest control when the viewport is detached during a run", async () => {
    harness.state.messages = [
      { id: "u-1", parentId: null, role: "user", content: "An older question" },
      { id: "a-1", parentId: "u-1", role: "assistant", content: "An older answer" },
      { id: "u-2", parentId: "a-1", role: "user", content: "A new question" },
      { id: "a-2", parentId: "u-2", role: "assistant", content: "A live answer" },
    ];
    harness.state.streaming = true;
    const { container, rerender } = render(
      <StudioRuntimeProvider>
        <ChatStage />
      </StudioRuntimeProvider>,
    );

    const viewport = container.querySelector(".chat__scroll") as HTMLDivElement;
    expect(screen.queryByRole("button", { name: /latest/i })).toBeNull();
    Object.defineProperty(viewport, "scrollHeight", { configurable: true, value: 1200 });
    Object.defineProperty(viewport, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(viewport, "scrollTop", { configurable: true, value: 800, writable: true });
    viewport.dispatchEvent(new Event("wheel", { bubbles: true }));
    fireEvent.scroll(viewport);

    viewport.scrollTop = 200;
    fireEvent.scroll(viewport);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /latest/i })).toBeInTheDocument(),
    );

    Object.defineProperty(viewport, "scrollHeight", { configurable: true, value: 1500 });
    harness.state.messages = [
      { id: "u-1", parentId: null, role: "user", content: "An older question" },
      { id: "a-1", parentId: "u-1", role: "assistant", content: "An older answer" },
      { id: "u-2", parentId: "a-1", role: "user", content: "A new question" },
      { id: "a-2", parentId: "u-2", role: "assistant", content: "A live answer with another streamed delta" },
    ];
    rerender(
      <StudioRuntimeProvider>
        <ChatStage />
      </StudioRuntimeProvider>,
    );

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /latest/i })).toBeInTheDocument(),
    );
    expect(viewport.scrollTop).toBe(200);
  });

  it("counts the turns that arrived while the reader was scrolled up", async () => {
    harness.state.messages = [
      { id: "u-1", parentId: null, role: "user", content: "An older question" },
      { id: "a-1", parentId: "u-1", role: "assistant", content: "An older answer" },
      { id: "u-2", parentId: "a-1", role: "user", content: "A new question" },
      { id: "a-2", parentId: "u-2", role: "assistant", content: "A live answer" },
    ];
    harness.state.streaming = true;
    const { container, rerender } = render(
      <StudioRuntimeProvider>
        <ChatStage />
      </StudioRuntimeProvider>,
    );

    const viewport = container.querySelector(".chat__scroll") as HTMLDivElement;
    Object.defineProperty(viewport, "scrollHeight", { configurable: true, value: 1200 });
    Object.defineProperty(viewport, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(viewport, "scrollTop", { configurable: true, value: 800, writable: true });
    viewport.dispatchEvent(new Event("wheel", { bubbles: true }));
    fireEvent.scroll(viewport);
    viewport.scrollTop = 200;
    fireEvent.scroll(viewport);

    // Two whole turns land while the reader is away: the count says two.
    harness.state.messages = [
      ...harness.state.messages,
      { id: "u-3", parentId: "a-2", role: "user", content: "Another question" },
      { id: "a-3", parentId: "u-3", role: "assistant", content: "Another answer" },
    ];
    rerender(
      <StudioRuntimeProvider>
        <ChatStage />
      </StudioRuntimeProvider>,
    );

    const pill = await screen.findByRole("button", { name: "2 new ↓" });
    expect(pill).toBeInTheDocument();
    // The polite region states the count once, in words.
    expect(screen.getByRole("status", { name: "New replies" })).toHaveTextContent("2 new messages");
  });

  it("does not inflate the count while one turn streams token by token", async () => {
    harness.state.messages = [
      { id: "u-1", parentId: null, role: "user", content: "An older question" },
      { id: "a-1", parentId: "u-1", role: "assistant", content: "An older answer" },
      { id: "u-2", parentId: "a-1", role: "user", content: "A new question" },
      { id: "a-2", parentId: "u-2", role: "assistant", content: "A live answer" },
    ];
    harness.state.streaming = true;
    const { container, rerender } = render(
      <StudioRuntimeProvider>
        <ChatStage />
      </StudioRuntimeProvider>,
    );

    const viewport = container.querySelector(".chat__scroll") as HTMLDivElement;
    Object.defineProperty(viewport, "scrollHeight", { configurable: true, value: 1200 });
    Object.defineProperty(viewport, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(viewport, "scrollTop", { configurable: true, value: 800, writable: true });
    viewport.dispatchEvent(new Event("wheel", { bubbles: true }));
    fireEvent.scroll(viewport);
    viewport.scrollTop = 200;
    fireEvent.scroll(viewport);

    // One turn arrives, then grows: same message id, longer content.
    harness.state.messages = [
      ...harness.state.messages,
      { id: "u-3", parentId: "a-2", role: "user", content: "Another question" },
    ];
    rerender(
      <StudioRuntimeProvider>
        <ChatStage />
      </StudioRuntimeProvider>,
    );
    await screen.findByRole("button", { name: "1 new ↓" });

    harness.state.messages = [
      ...harness.state.messages,
      { id: "a-3", parentId: "u-3", role: "assistant", content: "Another answer, first delta" },
    ];
    rerender(
      <StudioRuntimeProvider>
        <ChatStage />
      </StudioRuntimeProvider>,
    );
    harness.state.messages = [
      ...harness.state.messages.slice(0, -1),
      { id: "a-3", parentId: "u-3", role: "assistant", content: "Another answer, first delta plus more" },
    ];
    rerender(
      <StudioRuntimeProvider>
        <ChatStage />
      </StudioRuntimeProvider>,
    );

    // The streamed turn is one arrival, not one per delta.
    const pill = await screen.findByRole("button", { name: "2 new ↓" });
    expect(pill).toBeInTheDocument();
  });

  it("clears the count when the reader returns to the bottom", async () => {
    harness.state.messages = [
      { id: "u-1", parentId: null, role: "user", content: "An older question" },
      { id: "a-1", parentId: "u-1", role: "assistant", content: "An older answer" },
      { id: "u-2", parentId: "a-1", role: "user", content: "A new question" },
      { id: "a-2", parentId: "u-2", role: "assistant", content: "A live answer" },
    ];
    harness.state.streaming = true;
    const { container, rerender } = render(
      <StudioRuntimeProvider>
        <ChatStage />
      </StudioRuntimeProvider>,
    );

    const viewport = container.querySelector(".chat__scroll") as HTMLDivElement;
    Object.defineProperty(viewport, "scrollHeight", { configurable: true, value: 1200 });
    Object.defineProperty(viewport, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(viewport, "scrollTop", { configurable: true, value: 800, writable: true });
    viewport.dispatchEvent(new Event("wheel", { bubbles: true }));
    fireEvent.scroll(viewport);
    viewport.scrollTop = 200;
    fireEvent.scroll(viewport);

    harness.state.messages = [
      ...harness.state.messages,
      { id: "u-3", parentId: "a-2", role: "user", content: "Another question" },
    ];
    rerender(
      <StudioRuntimeProvider>
        <ChatStage />
      </StudioRuntimeProvider>,
    );
    await screen.findByRole("button", { name: "1 new ↓" });

    // Scrolling back to the bottom hides the pill and empties the announcement.
    viewport.scrollTop = 800;
    fireEvent.scroll(viewport);

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /latest/i })).toBeNull(),
    );
    expect(screen.getByRole("status", { name: "New replies" })).toHaveTextContent("");
  });

  it("returns the viewport to the bottom when the jump-to-latest control is selected", async () => {
    harness.state.messages = [
      { id: "u-1", parentId: null, role: "user", content: "An older question" },
      { id: "a-1", parentId: "u-1", role: "assistant", content: "An older answer" },
      { id: "u-2", parentId: "a-1", role: "user", content: "A new question" },
      { id: "a-2", parentId: "u-2", role: "assistant", content: "A live answer" },
    ];
    harness.state.streaming = true;
    const { container } = render(
      <StudioRuntimeProvider>
        <ChatStage />
      </StudioRuntimeProvider>,
    );

    const viewport = container.querySelector(".chat__scroll") as HTMLDivElement;
    Object.defineProperty(viewport, "scrollHeight", { configurable: true, value: 1200 });
    Object.defineProperty(viewport, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(viewport, "scrollTop", { configurable: true, value: 0, writable: true });
    viewport.scrollTop = 800;
    viewport.dispatchEvent(new Event("wheel", { bubbles: true }));
    fireEvent.scroll(viewport);
    const scrollTo = vi.fn((options?: ScrollToOptions) => {
      viewport.scrollTop = Math.min(
        options?.top ?? 0,
        viewport.scrollHeight - viewport.clientHeight,
      );
      fireEvent.scroll(viewport);
    });
    Object.defineProperty(viewport, "scrollTo", { configurable: true, value: scrollTo });
    viewport.scrollTop = 200;
    fireEvent.scroll(viewport);
    const latestButton = await screen.findByRole("button", { name: /latest/i });

    fireEvent.click(latestButton);
    expect(scrollTo).toHaveBeenCalledWith({ top: 1200, behavior: "smooth" });
    await waitFor(() => expect(viewport.scrollTop).toBe(800));
    expect(screen.queryByRole("button", { name: /latest/i })).toBeNull();
  });

  it("returns to the live end without animating when reduced motion is preferred", async () => {
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: query.includes("prefers-reduced-motion"),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(() => false),
      }),
    });

    try {
      harness.state.messages = [
        { id: "u-1", parentId: null, role: "user", content: "An older question" },
        { id: "a-1", parentId: "u-1", role: "assistant", content: "An older answer" },
      ];
      const { container } = render(
        <StudioRuntimeProvider>
          <ChatStage />
        </StudioRuntimeProvider>,
      );

      const viewport = container.querySelector(".chat__scroll") as HTMLDivElement;
      Object.defineProperty(viewport, "scrollHeight", { configurable: true, value: 1200 });
      Object.defineProperty(viewport, "clientHeight", { configurable: true, value: 400 });
      Object.defineProperty(viewport, "scrollTop", { configurable: true, value: 800, writable: true });
      viewport.dispatchEvent(new Event("wheel", { bubbles: true }));
      fireEvent.scroll(viewport);
      const scrollTo = vi.fn();
      Object.defineProperty(viewport, "scrollTo", { configurable: true, value: scrollTo });
      viewport.scrollTop = 200;
      fireEvent.scroll(viewport);

      const latestButton = await screen.findByRole("button", { name: /latest/i });
      fireEvent.click(latestButton);

      expect(scrollTo).toHaveBeenCalledWith({ top: 1200, behavior: "auto" });
    } finally {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      });
    }
  });

  it("lets a keyboard reader reach the pill and press it without stealing focus", async () => {
    harness.state.messages = [
      { id: "u-1", parentId: null, role: "user", content: "An older question" },
      { id: "a-1", parentId: "u-1", role: "assistant", content: "An older answer" },
      { id: "u-2", parentId: "a-1", role: "user", content: "A new question" },
      { id: "a-2", parentId: "u-2", role: "assistant", content: "A live answer" },
    ];
    harness.state.streaming = true;
    const { container } = render(
      <StudioRuntimeProvider>
        <ChatStage />
      </StudioRuntimeProvider>,
    );

    // A reader is typing in the composer when the pill appears.
    const textbox = screen.getByRole("textbox");
    textbox.focus();
    expect(textbox).toHaveFocus();

    const viewport = container.querySelector(".chat__scroll") as HTMLDivElement;
    Object.defineProperty(viewport, "scrollHeight", { configurable: true, value: 1200 });
    Object.defineProperty(viewport, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(viewport, "scrollTop", { configurable: true, value: 800, writable: true });
    viewport.dispatchEvent(new Event("wheel", { bubbles: true }));
    fireEvent.scroll(viewport);
    const scrollTo = vi.fn();
    Object.defineProperty(viewport, "scrollTo", { configurable: true, value: scrollTo });
    viewport.scrollTop = 200;
    fireEvent.scroll(viewport);

    const pill = await screen.findByRole("button", { name: /latest/i });
    // Mounting the pill never moves focus away from where the reader was.
    expect(pill).not.toHaveFocus();
    expect(textbox).toHaveFocus();

    // It is a real button: focusable and pressable with the keyboard.
    pill.focus();
    expect(pill).toHaveFocus();
    fireEvent.keyDown(pill, { key: "Enter" });
    fireEvent.click(pill);
    expect(scrollTo).toHaveBeenCalled();
  });

  it("keeps the pill free of any pulse so reduced-motion users see a still control", async () => {
    // The pill's only motion is the scroll it triggers; it carries no
    // animation of its own, which is what the theme's reduced-motion block
    // would otherwise have to neutralise.
    const themeCss = await import("../../styles/theme.css?raw");
    const start = themeCss.default.indexOf(".chat__latest {");
    const block = themeCss.default.slice(start, themeCss.default.indexOf("}", start));
    expect(block).not.toMatch(/animation\s*:/);
  });

  it("renders the failure as an error surface instead of an empty chat", () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    harness.state.messages = FAILED_TURN;

    const { container } = render(
      <StudioRuntimeProvider>
        <ChatStage />
      </StudioRuntimeProvider>,
    );

    expect(container.querySelector(".chat--empty")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("The MCP server is unreachable.");
    expect(container.textContent).toContain("list the jobs");
    expect(container.textContent).toContain("req-1");
    expect(errorLog).not.toHaveBeenCalled();
  });

  it("keeps the composer usable after a failed turn so the question can be retried", () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    harness.state.messages = FAILED_TURN;

    render(
      <StudioRuntimeProvider>
        <ChatStage />
      </StudioRuntimeProvider>,
    );

    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
    expect(screen.getByRole("textbox")).toBeInTheDocument();
    expect(errorLog).not.toHaveBeenCalled();
  });

  it("docks the records lens when the palette runs /records", () => {
    harness.state.openPanel.mockClear();

    render(
      <StudioRuntimeProvider>
        <ChatStage />
      </StudioRuntimeProvider>,
    );

    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "/records" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(harness.state.openPanel).toHaveBeenCalledWith("records");
  });

  it("docks the decision brief when the palette runs /brief", () => {
    harness.state.openPanel.mockClear();

    render(
      <StudioRuntimeProvider>
        <ChatStage />
      </StudioRuntimeProvider>,
    );

    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "/brief" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(harness.state.openPanel).toHaveBeenCalledWith("brief");
  });

  describe("mainstage title bar (#737)", () => {
    function renderWithTurn() {
      harness.state.messages = [
        { id: "u-1", parentId: null, role: "user", content: "A question" },
        { id: "a-1", parentId: "u-1", role: "assistant", content: "An answer" },
      ];
      return render(
        <StudioRuntimeProvider>
          <ChatStage />
        </StudioRuntimeProvider>,
      );
    }

    it("names the inquiry in the bar above the thread", () => {
      harness.state.brief = { product_name: "Invoice sweep" };
      const { container } = renderWithTurn();

      expect(screen.getByRole("heading", { name: "Invoice sweep" })).toBeInTheDocument();
      expect(container.querySelector(".mainstage__bar")).not.toBeNull();
    });

    it("falls back to the job statement, then to a plain name", () => {
      harness.state.brief = { job_statement: "Get invoices out the door" };
      const { unmount } = renderWithTurn();
      expect(
        screen.getByRole("heading", { name: "Get invoices out the door" }),
      ).toBeInTheDocument();
      unmount();

      harness.state.brief = null;
      renderWithTurn();
      expect(screen.getByRole("heading", { name: "This conversation" })).toBeInTheDocument();
    });

    it("flags a simulated canvas in the bar, not the transcript", () => {
      harness.state.brief = { product_name: "Invoice sweep" };
      harness.state.canvas = { source: "seed", jobs: [], outcomes: [] };
      const { container } = renderWithTurn();

      const chip = container.querySelector(".mainstage__provenance");
      expect(chip).not.toBeNull();
      expect(chip?.textContent).toBe("DEMO");
      expect(container.querySelector(".conversation .mainstage__provenance")).toBeNull();
    });

    it("shows no provenance chip when the canvas is the person's own", () => {
      harness.state.brief = { product_name: "Invoice sweep" };
      harness.state.canvas = null;
      const { container } = renderWithTurn();

      expect(container.querySelector(".mainstage__provenance")).toBeNull();
    });
  });

  describe("the assistant-ui thread frame (#993)", () => {
    it("renders the empty stage through the Element's root and viewport", () => {
      harness.state.messages = [];
      const { container } = render(
        <StudioRuntimeProvider>
          <ChatStage />
        </StudioRuntimeProvider>,
      );

      expect(container.querySelectorAll("[data-aui-thread-root]")).toHaveLength(1);
      expect(container.querySelectorAll(".chat__scroll")).toHaveLength(1);
      // The hero and the composer share the Element's welcome slot, and the
      // composer is reachable without a second frame.
      expect(container.querySelector(".chat__welcome")).not.toBeNull();
      expect(screen.getByRole("textbox")).toBeInTheDocument();
    });

    it("mounts one thread root and one viewport for a populated thread", () => {
      harness.state.messages = [
        { id: "u-1", parentId: null, role: "user", content: "A question" },
        { id: "a-1", parentId: "u-1", role: "assistant", content: "An answer" },
      ];
      const { container } = render(
        <StudioRuntimeProvider>
          <ChatStage />
        </StudioRuntimeProvider>,
      );

      // The old hand-built frame is gone: no second root or viewport remains.
      expect(container.querySelectorAll("[data-aui-thread-root]")).toHaveLength(1);
      expect(container.querySelectorAll(".chat__scroll")).toHaveLength(1);
      expect(container.querySelector(".chat__dock")).not.toBeNull();
    });
  });
});

describe("ChatStage /interview", () => {
  afterEach(() => {
    harness.state.messages = [];
    vi.mocked(harness.state.importInterview).mockReset();
    vi.mocked(harness.state.pushNotice).mockReset();
    vi.mocked(harness.state.sendMessage).mockClear();
  });

  function noticeText(): string {
    return vi
      .mocked(harness.state.pushNotice)
      .mock.calls.map((call) => call[0])
      .join("\n");
  }

  it("refuses with a reason when no transcript is attached", async () => {
    harness.state.messages = [
      { id: "u-1", parentId: null, role: "user", content: "An earlier question" },
    ];
    render(
      <StudioRuntimeProvider>
        <ChatStage />
      </StudioRuntimeProvider>,
    );

    const composer = screen.getByRole("textbox", { name: /message the studio/i });
    fireEvent.change(composer, { target: { value: "/interview" } });
    fireEvent.keyDown(composer, { key: "Enter" });

    await waitFor(() =>
      expect(noticeText()).toMatch(/Attach a transcript first, then run `\/interview`/i),
    );
    expect(harness.state.importInterview).not.toHaveBeenCalled();
  });

  it("hands the attached transcript to the importer, not to the model", async () => {
    harness.state.messages = [
      { id: "u-1", parentId: null, role: "user", content: "An earlier question" },
    ];
    vi.mocked(harness.state.importInterview).mockResolvedValue({
      interview: { id: "iv-1", title: "notes", participant_label: "Participant" },
      quote_count: 2,
    });
    const { container } = render(
      <StudioRuntimeProvider>
        <ChatStage />
      </StudioRuntimeProvider>,
    );

    const file = new File(["**Ana:** hello there."], "notes.md", { type: "text/markdown" });
    fireEvent.drop(container.querySelector(".composer") as HTMLElement, {
      dataTransfer: { types: ["Files"], files: [file] },
    });
    expect(await screen.findByText("notes.md")).toBeInTheDocument();

    const composer = screen.getByRole("textbox", { name: /message the studio/i });
    fireEvent.change(composer, { target: { value: "/interview" } });
    fireEvent.keyDown(composer, { key: "Enter" });

    await waitFor(() => expect(harness.state.importInterview).toHaveBeenCalledTimes(1));
    expect(harness.state.importInterview).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "notes",
        filename: "notes.md",
        format: "md",
        participant: "Participant",
      }),
    );
    expect(noticeText()).toMatch(/Imported \*\*notes\*\* as an interview with 2 quotes/i);
    // The attachment is imported, not also sent to the model as a chat turn.
    expect(harness.state.sendMessage).not.toHaveBeenCalled();
  });

  it("shows the importer's refusal in the thread with the filename", async () => {
    harness.state.messages = [
      { id: "u-1", parentId: null, role: "user", content: "An earlier question" },
    ];
    vi.mocked(harness.state.importInterview).mockRejectedValue(
      Object.assign(new Error("broken.vtt: line 3: malformed cue timing"), {
        error: { code: "validation", message: "broken.vtt: line 3: malformed cue timing" },
        status: 422,
      }),
    );
    const { container } = render(
      <StudioRuntimeProvider>
        <ChatStage />
      </StudioRuntimeProvider>,
    );

    const file = new File(["WEBVTT"], "broken.vtt", { type: "text/vtt" });
    fireEvent.drop(container.querySelector(".composer") as HTMLElement, {
      dataTransfer: { types: ["Files"], files: [file] },
    });
    await screen.findByText("broken.vtt");

    const composer = screen.getByRole("textbox", { name: /message the studio/i });
    fireEvent.change(composer, { target: { value: "/interview" } });
    fireEvent.keyDown(composer, { key: "Enter" });

    await waitFor(() =>
      expect(noticeText()).toMatch(
        /Could not import \*\*broken\.vtt\*\*: broken\.vtt: line 3: malformed cue timing/i,
      ),
    );
  });

  const REFERENCE_BRIEF = {
    product_name: "Reference canvas",
    target_user: "A first-time founder",
    job_statement: "Decide what to build next",
    core_problem: "No idea which problem is worth solving",
    starter_reference: {
      id: "yc-rfs-winter-2027",
      title: "Compliance for small clinics",
      source_label: "YC RFS",
      source_url: "https://www.ycombinator.com/rfs",
      batch: "Winter 2027",
    },
  };

  function renderWithThread() {
    harness.state.messages = [
      { id: "u-1", parentId: null, role: "user", content: "Where do I start?" },
    ];
    return render(
      <StudioRuntimeProvider>
        <ChatStage />
      </StudioRuntimeProvider>,
    );
  }

  it("names the starter reference above the thread, with its source", () => {
    harness.state.brief = REFERENCE_BRIEF;

    renderWithThread();

    const strip = screen.getByRole("group", { name: "Starter reference" });
    expect(strip).toHaveTextContent("YC RFS · Winter 2027");
    expect(strip).toHaveTextContent("Compliance for small clinics");
    const link = screen.getByRole("link", { name: "Source" });
    expect(link).toHaveAttribute("href", "https://www.ycombinator.com/rfs");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getByRole("button", { name: "Try another reference" })).toHaveAttribute(
      "type",
      "button",
    );
    expect(screen.getByRole("button", { name: "Start with my own context" })).toHaveAttribute(
      "type",
      "button",
    );
  });

  it("never shows reference mode on a brief the person wrote", () => {
    harness.state.brief = { ...REFERENCE_BRIEF, starter_reference: undefined };

    renderWithThread();

    expect(screen.queryByRole("group", { name: "Starter reference" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Start with my own context" })).toBeNull();
  });

  it("shows reference mode before the thread has any messages", () => {
    harness.state.brief = REFERENCE_BRIEF;

    render(
      <StudioRuntimeProvider>
        <ChatStage />
      </StudioRuntimeProvider>,
    );

    const strip = screen.getByRole("group", { name: "Starter reference" });
    expect(strip).toHaveTextContent("Compliance for small clinics");
    expect(screen.getByRole("button", { name: "Start with my own context" })).toBeInTheDocument();
  });

  it("reopens the interview to try another reference", () => {
    harness.state.brief = REFERENCE_BRIEF;
    harness.state.canvas = { source: "local", jobs: [], steps: [], outcomes: [], evidence: [] };

    renderWithThread();
    fireEvent.click(screen.getByRole("button", { name: "Try another reference" }));

    expect(harness.state.openSetup).toHaveBeenCalledTimes(1);
    // Nothing on the canvas is touched until the person leaves the reference.
    expect(harness.state.deleteJob).not.toHaveBeenCalled();
    expect(harness.state.saveBrief).not.toHaveBeenCalled();
  });

  it("deletes only the reference's records and opens the person's own context", async () => {
    harness.state.brief = REFERENCE_BRIEF;
    harness.state.canvas = {
      source: "local",
      jobs: [{ id: "REF-yc-rfs-winter-2027-job-1" }, { id: "JOB-1" }],
      steps: [],
      outcomes: [{ id: "REF-yc-rfs-winter-2027-outcome-1" }, { id: "O-1" }],
      evidence: [],
    };

    renderWithThread();
    fireEvent.click(screen.getByRole("button", { name: "Start with my own context" }));

    await waitFor(() => expect(harness.state.openSetup).toHaveBeenCalledTimes(1));
    expect(harness.state.deleteJob).toHaveBeenCalledWith("REF-yc-rfs-winter-2027-job-1");
    expect(harness.state.deleteOutcome).toHaveBeenCalledWith(
      "REF-yc-rfs-winter-2027-outcome-1",
    );
    expect(harness.state.deleteJob).not.toHaveBeenCalledWith("JOB-1");
    expect(harness.state.deleteOutcome).not.toHaveBeenCalledWith("O-1");
    expect(harness.state.saveBrief).toHaveBeenCalledTimes(1);
    const saved = harness.state.saveBrief.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(saved).not.toHaveProperty("starter_reference");
    expect(saved.product_name).toBe("Reference canvas");
  });
});
