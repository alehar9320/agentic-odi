import type { ReactNode } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("../../updater", () => ({
  useUpdateSnapshot: vi.fn(),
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

vi.mock("../../state/StudioContext", () => ({
  useStudio: vi.fn(),
}));

import { StudioRuntimeProvider } from "../../assistant/StudioRuntime";
import { registerComposer } from "../../lib/composerFocus";
import { LOCAL_MODE_LABEL } from "../../lib/brand";
import { useStudio } from "../../state/StudioContext";
import { SettingsProvider } from "../../state/settings/SettingsContext";
import { useUpdateSnapshot } from "../../updater";
import type { UpdateSnapshot } from "../../updater/types";
import { LeftDrawer, type LeftDrawerProps } from "./LeftDrawer";

const stubContext = (overrides: Record<string, unknown> = {}) => ({
  conversationId: null,
  conversations: [],
  llmHealth: { healthy: true, message: "ok" },
  probeRetry: { state: "closed", retryInMs: 0 },
  messages: [],
  canvas: null,
  memory: [],
  segments: [],
  detail: null,
  brief: null,
  sidecarReachable: null,
  streaming: false,
  openConversation: vi.fn(),
  deleteConversation: vi.fn(async () => true),
  renameConversation: vi.fn(async () => true),
  refreshConversations: vi.fn(),
  startNewThread: vi.fn(),
  sendMessage: vi.fn(),
  regenerateFrom: vi.fn(),
  editFrom: vi.fn(),
  switchBranch: vi.fn(),
  respondToApproval: vi.fn(),
  stopStreaming: vi.fn(),
  queue: null,
  unreadSignalCount: 0,
  openPanel: vi.fn(),
  closePanel: vi.fn(),
  activePanel: null,
  openCustomize: vi.fn(),
  closeCustomize: vi.fn(),
  customizeOpen: false,
  closeSetup: vi.fn(),
  openSetup: vi.fn(),
  setupOpen: false,
  pushToast: vi.fn(),
  saveSettings: vi.fn(),
  settings: { base_url: "", api_key: "", model_name: "", mcp_url: "", theme: "dark" },
  ...overrides,
});

function renderDrawer(props: Partial<LeftDrawerProps> = {}) {
  const defaultProps: LeftDrawerProps = {
    open: true,
    isMobile: false,
    onClose: vi.fn(),
    onHome: vi.fn(),
    onNew: vi.fn(),
    onChangelog: vi.fn(),
    ...props,
  };
  const wrap = (ui: ReactNode) => (
    <SettingsProvider>
      <StudioRuntimeProvider>{ui}</StudioRuntimeProvider>
    </SettingsProvider>
  );
  const view = render(wrap(<LeftDrawer {...defaultProps} />));
  return {
    ...view,
    defaultProps,
    rerenderDrawer: (nextProps: Partial<LeftDrawerProps> = {}) =>
      view.rerender(wrap(<LeftDrawer {...defaultProps} {...nextProps} />)),
  };
}

/**
 * A row's one overflow menu: open it, then pick the action by its name.
 */
function chooseRowAction(label: string, action: "Rename" | "Delete") {
  const trigger = screen.getByRole("button", { name: `More actions for ${label}` });
  // Radix opens the menu on pointerdown; a click alone does nothing.
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
  fireEvent.click(within(screen.getByRole("menu")).getByRole("menuitem", { name: action }));
}

function StudioBar(props: Pick<LeftDrawerProps, "onHome" | "onNew" | "onChangelog">) {
  return (
    <SettingsProvider>
      <StudioRuntimeProvider>
        <LeftDrawer open isMobile={false} onClose={() => {}} {...props} />
      </StudioRuntimeProvider>
    </SettingsProvider>
  );
}

const stubSnapshot = (overrides: Partial<UpdateSnapshot> = {}): UpdateSnapshot => ({
  phase: "up-to-date",
  currentVersion: "0.12.0",
  available: null,
  progress: null,
  lastCheckedAt: null,
  lastSuccessfulCheckAt: null,
  actions: [],
  installed: false,
  pendingInstall: false,
  error: null,
  autoCheck: true,
  skippedVersion: null,
  dismissedVersion: null,
  ...overrides,
});

// Every describe below renders the drawer, which reads the updater snapshot.
// Stubbing it once here keeps each describe independent of test order.
beforeEach(() => {
  vi.mocked(useUpdateSnapshot).mockReturnValue(stubSnapshot() as never);
});

async function openStudioMenu() {
  const trigger = screen.getByRole("button", { name: /studio menu/i });
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
  return screen.findByRole("menu");
}

describe("LeftDrawer", () => {
  let restoreMocks: (() => void) | null = null;

  beforeEach(() => {
    vi.mocked(useUpdateSnapshot).mockReturnValue(stubSnapshot() as never);
  });

  afterEach(() => {
    restoreMocks?.();
    restoreMocks = null;
    vi.useRealTimers();
  });

  it("renders Odi at 32×32, marks home, and hides the wordmark", () => {
    vi.mocked(useStudio).mockReturnValue(stubContext() as never);
    const { container } = render(
      <StudioBar onHome={() => {}} onNew={() => {}} onChangelog={() => {}} />
    );
    const svg = container.querySelector(".brand__mark svg");
    expect(svg?.getAttribute("width")).toBe("32");
    expect(svg?.getAttribute("height")).toBe("32");
    // The mascot is the vector mark, not a filled house glyph.
    expect(svg?.querySelectorAll("ellipse").length).toBeGreaterThan(0);
    expect(svg?.getAttribute("data-filled")).toBeNull();
    const homeButton = container.querySelector(".brand--home");
    expect(homeButton?.getAttribute("aria-current")).toBe("page");
    expect(homeButton?.textContent).not.toContain("Living Studio");
  });

  it("renders the mascot without aria-current when not on home", () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({ messages: [{ id: "m-1", role: "user", content: "hi" }] }) as never,
    );
    const { container } = render(
      <StudioBar onHome={() => {}} onNew={() => {}} onChangelog={() => {}} />
    );
    const svg = container.querySelector(".brand__mark svg");
    expect(svg?.getAttribute("data-filled")).toBeNull();
    const homeButton = container.querySelector(".brand--home");
    expect(homeButton?.getAttribute("aria-current")).toBeNull();
  });

  it("populates persistent Studio actions in the empty state and supports collapsing", async () => {
    const onClose = vi.fn();
    const openPanel = vi.fn();
    const openCustomize = vi.fn();
    const onChangelog = vi.fn();
    vi.mocked(useStudio).mockReturnValue(
      stubContext({ openPanel, openCustomize }) as never,
    );

    renderDrawer({ onClose, onChangelog });

    expect(screen.getByText("No conversations yet.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start a new thread" })).toBeDisabled();
    // Secondary actions stay tucked inside the Studio menu until requested.
    expect(screen.queryByRole("menuitem", { name: /customize connectors/i })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: /export.*markdown/i })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "What changed: no unread signals" }));
    expect(openPanel).toHaveBeenCalledWith("catchup");

    fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    expect(openPanel).toHaveBeenCalledWith("settings");

    const menu = await openStudioMenu();
    fireEvent.click(within(menu).getByRole("menuitem", { name: /customize connectors/i }));
    expect(openCustomize).toHaveBeenCalledOnce();

    const menuAgain = await openStudioMenu();
    fireEvent.click(within(menuAgain).getByRole("menuitem", { name: /what's new/i }));
    expect(onChangelog).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole("button", { name: "Hide navigation" }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("orders top actions before Conversations and anchors Settings at the bottom dock", () => {
    vi.mocked(useStudio).mockReturnValue(stubContext() as never);
    renderDrawer();

    const newThread = screen.getByRole("button", { name: "Start a new thread" });
    const whatChanged = screen.getByRole("button", { name: "What changed: no unread signals" });
    const conversations = screen.getByRole("region", { name: "Conversations" });
    const settings = screen.getByRole("button", { name: "Open settings" });
    const studioMenu = screen.getByRole("button", { name: "Studio menu" });

    expect(newThread.compareDocumentPosition(whatChanged) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(whatChanged.compareDocumentPosition(conversations) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(conversations.compareDocumentPosition(settings) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(conversations.compareDocumentPosition(studioMenu) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("offers Browse problem spaces after the setup entry and opens the intro conversation", () => {
    const openSetup = vi.fn();
    vi.mocked(useStudio).mockReturnValue(stubContext({ openSetup }) as never);
    renderDrawer();

    const setup = screen.getByRole("button", { name: /start with you and your team/i });
    const browse = screen.getByRole("button", { name: "Browse problem spaces" });

    expect(setup.compareDocumentPosition(browse) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.click(browse);
    expect(openSetup).toHaveBeenCalledWith();
  });

  it("labels the model health control with its state and message", () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        llmHealth: { healthy: false, message: "No model is reachable." },
        settings: {
          base_url: "https://model.example.com/v1",
          api_key: "k",
          model_name: "gpt-5",
          mcp_url: "",
          theme: "dark",
        },
        openPanel: vi.fn(),
      }) as never,
    );
    render(<StudioBar onHome={() => {}} onNew={() => {}} onChangelog={() => {}} />);

    expect(
      screen.getByRole("button", { name: /model status: local mode\. no model is reachable\./i }),
    ).toBeInTheDocument();
  });

  it("says the device is answering before any probe has run", () => {
    // #309: an unconfigured browser is a fact about the settings, not a failure
    // to be discovered. The bar tells it plainly with healthy still unknown.
    vi.mocked(useStudio).mockReturnValue(
      stubContext({ llmHealth: { healthy: null, message: "" } }) as never,
    );
    render(<StudioBar onHome={() => {}} onNew={() => {}} onChangelog={() => {}} />);

    // #698 D35: the not-yet-measured case reads the same canonical phrase as the
    // measured one, so the bar cannot drift into a synonym of its own.
    const control = screen.getByRole("button", {
      name: /model status: local mode\. answering from your device\. no model connected\./i,
    });
    expect(control).toBeInTheDocument();
    // The bar prints the canonical phrase and nothing else; textContent, not a
    // substring matcher, so a second phrase beside it cannot pass.
    expect(control.textContent).toBe(LOCAL_MODE_LABEL);
  });

  it("reads a live model through the sidecar as live", () => {
    // The shipped desktop default points the browser at the sidecar's own proxy, which
    // is not an endpoint the bar can judge from settings alone. When the sidecar vouches
    // for the model, that answer outranks the guess.
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        llmHealth: { healthy: true, message: "qwen3 is answering." },
        sidecarReachable: true,
        settings: {
          base_url: "http://localhost:8001/v1",
          api_key: "local",
          model_name: "qwen3:8b",
          mcp_url: "",
          theme: "dark",
        },
      }) as never,
    );
    render(<StudioBar onHome={() => {}} onNew={() => {}} onChangelog={() => {}} />);

    expect(
      screen.getByRole("button", { name: /model status: live\. qwen3 is answering\./i }),
    ).toBeInTheDocument();
  });

  it("shows a retry countdown, not a spinner, while the breaker is open (#536)", () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        llmHealth: { healthy: false, message: "The model did not answer." },
        probeRetry: { state: "open", retryInMs: 240_000 },
      }) as never,
    );
    render(<StudioBar onHome={() => {}} onNew={() => {}} onChangelog={() => {}} />);

    expect(
      screen.getByRole("button", { name: /model status: retrying in 4 min\./i }),
    ).toBeInTheDocument();
  });

  it("spins only for a connection somebody is trying to make", () => {
    // Keyless Ollama on the laptop: configured, not yet measured.
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        llmHealth: { healthy: null, message: "Health not checked yet." },
        settings: {
          base_url: "http://127.0.0.1:11434/v1",
          api_key: "",
          model_name: "qwen3:8b",
          mcp_url: "",
          theme: "dark",
        },
      }) as never,
    );
    render(<StudioBar onHome={() => {}} onNew={() => {}} onChangelog={() => {}} />);

    expect(
      screen.getByRole("button", { name: /model status: connecting\. health not checked yet\./i }),
    ).toBeInTheDocument();
  });

  it("says a local endpoint is not reachable from a hosted page", () => {
    // #804: a hosted page cannot reach a private endpoint, so the bar says why.
    const originalLocation = window.location;
    Object.defineProperty(window, "location", {
      configurable: true,
      get() {
        return new Proxy(originalLocation, {
          get(target, prop) {
            if (prop === "hostname") return "studio.example.com";
            return Reflect.get(target, prop);
          },
        });
      },
    });
    try {
      vi.mocked(useStudio).mockReturnValue(
        stubContext({
          llmHealth: { healthy: null, message: "" },
          settings: {
            base_url: "http://127.0.0.1:11434/v1",
            api_key: "",
            model_name: "qwen3:8b",
            mcp_url: "",
            theme: "dark",
          },
        }) as never,
      );
      render(<StudioBar onHome={() => {}} onNew={() => {}} onChangelog={() => {}} />);

      expect(
        screen.getByRole("button", {
          name: /model status: connecting\. local endpoint, not reachable from this page/i,
        }),
      ).toBeInTheDocument();
    } finally {
      Object.defineProperty(window, "location", { value: originalLocation, configurable: true });
    }
  });

  it("keeps the brand mark decorative and labels the home control in text", () => {
    vi.mocked(useStudio).mockReturnValue(stubContext() as never);
    const { container } = render(
      <StudioBar onHome={() => {}} onNew={() => {}} onChangelog={() => {}} />
    );
    expect(container.querySelector(".brand__mark")?.getAttribute("aria-hidden")).toBe("true");
    expect(container.querySelector(".brand--home")?.getAttribute("aria-label")).toBe("Living Studio, go to home");
  });

  it("switches to the light theme from the Studio menu", async () => {
    const saveSettings = vi.fn();
    vi.mocked(useStudio).mockReturnValue(stubContext({ saveSettings }) as never);
    render(
      <StudioBar onHome={() => {}} onNew={() => {}} onChangelog={() => {}} />
    );

    const menu = await openStudioMenu();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Switch to light theme" }));

    expect(saveSettings).toHaveBeenCalledWith(expect.objectContaining({ theme: "light" }));
  });

  it("exports the conversation as Markdown from the Studio menu", async () => {
    const origCreate = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
    const origRevoke = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
    const createObjectURL = vi.fn(() => "blob:conversation");
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", {
      value: createObjectURL,
      configurable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      value: revokeObjectURL,
      configurable: true,
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    restoreMocks = () => {
      click.mockRestore();
      if (origCreate) {
        Object.defineProperty(URL, "createObjectURL", origCreate);
      } else {
        delete (URL as { createObjectURL?: unknown }).createObjectURL;
      }
      if (origRevoke) {
        Object.defineProperty(URL, "revokeObjectURL", origRevoke);
      } else {
        delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
      }
    };

    const pushToast = vi.fn();
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        pushToast,
        messages: [
          { role: "user", content: "Show me the top outcomes." },
          { role: "assistant", content: "Here they are." },
        ],
      }) as never,
    );

    render(<StudioBar onHome={() => {}} onNew={() => {}} onChangelog={() => {}} />);
    const menu = await openStudioMenu();
    vi.useFakeTimers();
    fireEvent.click(within(menu).getByRole("menuitem", { name: /export.*markdown/i }));

    expect(createObjectURL).toHaveBeenCalledOnce();
    expect(click).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(0);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:conversation");
    // The confirmation names the file that was written, dated to the export day.
    expect(pushToast).toHaveBeenCalledWith(
      "success",
      `Exported agentic-odi-conversation-${new Date().toISOString().slice(0, 10)}.md`,
    );
  });

  it("puts the unread count in the bell's accessible name and opens the inbox", () => {
    const openPanel = vi.fn();
    vi.mocked(useStudio).mockReturnValue(
      stubContext({ unreadSignalCount: 3, openPanel }) as never,
    );
    const { getByRole } = render(
      <StudioBar onHome={() => {}} onNew={() => {}} onChangelog={() => {}} />
    );

    const bell = getByRole("button", { name: "What changed: 3 unread" });
    expect(bell.textContent).toContain("3");
    expect(bell.querySelector(".bell-badge")?.getAttribute("aria-hidden")).toBeNull();
    fireEvent.click(bell);

    expect(openPanel).toHaveBeenCalledWith("catchup");
  });

  it("says the inbox is empty instead of showing a zero badge", () => {
    vi.mocked(useStudio).mockReturnValue(stubContext({ unreadSignalCount: 0 }) as never);
    render(<StudioBar onHome={() => {}} onNew={() => {}} onChangelog={() => {}} />);

    const bell = screen.getByRole("button", { name: "What changed: no unread signals" });
    expect(bell.querySelector(".bell-badge")).toBeNull();
  });

  it("announces notification count via polite status outside ShellBar", () => {
    vi.mocked(useStudio).mockReturnValue(stubContext({ unreadSignalCount: 3 }) as never);
    render(<StudioBar onHome={() => {}} onNew={() => {}} onChangelog={() => {}} />);

    expect(screen.getByRole("button", { name: "What changed: 3 unread" })).toBeInTheDocument();
  });

  it("shows the running version in the Studio menu and opens What's New", async () => {
    const onChangelog = vi.fn();
    vi.mocked(useStudio).mockReturnValue(stubContext() as never);
    render(<StudioBar onHome={() => {}} onNew={() => {}} onChangelog={onChangelog} />);

    const menu = await openStudioMenu();
    const item = within(menu).getByRole("menuitem", { name: /what's new.*v0\.12\.0/i });
    fireEvent.click(item);

    expect(onChangelog).toHaveBeenCalledOnce();
  });

  it("says update ready when a restart will finish the job", async () => {
    vi.mocked(useStudio).mockReturnValue(stubContext() as never);
    vi.mocked(useUpdateSnapshot).mockReturnValue(stubSnapshot({ phase: "ready" }) as never);

    render(<StudioBar onHome={() => {}} onNew={() => {}} onChangelog={() => {}} />);

    expect(screen.getByRole("button", { name: "Studio menu, update ready" })).toBeInTheDocument();
    const menu = await openStudioMenu();
    expect(within(menu).getByRole("menuitem", { name: /what's new.*update ready/i })).toBeInTheDocument();
  });

  it("lists recent conversations and refreshes when opening after being closed", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-22T10:00:00Z"));
    const refreshConversations = vi.fn(async () => undefined);
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        refreshConversations,
        conversationId: "c-2",
        conversations: [
          {
            id: "c-2",
            title: "Where does onboarding leak?",
            created_at: "2026-10-22T09:00:00Z",
            updated_at: "2026-10-22T09:59:30Z",
            head_id: null,
            turn_count: 4,
          },
          {
            id: "c-1",
            title: "Price the churn spike",
            created_at: "2026-10-21T09:00:00Z",
            updated_at: "2026-10-21T09:00:00Z",
            head_id: null,
            turn_count: 2,
          },
        ],
      }) as never,
    );
    const { rerenderDrawer } = renderDrawer({ open: false });

    // Collapsed is the rail: Home and the toggle only, no navigation body.
    expect(screen.queryByRole("button", { name: "Start a new thread" })).toBeNull();
    expect(refreshConversations).not.toHaveBeenCalled();

    rerenderDrawer({ open: true });

    const menu = screen.getByLabelText("Recent conversations");
    expect(refreshConversations).toHaveBeenCalledOnce();
    expect(within(menu).getByText("Where does onboarding leak?")).toBeInTheDocument();
    expect(within(menu).getByText("Price the churn spike")).toBeInTheDocument();
    // The relative time is its own <time>, so it is read as a date, and the
    // turn count rides alongside it rather than inside the element.
    const when = within(menu).getByText("Just now");
    expect(when.tagName).toBe("TIME");
    expect(within(menu).getByText(/· 4 turns/)).toBeInTheDocument();
  });

  it("marks the current conversation and loads another when one is chosen", () => {
    const openConversation = vi.fn(async () => undefined);
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        openConversation,
        conversationId: "c-2",
        conversations: [
          {
            id: "c-2",
            title: "Current thread",
            created_at: "2026-10-22T09:00:00Z",
            updated_at: "2026-10-22T09:00:00Z",
            head_id: null,
            turn_count: 1,
          },
          {
            id: "c-1",
            title: "An older thread",
            created_at: "2026-10-21T09:00:00Z",
            updated_at: "2026-10-21T09:00:00Z",
            head_id: null,
            turn_count: 3,
          },
        ],
      }) as never,
    );
    render(<StudioBar onHome={() => {}} onNew={() => {}} onChangelog={() => {}} />);

    const list = screen.getByLabelText("Recent conversations");
    const current = within(list).getByRole("button", { name: /^current thread/i });
    expect(current).toHaveAttribute("aria-current", "true");

    fireEvent.click(within(list).getByRole("button", { name: /^an older thread/i }));

    expect(openConversation).toHaveBeenCalledWith("c-1");
  });

  it("names an untitled thread rather than showing a blank row", () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        conversationId: "c-1",
        conversations: [
          {
            id: "c-1",
            title: "",
            created_at: "2026-10-22T09:00:00Z",
            updated_at: "2026-10-22T09:00:00Z",
            head_id: null,
            turn_count: 0,
          },
        ],
      }) as never,
    );
    render(<StudioBar onHome={() => {}} onNew={() => {}} onChangelog={() => {}} />);

    const list = screen.getByLabelText("Recent conversations");
    expect(within(list).getByRole("button", { name: /^new conversation/i })).toBeInTheDocument();
  });

  it("filters conversations by title and shows No matching conversations when none match", () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        conversationId: "c-1",
        conversations: [
          {
            id: "c-1",
            title: "Where does onboarding leak?",
            created_at: "2026-10-22T09:00:00Z",
            updated_at: "2026-10-22T09:00:00Z",
            head_id: null,
            turn_count: 4,
          },
          {
            id: "c-2",
            title: "Price the churn spike",
            created_at: "2026-10-21T09:00:00Z",
            updated_at: "2026-10-21T09:00:00Z",
            head_id: null,
            turn_count: 2,
          },
        ],
      }) as never,
    );
    render(<StudioBar onHome={() => {}} onNew={() => {}} onChangelog={() => {}} />);

    const searchInput = screen.getByRole("searchbox", { name: "Filter conversations" });
    expect(searchInput).toBeInTheDocument();
    expect(screen.getByText("Where does onboarding leak?")).toBeInTheDocument();
    expect(screen.getByText("Price the churn spike")).toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: "onboarding" } });

    expect(screen.getByText("Where does onboarding leak?")).toBeInTheDocument();
    expect(screen.queryByText("Price the churn spike")).toBeNull();

    fireEvent.change(searchInput, { target: { value: "nonexistent" } });
    expect(screen.getByText("No matching conversations.")).toBeInTheDocument();
  });

  it("pressing Escape inside the filter input clears the filter", () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        conversationId: "c-1",
        conversations: [
          {
            id: "c-1",
            title: "Where does onboarding leak?",
            created_at: "2026-10-22T09:00:00Z",
            updated_at: "2026-10-22T09:00:00Z",
            head_id: null,
            turn_count: 4,
          },
          {
            id: "c-2",
            title: "Price the churn spike",
            created_at: "2026-10-21T09:00:00Z",
            updated_at: "2026-10-21T09:00:00Z",
            head_id: null,
            turn_count: 2,
          },
        ],
      }) as never,
    );
    render(<StudioBar onHome={() => {}} onNew={() => {}} onChangelog={() => {}} />);

    const searchInput = screen.getByRole("searchbox", { name: "Filter conversations" });
    fireEvent.change(searchInput, { target: { value: "onboarding" } });
    expect(screen.queryByText("Price the churn spike")).toBeNull();

    fireEvent.keyDown(searchInput, { key: "Escape" });
    expect(searchInput).toHaveValue("");
    expect(screen.getByText("Price the churn spike")).toBeInTheDocument();
  });

  it("clears the active filter on mobile Escape before the Sheet closes", () => {
    const onClose = vi.fn();
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        conversationId: "c-1",
        conversations: [
          {
            id: "c-1",
            title: "Where does onboarding leak?",
            created_at: "2026-10-22T09:00:00Z",
            updated_at: "2026-10-22T09:00:00Z",
            head_id: null,
            turn_count: 4,
          },
          {
            id: "c-2",
            title: "Price the churn spike",
            created_at: "2026-10-21T09:00:00Z",
            updated_at: "2026-10-21T09:00:00Z",
            head_id: null,
            turn_count: 2,
          },
        ],
      }) as never,
    );
    renderDrawer({ isMobile: true, onClose });

    const searchInput = screen.getByRole("searchbox", { name: "Filter conversations" });
    fireEvent.change(searchInput, { target: { value: "onboarding" } });
    expect(screen.queryByText("Price the churn spike")).toBeNull();

    fireEvent.keyDown(searchInput, { key: "Escape" });

    expect(searchInput).toHaveValue("");
    expect(screen.getByText("Price the churn spike")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("clicking Keyboard shortcuts in the Studio menu calls onShortcuts", async () => {
    const onShortcuts = vi.fn();
    vi.mocked(useStudio).mockReturnValue(stubContext() as never);
    renderDrawer({ onShortcuts });

    const menu = await openStudioMenu();
    fireEvent.click(within(menu).getByRole("menuitem", { name: /keyboard shortcuts/i }));
    expect(onShortcuts).toHaveBeenCalledOnce();
  });
});

