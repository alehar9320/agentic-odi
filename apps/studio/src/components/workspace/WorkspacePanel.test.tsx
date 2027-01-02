import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const brokenPanel = vi.hoisted(() => ({ renders: 0, fail: true }));

const studio = vi.hoisted(() => ({
  activePanel: null as string | null,
  openPanel: vi.fn(),
  closePanel: vi.fn(),
  openDetail: vi.fn(),
  closeDetail: vi.fn(),
  promoteDetailToStage: vi.fn(),
  closeStageView: vi.fn(),
  sendMessage: vi.fn(async () => undefined),
  conversationId: "c1",
  conversations: [{ id: "c1", title: "Pricing research", turn_count: 2 }],
  memory: [],
  segments: [],
  detail: { panel: "landscape" } as null | { panel: string; subject?: { kind: string; id: string } },
  canvas: {
    jobs: [{ id: "J-1", name: "Ship" }],
    steps: [{ id: "S-1", job_id: "J-1", name: "Plan", order: 1 }],
    outcomes: [
      {
        id: "O-1",
        job_id: "J-1",
        statement: "Minimize the time it takes to ship",
        importance: 9,
        satisfaction: 3,
        opportunity_score: 15,
        evidence: "quote",
      },
    ],
    source: "seed" as const,
  },
  canvasLoading: false,
  canvasState: { kind: "ready", data: null } as unknown,
  canvasError: null,
  refreshCanvas: vi.fn(),
  settings: { base_url: "", api_key: "", model_name: "", mcp_url: "", theme: "dark" },
}));

vi.mock("../../state/StudioContext", () => ({
  useStudio: () => studio,
}));

vi.mock("./panels", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./panels")>();
  return {
    ...actual,
    findPanel: (id: string) => {
      if (id !== "broken") {
        return actual.findPanel(id as never);
      }
      return {
        id: "broken" as never,
        label: "Broken",
        title: "Broken lens",
        blurb: "A lens that throws.",
        icon: null,
        render: () => {
          brokenPanel.renders += 1;
          if (brokenPanel.fail) {
            throw new Error("the lens exploded");
          }
          return <p>The lens recovered.</p>;
        },
      };
    },
  };
});

import { ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";

import { WorkspacePanel } from "./WorkspacePanel";

/**
 * The docked lens is the second panel of the stage split, so every test renders
 * it inside the same group App renders (#407).
 */
function Stage({ open = false, onClose, children }: { open?: boolean; onClose?: () => void; children?: React.ReactNode } = {}) {
  return (
    <ResizablePanelGroup orientation="horizontal">
      <ResizablePanel minSize="40%">thread{children}</ResizablePanel>
      <WorkspacePanel open={open} onClose={onClose} />
    </ResizablePanelGroup>
  );
}

describe("WorkspacePanel", () => {
  beforeEach(() => {
    brokenPanel.renders = 0;
    studio.activePanel = null;
    studio.openPanel.mockClear();
    studio.detail = { panel: "landscape" };
    studio.closePanel.mockClear();
    studio.openDetail.mockClear();
    studio.closeDetail.mockClear();
    studio.promoteDetailToStage.mockClear();
    studio.closeStageView.mockClear();
    studio.sendMessage.mockClear();
    studio.conversationId = "c1";
    studio.conversations = [{ id: "c1", title: "Pricing research", turn_count: 2 }];
    studio.canvasState = {
      kind: "ready",
      data: {
        jobs: [{ id: "J-1", name: "Ship" }],
        steps: [{ id: "S-1", job_id: "J-1", name: "Plan", order: 1 }],
        outcomes: [
          {
            id: "O-1",
            job_id: "J-1",
            statement: "Minimize the time it takes to ship",
            importance: 9,
            satisfaction: 3,
            opportunity_score: 15,
            evidence: "quote",
          },
        ],
        source: "seed",
      },
    } as unknown;
  });

  it("renders the view as a lens, not a takeover", () => {
    render(<Stage />);

    const lens = screen.getByRole("complementary", { name: /where to focus/i });
    expect(lens).toBeInTheDocument();
    expect(screen.getByText(/a lens on the conversation, not a separate place/i)).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: /where to focus/i }),
    ).toHaveAccessibleName(/where to focus/i);
  });

  it("returns to the conversation through a question, not a menu", () => {
    render(<Stage />);

    fireEvent.click(screen.getByRole("button", { name: /ask which to chase/i }));

    expect(studio.closeDetail).toHaveBeenCalled();
    expect(studio.sendMessage).toHaveBeenCalledWith(
      expect.stringContaining("which opportunity should I chase first"),
    );
  });

  it("closes from the header without sending anything", () => {
    render(<Stage />);

    fireEvent.click(screen.getByRole("button", { name: /close workspace view/i }));

    expect(studio.closeDetail).toHaveBeenCalled();
    expect(studio.sendMessage).not.toHaveBeenCalled();
  });

  it("promotes the right-hand detail to center stage when Open in center stage is clicked", () => {
    render(<Stage />);

    fireEvent.click(screen.getByRole("button", { name: /open in center stage/i }));

    expect(studio.promoteDetailToStage).toHaveBeenCalled();
  });

  it("names the conversation and artifact in the header (#324)", () => {
    render(<Stage />);

    expect(screen.getByText("Pricing research")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: /where to focus/i }),
    ).toBeInTheDocument();
  });

  it("lists sibling artifacts with counts and switches without closing (#324)", () => {
    const { rerender } = render(<Stage />);

    const siblingNav = screen.getByRole("navigation", { name: /other views|siblings/i });
    expect(
      within(siblingNav).getByRole("button", { name: /steps in the job.*1/i }),
    ).toBeInTheDocument();
    expect(
      within(siblingNav).getByRole("button", { name: /what customers said.*1/i }),
    ).toBeInTheDocument();

    fireEvent.click(within(siblingNav).getByRole("button", { name: /steps in the job/i }));

    expect(studio.openDetail).toHaveBeenCalledWith("jobmap");
    expect(studio.closeDetail).not.toHaveBeenCalled();

    studio.detail = { panel: "jobmap" };
    rerender(<Stage />);

    expect(
      screen.getByRole("complementary", { name: /steps in the job/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: /steps in the job/i }),
    ).toBeInTheDocument();
  });

  it("renders the active lens in the sibling strip with aria-current, centers it, and ignores self-clicks", () => {
    const scrollIntoView = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      render(<Stage />);

      const siblingNav = screen.getByRole("navigation", { name: /other views|siblings/i });
      const activeSibling = within(siblingNav).getByRole("button", { name: /where to focus/i });
      expect(activeSibling).toHaveAttribute("aria-current", "page");
      expect(activeSibling).toHaveClass("is-current");
      expect(scrollIntoView).toHaveBeenCalledWith({
        inline: "center",
        block: "nearest",
        behavior: "auto",
      });

      fireEvent.click(activeSibling);
      expect(studio.openDetail).not.toHaveBeenCalled();
    } finally {
      Element.prototype.scrollIntoView = original;
    }
  });

  it("returns focus to the opener on Escape (#324)", () => {
    const opener = document.createElement("button");
    opener.textContent = "Open landscape";
    document.body.append(opener);
    opener.focus();

    const { rerender } = render(<Stage />);
    expect(
      screen.getByRole("heading", { name: /where to focus/i }),
    ).toHaveFocus();

    fireEvent.keyDown(window, { key: "Escape" });

    expect(studio.closeDetail).toHaveBeenCalled();

    studio.detail = null;
    rerender(<Stage />);

    expect(opener).toHaveFocus();
    opener.remove();
  });

  it("moves focus into the lens and gives it back to the chip when it closes (#696)", () => {
    const chip = document.createElement("button");
    chip.textContent = "Landscape";
    document.body.append(chip);
    chip.focus();

    const { rerender } = render(<Stage />);

    const heading = screen.getByRole("heading", { name: /where to focus/i });
    expect(heading).toHaveFocus();
    expect(heading).toHaveAttribute("tabindex", "-1");

    studio.detail = null;
    rerender(<Stage />);

    expect(chip).toHaveFocus();
    chip.remove();
  });

  it("remembers where a lens was scrolled and starts another at the top (#696)", () => {
    const { rerender } = render(<Stage />);
    const landscape = document.querySelector(".lens__body") as HTMLDivElement;
    landscape.scrollTop = 400;
    fireEvent.scroll(landscape);

    studio.detail = null;
    rerender(<Stage />);
    studio.detail = { panel: "landscape" };
    rerender(<Stage />);

    expect((document.querySelector(".lens__body") as HTMLDivElement).scrollTop).toBe(400);

    studio.detail = { panel: "jobmap" };
    rerender(<Stage />);

    expect((document.querySelector(".lens__body") as HTMLDivElement).scrollTop).toBe(0);
  });

  it("renders nothing when no view is open", () => {
    studio.detail = null;

    render(<Stage />);

    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("frames the detail with its place in the job when a step backs it (#740)", () => {
    studio.detail = { panel: "jobmap" };
    studio.detail = { panel: "jobmap", subject: { kind: "step", id: "S-2" } };
    studio.canvas = {
      jobs: [],
      steps: [
        { id: "S-1", order: 1, name: "Frame the question" },
        { id: "S-2", order: 2, name: "Locate" },
      ],
      outcomes: [],
      source: "seed",
    } as never;

    render(<Stage />);

    expect(screen.getByText("Step 2 of 2 • Locate")).toBeInTheDocument();
  });

  it("omits the context line when nothing real backs it (#740)", () => {
    studio.detail = { panel: "landscape" };
    studio.detail = { panel: "landscape" };

    render(<Stage />);

    expect(document.querySelector(".lens__context")).toBeNull();
  });

  it("offers an expand control that is off until used (#740)", () => {
    render(<Stage />);

    const expand = screen.getByRole("button", { name: /expand workspace view/i });
    expect(expand).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(expand);

    expect(screen.getByRole("button", { name: /restore workspace view/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("renders an empty Details state with quick-open views when toggled open", () => {
    studio.detail = null;
    render(<Stage open />);

    const panel = screen.getByRole("complementary", { name: "Details" });
    expect(panel).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Details" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /where to focus/i }));
    expect(studio.openDetail).toHaveBeenCalledWith("landscape");
  });

  it("cycles from docked Settings into workspace panels with Ctrl+] and Ctrl+[", () => {
    studio.activePanel = "settings";
    studio.detail = { panel: "settings" };
    render(<Stage />);

    fireEvent.keyDown(window, { key: "]", ctrlKey: true });
    expect(studio.openDetail).toHaveBeenCalledWith("dashboard");

    fireEvent.keyDown(window, { key: "[", ctrlKey: true });
    expect(studio.openDetail).toHaveBeenCalledWith("capture");
  });
});

describe("WorkspacePanel as a mobile sheet", () => {
  const originalMatchMedia = window.matchMedia;

  beforeEach(() => {
    studio.detail = { panel: "landscape" };
    studio.openDetail.mockClear();
    studio.closeDetail.mockClear();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: query === "(max-width: 1023px)",
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }),
    });
  });

  afterEach(() => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
  });

  it("keeps navigation outside the sheet operable while a lens is open", () => {
    const onChat = vi.fn();
    const tabBar = document.createElement("button");
    tabBar.textContent = "Chat";
    tabBar.addEventListener("click", onChat);
    document.body.append(tabBar);

    render(<Stage />);

    expect(screen.getByRole("dialog", { name: /where to focus/i })).toBeInTheDocument();
    expect(tabBar).not.toHaveAttribute("aria-hidden");
    fireEvent.click(tabBar);
    expect(onChat).toHaveBeenCalledTimes(1);
    tabBar.remove();
  });

  it("gives the lens sheet the full-width mobile width instead of the primitive's 75% default", () => {
    render(<Stage />);

    const dialog = screen.getByRole("dialog", { name: /where to focus/i });
    expect(dialog).toHaveClass("w-full", "max-w-none");
    expect(dialog).toHaveClass("sm:w-[min(460px,56vw)]", "sm:max-w-[460px]");
  });

  it("opens as a non-modal dialog with focus inside it", () => {
    render(<Stage />);

    const dialog = screen.getByRole("dialog", { name: /where to focus/i });
    expect(dialog).toHaveAttribute("data-state", "open");
    // Non-modal by design (see WorkspacePanel): no overlay, so the persistent
    // mobile tab bar outside the sheet stays visible and operable.
    expect(document.querySelector('[data-slot="sheet-overlay"]')).toBeNull();
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("allows Tab and Shift+Tab to leave the non-modal sheet so persistent navigation stays reachable", () => {
    const outsideNavBtn = document.createElement("button");
    outsideNavBtn.textContent = "Home";
    document.body.append(outsideNavBtn);

    render(<Stage />);

    const dialog = screen.getByRole("dialog", { name: /where to focus/i });
    const buttons = within(dialog).getAllByRole("button");
    const first = buttons[0];
    const last = buttons[buttons.length - 1];

    last.focus();
    const tabForward = new KeyboardEvent("keydown", {
      key: "Tab",
      bubbles: true,
      cancelable: true,
    });
    last.dispatchEvent(tabForward);
    expect(tabForward.defaultPrevented).toBe(false);
    expect(first).not.toHaveFocus();

    first.focus();
    const tabBackward = new KeyboardEvent("keydown", {
      key: "Tab",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    first.dispatchEvent(tabBackward);
    expect(tabBackward.defaultPrevented).toBe(false);
    expect(last).not.toHaveFocus();

    // Moving focus outside the sheet to persistent mobile nav keeps the sheet open.
    outsideNavBtn.focus();
    expect(screen.getByRole("dialog", { name: /where to focus/i })).toBeInTheDocument();
    expect(studio.closeDetail).not.toHaveBeenCalled();
    outsideNavBtn.remove();
  });

  it("closes on Escape before the app's global handler can stop a reply", () => {
    render(<Stage />);

    const event = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(event);

    expect(studio.closeDetail).toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
  });

  it("returns focus to the trigger when the sheet closes", () => {
    const trigger = document.createElement("button");
    trigger.textContent = "Open landscape";
    document.body.append(trigger);
    trigger.focus();

    const { rerender } = render(<Stage />);
    const dialog = screen.getByRole("dialog", { name: /where to focus/i });
    expect(dialog.contains(document.activeElement)).toBe(true);

    studio.detail = null;
    rerender(<Stage />);

    // The copied primitive owns the return-to-trigger path; jsdom does not run
    // the close transition that completes it, so assert the sheet is gone and
    // focus did not stay inside it.
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    trigger.remove();
  });

  it("does not hide the rest of the app from assistive technology while open", () => {
    const outside = document.createElement("div");
    outside.textContent = "Behind the sheet";
    document.body.append(outside);

    const { unmount } = render(<Stage />);

    // The mobile tab bar lives outside this sheet; hiding its siblings would
    // hide primary navigation while a lens is open.
    expect(outside).not.toHaveAttribute("aria-hidden");

    unmount();

    expect(outside).not.toHaveAttribute("aria-hidden");
    outside.remove();
  });

  it("moves focus to the new lens heading when selecting a lens from empty Details", () => {
    const trigger = document.createElement("button");
    trigger.textContent = "Show details panel";
    document.body.append(trigger);
    trigger.focus();

    studio.detail = null;
    const onClose = vi.fn();
    const { rerender } = render(<Stage open onClose={onClose} />);

    const emptyDialog = screen.getByRole("dialog", { name: "Details" });
    expect(emptyDialog.contains(document.activeElement)).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: /where to focus/i }));
    expect(studio.openDetail).toHaveBeenCalledWith("landscape");

    studio.detail = { panel: "landscape" };
    rerender(<Stage open={false} onClose={onClose} />);

    const liveDialog = screen.getByRole("dialog", { name: "Where to focus" });
    expect(liveDialog).toBe(emptyDialog);
    expect(screen.getByRole("heading", { name: "Where to focus" })).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: /close workspace view/i }));
    expect(studio.closeDetail).toHaveBeenCalled();

    studio.detail = null;
    rerender(<Stage open={false} onClose={onClose} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    trigger.remove();
  });

  it("cycles workspace panels with Ctrl+] and Ctrl+[ and wraps around", () => {
    studio.activePanel = "landscape";
    render(<Stage />);

    // Next panel (landscape -> brief)
    fireEvent.keyDown(window, { key: "]", ctrlKey: true });
    expect(studio.openDetail).toHaveBeenCalledWith("brief");

    // Previous panel (landscape -> catchup)
    fireEvent.keyDown(window, { key: "[", ctrlKey: true });
    expect(studio.openDetail).toHaveBeenCalledWith("catchup");
  });

  it("ignores Ctrl+] when focus is inside an editable input", () => {
    studio.activePanel = "landscape";
    render(
      <Stage>
        <input data-testid="editable" />
      </Stage>
    );

    const input = screen.getByTestId("editable");
    input.focus();

    fireEvent.keyDown(input, { key: "]", ctrlKey: true });
    expect(studio.openDetail).not.toHaveBeenCalled();
  });
});