describe("LeftDrawer new thread control (#319)", () => {
  const transcript = [
    { id: "t-1", parentId: null, role: "user", content: "Where do I start?" },
    { id: "t-2", parentId: "t-1", role: "assistant", content: "Name the job." },
  ];

  beforeEach(() => {
    vi.mocked(useUpdateSnapshot).mockReturnValue(stubSnapshot() as never);
  });

  function renderBar(overrides: Record<string, unknown> = {}, props: Partial<LeftDrawerProps> = {}) {
    const startNewThread = vi.fn();
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        streaming: false,
        activePanel: null,
        customizeOpen: false,
        setupOpen: false,
        startNewThread,
        ...overrides,
      }) as never,
    );
    const rendered = renderDrawer(props);
    return {
      ...rendered,
      onNew: rendered.defaultProps.onNew,
      onHome: rendered.defaultProps.onHome,
      onClose: rendered.defaultProps.onClose,
      startNewThread,
    };
  }

  it("says the words New thread inside the drawer", () => {
    const { onNew } = renderBar({ messages: transcript });

    const control = screen.getByRole("button", { name: "Start a new thread" });
    expect(control).toHaveTextContent("New thread");
    expect(onNew).not.toHaveBeenCalled();
  });

  it("keeps the mobile drawer at its 300px card width and z-80 instead of the sheet default", () => {
    renderBar({ messages: transcript }, { isMobile: true });

    const dialog = screen.getByRole("dialog", { name: "Studio navigation" });
    expect(dialog).toHaveClass("w-[min(300px,86vw)]", "max-w-[300px]", "z-[80]");
  });

  it("keeps New thread labelled inside the mobile drawer sheet", () => {
    renderBar({ messages: transcript }, { isMobile: true });

    const control = screen.getByRole("button", { name: "Start a new thread" });
    expect(control).toHaveTextContent("New thread");
  });

  it("names in the tooltip what a new thread leaves alone", () => {
    renderBar({ messages: transcript });

    expect(screen.getByRole("button", { name: "Start a new thread" })).toHaveAttribute(
      "title",
      expect.stringContaining("Your jobs, outcomes, and evidence stay."),
    );
  });

  it("disables the control and says the thread is already new", () => {
    const { onNew, startNewThread } = renderBar({ messages: [] });

    const control = screen.getByRole("button", { name: "Start a new thread" });
    expect(control).toBeDisabled();
    const describedBy = control.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy as string)).toHaveTextContent(
      "This thread is already new.",
    );

    fireEvent.click(control);
    expect(onNew).not.toHaveBeenCalled();
    expect(startNewThread).not.toHaveBeenCalled();
  });

  it("stays live on an empty thread when a view is still open to leave", () => {
    // The bar's plus is the documented way out of the first-run setup, so an
    // empty transcript must not switch it off while setup is on screen.
    renderBar({ messages: [], setupOpen: true });

    expect(screen.getByRole("button", { name: "Start a new thread" })).toBeEnabled();
  });

  it("asks before discarding a reply that is still coming", () => {
    const { onNew } = renderBar({ messages: transcript, streaming: true });

    fireEvent.click(screen.getByRole("button", { name: "Start a new thread" }));

    const ask = screen.getByRole("dialog", { name: /stop the reply and start a new thread/i });
    expect(ask).toHaveTextContent("A reply is still coming. Stop it and start a new thread?");
    expect(onNew).not.toHaveBeenCalled();
    expect(ask).toHaveTextContent("Keep writing");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Keep writing" }));
  });

  it("keeps the reply running when the person chooses Keep writing", () => {
    const { onNew } = renderBar({ messages: transcript, streaming: true });

    fireEvent.click(screen.getByRole("button", { name: "Start a new thread" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep writing" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onNew).not.toHaveBeenCalled();
  });

  it("closes the ask on Escape without starting anything and refocuses Start a new thread", () => {
    const { onNew } = renderBar({ messages: transcript, streaming: true });

    fireEvent.click(screen.getByRole("button", { name: "Start a new thread" }));
    // Escape from wherever the focus sits inside the ask — which is the only
    // place it is not trapping anyone.
    fireEvent.keyDown(screen.getByRole("button", { name: "Keep writing" }), { key: "Escape" });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onNew).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Start a new thread" })).toHaveFocus();
  });

  it("clears a stale streaming confirmation when the drawer closes or streaming finishes", () => {
    const { rerenderDrawer } = renderBar({ messages: transcript, streaming: true });

    fireEvent.click(screen.getByRole("button", { name: "Start a new thread" }));
    expect(
      screen.getByRole("dialog", { name: /stop the reply and start a new thread/i }),
    ).toBeInTheDocument();

    vi.mocked(useStudio).mockReturnValue(
      stubContext({ messages: transcript, streaming: false }) as never,
    );
    rerenderDrawer({ open: true });
    expect(
      screen.queryByRole("dialog", { name: /stop the reply and start a new thread/i }),
    ).toBeNull();

    vi.mocked(useStudio).mockReturnValue(
      stubContext({ messages: transcript, streaming: true }) as never,
    );
    rerenderDrawer({ open: true });
    fireEvent.click(screen.getByRole("button", { name: "Start a new thread" }));
    expect(
      screen.getByRole("dialog", { name: /stop the reply and start a new thread/i }),
    ).toBeInTheDocument();

    rerenderDrawer({ open: false });
    rerenderDrawer({ open: true });
    expect(
      screen.queryByRole("dialog", { name: /stop the reply and start a new thread/i }),
    ).toBeNull();
  });

  it("dismisses an open confirmation on mobile Escape before closing mobile navigation", () => {
    const { onClose } = renderBar(
      { messages: transcript, streaming: true },
      { isMobile: true },
    );

    fireEvent.click(screen.getByRole("button", { name: "Start a new thread" }));
    const keepWriting = screen.getByRole("button", { name: "Keep writing" });
    expect(keepWriting).toHaveFocus();

    fireEvent.keyDown(keepWriting, { key: "Escape" });

    expect(
      screen.queryByRole("dialog", { name: /stop the reply and start a new thread/i }),
    ).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Start a new thread" })).toHaveFocus();
  });

  it("stops the stream and starts the thread on the second choice", () => {
    const { onNew } = renderBar({ messages: transcript, streaming: true });

    fireEvent.click(screen.getByRole("button", { name: "Start a new thread" }));
    fireEvent.click(screen.getByRole("button", { name: "Stop and start" }));

    expect(onNew).toHaveBeenCalledWith({ stop: true });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("starts the thread via runtime adapter with one click when nothing is streaming", () => {
    const { startNewThread } = renderBar({ messages: transcript });

    fireEvent.click(screen.getByRole("button", { name: "Start a new thread" }));

    expect(startNewThread).toHaveBeenCalledTimes(1);
    expect(startNewThread).not.toHaveBeenCalledWith({ stop: true });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("home button calls onNew and onHome when clicked on a saved thread", () => {
    const { onNew, onHome } = renderBar({ messages: transcript });

    fireEvent.click(screen.getByRole("button", { name: /go to home/i }));

    expect(onNew).toHaveBeenCalledTimes(1);
    expect(onHome).toHaveBeenCalledTimes(1);
  });

  it("home button opens the ask mid-stream and only Stop and start fires both", () => {
    const { onNew, onHome } = renderBar({ messages: transcript, streaming: true });

    fireEvent.click(screen.getByRole("button", { name: /go to home/i }));

    // Ask is open, and the home control says so
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /go to home/i }).getAttribute("aria-expanded"),
    ).toBe("true");
    expect(onNew).not.toHaveBeenCalled();
    expect(onHome).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /keep writing/i }));
    expect(onNew).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.getByRole("button", { name: /go to home/i }).getAttribute("aria-expanded"),
    ).toBe("false");

    // Re-open and stop
    fireEvent.click(screen.getByRole("button", { name: /go to home/i }));
    fireEvent.click(screen.getByRole("button", { name: /stop and start/i }));
    expect(onNew).toHaveBeenCalledWith({ stop: true });
    expect(onHome).toHaveBeenCalledTimes(1);
  });
});

// Shared by the history tests: one thread, and a drawer with conversations.
const conversation = (id: string, title: string, updatedAt: string, turnCount: number) => ({
  id,
  title,
  created_at: updatedAt,
  updated_at: updatedAt,
  head_id: null,
  turn_count: turnCount,
});

function openHistory(overrides: Record<string, unknown>, props: Partial<LeftDrawerProps> = {}) {
  vi.mocked(useStudio).mockReturnValue(stubContext(overrides) as never);
  const view = renderDrawer(props);
  const list = screen.getByLabelText("Recent conversations");
  return {
    ...view,
    list,
    menu: list,
  };
}

describe("history opens on the thread in view (#694 D11)", () => {
  it("opens on the thread in view, gliding unless motion is reduced, including after async load", () => {
    const scrollIntoView = vi.fn();
    const received: Element[] = [];
    const original = (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      value: function (this: Element, options: ScrollIntoViewOptions) {
        received.push(this);
        scrollIntoView(options);
      },
    });

    const media = (matches: boolean) =>
      vi.fn((query: string) => ({
        matches: query.includes("prefers-reduced-motion") ? matches : false,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }));
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", { configurable: true, value: media(true) });

    try {
      const conversations = [
        conversation("c-2", "The thread on screen", new Date(2026, 9, 22, 9, 0).toISOString(), 2),
        conversation("c-1", "An older thread", new Date(2026, 9, 20, 9, 0).toISOString(), 1),
      ];

      const reduced = openHistory({ conversationId: "c-2", conversations });
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest", behavior: "auto" });
      expect(received[0]).toBe(
        within(reduced.list).getByRole("button", { name: /^the thread on screen/i }),
      );

      reduced.unmount();
      scrollIntoView.mockClear();
      received.length = 0;
      Object.defineProperty(window, "matchMedia", { configurable: true, value: media(false) });

      // Drawer opens before conversations arrive, then scrolls once when loaded.
      const delayed = openHistory({ conversationId: "c-2", conversations: [] });
      expect(scrollIntoView).not.toHaveBeenCalled();

      vi.mocked(useStudio).mockReturnValue(
        stubContext({ conversationId: "c-2", conversations }) as never,
      );
      delayed.rerenderDrawer({ open: true });
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest", behavior: "smooth" });
    } finally {
      if (original === undefined) {
        delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
      } else {
        Object.defineProperty(Element.prototype, "scrollIntoView", {
          configurable: true,
          value: original,
        });
      }
      Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia });
    }
  });
});