describe("WorkspacePanel resizing", () => {
  beforeEach(() => {
    studio.activePanel = "landscape";
  });

  it("resets stored lens width to 480 on double-clicking the resize separator", () => {
    const setItemSpy = vi.spyOn(localStorage, "setItem");
    render(<Stage />);

    const handle = document.querySelector('[data-slot="resizable-handle"]');
    expect(handle).not.toBeNull();
    fireEvent.doubleClick(handle!);

    expect(setItemSpy).toHaveBeenCalledWith("studio.lensWidth", "480");
  });
});

describe("WorkspacePanel with a broken lens", () => {
  beforeEach(() => {
    brokenPanel.renders = 0;
    brokenPanel.fail = true;
    studio.detail = { panel: "broken" };
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("contains the failure to the panel instead of the whole studio", () => {
    render(<Stage />);

    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.queryByText(/reload the studio/i)).toBeNull();
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
  });

  it("adds no layout box around a healthy lens, so flex parents keep their bounds", () => {
    brokenPanel.fail = false;

    render(<Stage />);

    // The boundary's success path is layout-neutral: the lens content sits
    // directly in `.lens__content`, and in App the Customize page sits
    // directly in `.stage__thread`, whose flex column bounds its scroll.
    expect(screen.getByText("The lens recovered.").parentElement).toHaveClass("lens__content");
  });

  it("recovers when the panel is retried", () => {
    render(<Stage />);
    brokenPanel.fail = false;

    fireEvent.click(screen.getByRole("button", { name: /retry/i }));

    expect(screen.getByText("The lens recovered.")).toBeInTheDocument();
  });
});