describe("history says when and how much (#694 D12)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads when it happened and how many turns it holds", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 22, 10, 0));

    const { menu } = openHistory({
      conversations: [
        conversation("c-1", "Pricing the churn spike", new Date(2026, 9, 22, 8, 0).toISOString(), 6),
      ],
    });

    const when = within(menu).getByText("2h ago");
    expect(when.tagName).toBe("TIME");
    expect(when).toHaveAttribute("dateTime", new Date(2026, 9, 22, 8, 0).toISOString());
    expect(within(menu).getByText(/· 6 turns/)).toBeInTheDocument();
  });

  it("gives a thread with no turns no meta line at all", () => {
    const { menu } = openHistory({
      conversations: [
        conversation("c-1", "A fresh thread", new Date(2026, 9, 22, 9, 0).toISOString(), 0),
      ],
    });

    expect(within(menu).getByText("A fresh thread")).toBeInTheDocument();
    expect(menu.querySelector(".bar__history-meta")).toBeNull();
    expect(within(menu).queryByText(/turns?/)).toBeNull();
  });
});

describe("history is grouped by day (#694 D13)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function groupingOf(row: Element): number {
    let groups = 0;
    for (let node = row.parentElement; node; node = node.parentElement) {
      if (node.getAttribute("role") === "group") {
        groups += 1;
      }
    }
    return groups;
  }

  it("heads the list by day, in order, only where there are rows", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 22, 10, 0));

    const { list } = openHistory({
      conversations: [
        conversation("c-3", "This morning", new Date(2026, 9, 22, 9, 0).toISOString(), 2),
        conversation("c-2", "Last night", new Date(2026, 9, 21, 23, 0).toISOString(), 1),
        conversation("c-1", "Last week", new Date(2026, 9, 15, 9, 0).toISOString(), 3),
      ],
    });

    const headings = Array.from(document.querySelectorAll(".bar__history-day")).map(
      (node) => node.textContent,
    );
    expect(headings).toEqual(["Today", "Yesterday", "Earlier"]);

    expect(screen.getByRole("group", { name: "Today" }).querySelectorAll(".drawer__thread-trigger")).toHaveLength(1);
    expect(screen.getByRole("group", { name: "Yesterday" }).querySelectorAll(".drawer__thread-trigger")).toHaveLength(1);

    // A row sits under exactly one heading, never repeated under two.
    for (const row of list.querySelectorAll(".drawer__thread-trigger")) {
      const group = row.closest('[role="group"]') as HTMLElement;
      expect(group.querySelectorAll(".bar__history-day")).toHaveLength(1);
      expect(groupingOf(row)).toBe(1);
    }
  });

  it("leaves out a day with nothing in it", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 22, 10, 0));

    openHistory({
      conversations: [
        conversation("c-1", "This morning", new Date(2026, 9, 22, 9, 0).toISOString(), 1),
      ],
    });

    expect(screen.getByRole("group", { name: "Today" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Yesterday" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Earlier" })).toBeNull();
  });
});

describe("LeftDrawer delete conversation (#643)", () => {
  const conversations = [
    conversation("c-2", "Current thread", new Date(2026, 9, 22, 9, 0).toISOString(), 4),
    conversation("c-1", "An older thread", new Date(2026, 9, 21, 9, 0).toISOString(), 1),
  ];

  function openHistory(overrides: Record<string, unknown> = {}) {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({ conversationId: "c-2", conversations, ...overrides }) as never,
    );
    render(<StudioBar onHome={() => {}} onNew={() => {}} onChangelog={() => {}} />);
  }

  it("asks before deleting, and says what goes with the thread", () => {
    const deleteConversation = vi.fn(async () => true);
    openHistory({ deleteConversation });

    chooseRowAction("Current thread", "Delete");

    // Nothing is deleted until the ask is answered: the question is not the act.
    expect(deleteConversation).not.toHaveBeenCalled();
    expect(screen.getByRole("group", { name: "Delete Current thread?" })).toHaveTextContent(
      "Delete “Current thread”? Its 4 turns go with it.",
    );
  });

  it("keeps the thread when the confirmation is declined", () => {
    const deleteConversation = vi.fn(async () => true);
    openHistory({ deleteConversation });

    chooseRowAction("Current thread", "Delete");
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));

    expect(deleteConversation).not.toHaveBeenCalled();
    expect(screen.queryByRole("group", { name: "Delete Current thread?" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "More actions for Current thread" }),
    ).toBeInTheDocument();
  });

  it("deletes the thread once when confirmed", async () => {
    const deleteConversation = vi.fn(async () => true);
    openHistory({ deleteConversation });

    chooseRowAction("Current thread", "Delete");
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(deleteConversation).toHaveBeenCalledWith("c-2"));
    expect(deleteConversation).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(screen.queryByRole("group", { name: "Delete Current thread?" })).toBeNull(),
    );
  });

  it("keeps the drawer list open when a thread other than the open one is deleted", async () => {
    const deleteConversation = vi.fn(async () => true);
    openHistory({ deleteConversation });

    chooseRowAction("An older thread", "Delete");
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(deleteConversation).toHaveBeenCalledWith("c-1"));
    expect(screen.getByLabelText("Recent conversations")).toBeInTheDocument();
  });

  it("shows the row again when the delete fails", async () => {
    const deleteConversation = vi.fn(async () => false);
    openHistory({ deleteConversation });

    chooseRowAction("An older thread", "Delete");
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(deleteConversation).toHaveBeenCalledWith("c-1"));
    // A failed delete is not a hidden row: the thread is still there to retry.
    const list = screen.getByLabelText("Recent conversations");
    expect(within(list).getByRole("button", { name: /^an older thread/i })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "More actions for An older thread" }),
    ).toBeInTheDocument();
  });

  it("names an untitled thread in the confirmation rather than quoting nothing", () => {
    openHistory({
      conversations: [conversation("c-9", "", new Date(2026, 9, 22, 9, 0).toISOString(), 0)],
    });

    chooseRowAction("New conversation", "Delete");

    expect(screen.getByRole("group", { name: "Delete New conversation?" })).toHaveTextContent(
      "This cannot be undone.",
    );
  });
});

describe("LeftDrawer rename conversation (#642)", () => {
  const conversations = [
    conversation("c-2", "Current thread", new Date(2026, 9, 22, 9, 0).toISOString(), 4),
    conversation("c-1", "An older thread", new Date(2026, 9, 21, 9, 0).toISOString(), 1),
  ];

  function openHistory(overrides: Record<string, unknown> = {}) {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({ conversationId: "c-2", conversations, ...overrides }) as never,
    );
    render(<StudioBar onHome={() => {}} onNew={() => {}} onChangelog={() => {}} />);
  }

  it("opens an inline editor seeded with the current name", () => {
    const renameConversation = vi.fn(async () => true);
    openHistory({ renameConversation });

    chooseRowAction("Current thread", "Rename");

    expect(screen.getByRole("textbox", { name: "Rename Current thread" })).toHaveValue(
      "Current thread",
    );
    // Nothing is written just by opening the editor.
    expect(renameConversation).not.toHaveBeenCalled();
  });

  it("commits the new name on Enter, once", async () => {
    const renameConversation = vi.fn(async () => true);
    openHistory({ renameConversation });

    chooseRowAction("An older thread", "Rename");
    const input = screen.getByRole("textbox", { name: "Rename An older thread" });
    fireEvent.change(input, { target: { value: "Renamed thread" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(renameConversation).toHaveBeenCalledWith("c-1", "Renamed thread"));
    expect(renameConversation).toHaveBeenCalledOnce();
  });

  it("cancels on Escape and writes nothing", () => {
    const renameConversation = vi.fn(async () => true);
    openHistory({ renameConversation });

    chooseRowAction("An older thread", "Rename");
    const input = screen.getByRole("textbox", { name: "Rename An older thread" });
    fireEvent.change(input, { target: { value: "Thrown away" } });
    fireEvent.keyDown(input, { key: "Escape" });
    // Escape unmounts the input, which fires a last blur; that blur must not
    // commit the name Escape just discarded.
    fireEvent.blur(input);

    expect(renameConversation).not.toHaveBeenCalled();
    const list = screen.getByLabelText("Recent conversations");
    expect(within(list).getByRole("button", { name: /^an older thread/i })).toBeInTheDocument();
  });

  it("treats an unchanged name as no rename at all", () => {
    const renameConversation = vi.fn(async () => true);
    openHistory({ renameConversation });

    chooseRowAction("An older thread", "Rename");
    const input = screen.getByRole("textbox", { name: "Rename An older thread" });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(renameConversation).not.toHaveBeenCalled();
  });

  it("does not write a blank name over the thread", () => {
    const renameConversation = vi.fn(async () => true);
    openHistory({ renameConversation });

    chooseRowAction("An older thread", "Rename");
    const input = screen.getByRole("textbox", { name: "Rename An older thread" });
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(renameConversation).not.toHaveBeenCalled();
  });

  it("renames an untitled thread through the neutral label", () => {
    const renameConversation = vi.fn(async () => true);
    openHistory({
      renameConversation,
      conversations: [conversation("c-9", "", new Date(2026, 9, 22, 9, 0).toISOString(), 0)],
    });

    chooseRowAction("New conversation", "Rename");

    expect(screen.getByRole("textbox", { name: "Rename New conversation" })).toHaveValue("");
  });
});

describe("StudioBar export (#695 D20)", () => {
  const aThread = {
    messages: [{ id: "m-1", parentId: null, role: "user", content: "A question" }],
  };

  beforeEach(() => {
    vi.mocked(useUpdateSnapshot).mockReturnValue(stubSnapshot() as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // The real download path, observed where it leaves the component: one blob
  // URL and one anchor click per export.
  function stubDownload() {
    const createObjectURL = vi.fn(() => "blob:conversation");
    Object.defineProperty(URL, "createObjectURL", {
      value: createObjectURL,
      configurable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", { value: vi.fn(), configurable: true });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    return createObjectURL;
  }

  it("progressively discloses Export → Markdown inside the Studio menu", async () => {
    vi.mocked(useStudio).mockReturnValue(stubContext(aThread) as never);

    render(<StudioBar onHome={() => {}} onNew={() => {}} onChangelog={() => {}} />);

    expect(screen.queryByRole("menuitem", { name: /export.*markdown/i })).toBeNull();
    const menu = await openStudioMenu();
    const item = within(menu).getByRole("menuitem", { name: /export.*markdown/i });
    expect(item).toHaveAttribute("aria-keyshortcuts", "Control+Shift+E Meta+Shift+E");
    expect(screen.getByRole("button", { name: "Commands" })).toHaveAttribute("aria-keyshortcuts", "/");
    expect(item).not.toHaveAttribute("aria-disabled", "true");
  });

  it("exports on Meta/Ctrl+Shift+E when a thread exists even while the menu is closed", () => {
    const createObjectURL = stubDownload();
    vi.mocked(useStudio).mockReturnValue(stubContext(aThread) as never);

    render(<StudioBar onHome={() => {}} onNew={() => {}} onChangelog={() => {}} />);
    fireEvent.keyDown(window, { key: "e", metaKey: true, shiftKey: true });

    expect(createObjectURL).toHaveBeenCalledOnce();
  });

  it("ignores held-key repeats so one press downloads once", () => {
    const createObjectURL = stubDownload();
    vi.mocked(useStudio).mockReturnValue(stubContext(aThread) as never);

    render(<StudioBar onHome={() => {}} onNew={() => {}} onChangelog={() => {}} />);
    fireEvent.keyDown(window, { key: "e", metaKey: true, shiftKey: true, repeat: true });
    expect(createObjectURL).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "e", metaKey: true, shiftKey: true });
    expect(createObjectURL).toHaveBeenCalledOnce();
  });

  it("is inert with nothing to export", async () => {
    const createObjectURL = stubDownload();
    vi.mocked(useStudio).mockReturnValue(stubContext({ messages: [] }) as never);

    render(<StudioBar onHome={() => {}} onNew={() => {}} onChangelog={() => {}} />);

    const menu = await openStudioMenu();
    expect(within(menu).getByRole("menuitem", { name: /export.*markdown/i })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    fireEvent.keyDown(window, { key: "e", ctrlKey: true, shiftKey: true });
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("opens the command palette from the navigation and closes the drawer on mobile", () => {
    vi.mocked(useStudio).mockReturnValue(stubContext() as never);
    const startCommand = vi.fn();
    const unregister = registerComposer({ focus: vi.fn(), startCommand });
    const onClose = vi.fn();
    try {
      renderDrawer({ isMobile: true, onClose });

      fireEvent.click(screen.getByRole("button", { name: "Commands" }));

      expect(startCommand).toHaveBeenCalledOnce();
      expect(onClose).toHaveBeenCalledOnce();
    } finally {
      unregister();
    }
  });

  it("disables Commands and keeps the drawer open when no composer is registered", () => {
    vi.mocked(useStudio).mockReturnValue(stubContext() as never);
    const onClose = vi.fn();
    renderDrawer({ isMobile: true, onClose });

    const button = screen.getByRole("button", { name: "Commands" });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("LeftDrawer collapsed rail", () => {
  beforeEach(() => {
    vi.mocked(useUpdateSnapshot).mockReturnValue({ phase: "idle" } as unknown as UpdateSnapshot);
  });
  afterEach(() => vi.clearAllMocks());

  it("keeps Home in the rail and expands from the toggle", () => {
    vi.mocked(useStudio).mockReturnValue(stubContext() as never);
    const onOpen = vi.fn();
    renderDrawer({ open: false, onOpen });
    expect(screen.getByRole("button", { name: /go to home/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show navigation" }));
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it("goes home and starts a fresh thread from the rail", () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({ messages: [{ id: "m-1", role: "user", content: "hi" }] }) as never,
    );
    const { defaultProps } = renderDrawer({ open: false });
    fireEvent.click(screen.getByRole("button", { name: /go to home/i }));
    expect(defaultProps.onHome).toHaveBeenCalledOnce();
    expect(defaultProps.onNew).toHaveBeenCalledOnce();
  });

  it("asks before stopping a streaming reply, then stops and starts", () => {
    vi.mocked(useStudio).mockReturnValue(stubContext({ streaming: true }) as never);
    const { defaultProps } = renderDrawer({ open: false });
    fireEvent.click(screen.getByRole("button", { name: /go to home/i }));
    expect(defaultProps.onNew).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Stop and start" }));
    expect(defaultProps.onNew).toHaveBeenCalledWith({ stop: true });
    expect(defaultProps.onHome).toHaveBeenCalledOnce();
  });
});

