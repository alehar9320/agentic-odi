import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { COMPACT_QUERY } from "../../lib/breakpoints";

import {
  ATTACHMENT_READ_FAILURE,
  formatFileSize,
  MAX_ATTACHMENT_CHARS,
  tooLargeMessage,
} from "../../assistant/attachments";
import { StudioRuntimeProvider } from "../../assistant/StudioRuntime";
import type { StudioCommand } from "../../lib/commands";
import { startComposerCommand } from "../../lib/composerFocus";
import { focusableWithin } from "../../lib/useFocusTrap";
import type { StudioContextValue } from "../../state/StudioContext";
import type { ChatMessage } from "../../types";
import { ThreadComposer } from "./ThreadComposer";

vi.mock("../../state/StudioContext", () => ({ useStudio: vi.fn() }));

// The model picker fetches its catalog on mount, even when closed, so the
// composer test stubs that read instead of hitting the sidecar.
vi.mock("../../api/studioApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/studioApi")>();
  return {
    ...actual,
    fetchModelCatalog: vi.fn().mockResolvedValue({
      selection: "auto",
      priority_order: [],
      active: {
        mode: "auto",
        tier: "local",
        provider_id: "local",
        provider_label: "Local",
        model: "test-model",
        base_url: "http://localhost:8001/v1",
        is_local: true,
        reason: "Using the local test model.",
        priority_order: [],
        candidates_considered: ["local"],
      },
      providers: [],
    }),
  };
});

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

import { useStudio } from "../../state/StudioContext";

function context(messages: ChatMessage[], overrides: Record<string, unknown> = {}) {
  return {
    settings: { base_url: "", api_key: "", model_name: "test-model", mcp_url: "", display_name: "" },
    llmHealth: { healthy: true, message: "" },
    brief: null,
    canvas: null,
    connectorSuggestions: [],
    presets: [],
    dismissConnectorSuggestion: vi.fn(),
    refreshConnectors: vi.fn(async () => {}),
    messages,
    streaming: false,
    sendMessage: vi.fn(async () => {}),
    regenerateFrom: vi.fn(async () => {}),
    editFrom: vi.fn(async () => {}),
    switchBranch: vi.fn(),
    respondToApproval: vi.fn(async () => {}),
    stopStreaming: vi.fn(),
    pushToast: vi.fn(),
    saveSettings: vi.fn(async () => {}),
    openPanel: vi.fn(),
    ...overrides,
  } as unknown as StudioContextValue;
}

const history: ChatMessage[] = [
  { id: "u-1", parentId: null, role: "user", content: "The first question" },
  { id: "a-1", parentId: "u-1", role: "assistant", content: "An answer" },
  { id: "u-2", parentId: "a-1", role: "user", content: "The latest question" },
  { id: "a-2", parentId: "u-2", role: "assistant", content: "Another answer" },
];

function renderComposer(
  overrides: Record<string, unknown> = {},
  onCommand: (command: StudioCommand) => void = () => {},
) {
  vi.mocked(useStudio).mockReturnValue(context(history, overrides));
  render(
    <StudioRuntimeProvider>
      <ThreadComposer onCommand={onCommand} />
    </StudioRuntimeProvider>,
  );
  return screen.getByRole("textbox", { name: "Message the studio" }) as HTMLTextAreaElement;
}

/**
 * `fireEvent`'s `key` and `isComposing` init both land on the native event, so
 * this is the same event shape a real input method emits mid-composition.
 */
function composingKeyDown(
  input: HTMLTextAreaElement,
  init: { key: string; shiftKey?: boolean },
) {
  fireEvent.keyDown(input, { ...init, isComposing: true });
}

function recalls(): string[] {
  return screen
    .queryAllByRole("status")
    .map((node) => node.textContent ?? "")
    .filter((text) => text.startsWith("Recalled your last message"));
}

describe("ThreadComposer recall", () => {
  it("recalls the message sent last on an empty draft, and says so once", () => {
    const input = renderComposer();

    fireEvent.keyDown(input, { key: "ArrowUp" });

    expect(input.value).toBe("The latest question");
    expect(recalls()).toHaveLength(1);
    expect(recalls()[0]).toContain("The latest question");
  });

  it("walks further back, then forward, then restores the draft", () => {
    const input = renderComposer();

    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input.value).toBe("The latest question");

    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input.value).toBe("The first question");

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.value).toBe("The latest question");

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.value).toBe("");
  });

  it("leaves a draft untouched when the caret is inside it", () => {
    const input = renderComposer();

    fireEvent.change(input, { target: { value: "a thought in progress" } });
    input.setSelectionRange(5, 5);
    fireEvent.keyDown(input, { key: "ArrowUp" });

    expect(input.value).toBe("a thought in progress");
    expect(recalls()).toHaveLength(0);
  });

  it("never recalls assistant text", () => {
    const input = renderComposer();

    fireEvent.keyDown(input, { key: "ArrowUp" });

    expect(input.value).not.toContain("Another answer");
  });

  it("still sends on Enter", () => {
    const sendMessage = vi.fn(async () => {});
    const input = renderComposer({ sendMessage });

    fireEvent.change(input, { target: { value: "Send this" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(sendMessage).toHaveBeenCalledWith("Send this", expect.anything());
  });
});

describe("ThreadComposer during IME composition", () => {
  it("leaves a composing Enter to the input method", () => {
    const onCommand = vi.fn();
    const sendMessage = vi.fn(async () => {});
    const input = renderComposer({ sendMessage }, onCommand);

    fireEvent.change(input, { target: { value: "/" } });
    composingKeyDown(input, { key: "Enter" });

    expect(onCommand).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(input.value).toBe("/");
  });

  it("treats the legacy keyCode 229 as composition too", () => {
    const onCommand = vi.fn();
    const sendMessage = vi.fn(async () => {});
    const input = renderComposer({ sendMessage }, onCommand);

    fireEvent.change(input, { target: { value: "/" } });
    // WebKit can commit a candidate with `isComposing` unset and keyCode 229.
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });

    expect(onCommand).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(input.value).toBe("/");
  });

  it("does not move the palette highlight on a composing arrow", () => {
    const input = renderComposer();

    fireEvent.change(input, { target: { value: "/" } });
    composingKeyDown(input, { key: "ArrowDown" });

    expect(screen.getAllByRole("option")[0]).toHaveAttribute("aria-selected", "true");
  });

  it("does not dismiss the palette on a composing Escape", () => {
    const input = renderComposer();

    fireEvent.change(input, { target: { value: "/" } });
    composingKeyDown(input, { key: "Escape" });

    expect(screen.getByRole("listbox", { name: "Commands" })).toBeInTheDocument();
  });

  it("does not recall history on a composing arrow", () => {
    const input = renderComposer();

    composingKeyDown(input, { key: "ArrowUp" });

    expect(input.value).toBe("");
    expect(recalls()).toHaveLength(0);
  });

  it("runs the highlighted command on a plain Enter once composition ends", () => {
    const onCommand = vi.fn();
    const input = renderComposer({}, onCommand);

    fireEvent.change(input, { target: { value: "/status" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onCommand).toHaveBeenCalledWith(expect.objectContaining({ id: "status" }));
  });

  it("puts an unsent draft back when the Commands shortcut opens the palette", async () => {
    const input = renderComposer();

    fireEvent.change(input, { target: { value: "how do we price" } });
    expect(startComposerCommand()).toBe(true);
    await waitFor(() => expect(input.value).toBe("/"));

    fireEvent.keyDown(input, { key: "Escape" });

    await waitFor(() => expect(input.value).toBe("how do we price"));
  });

  it("moves the highlight and closes on plain arrows and Escape", () => {
    const input = renderComposer();

    fireEvent.change(input, { target: { value: "/" } });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getAllByRole("option")[1]).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("reopens the palette when the same command is retyped after clearing a dismissed draft", () => {
    const input = renderComposer();

    fireEvent.change(input, { target: { value: "/" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: "" } });
    fireEvent.change(input, { target: { value: "/" } });

    expect(screen.getByRole("listbox", { name: "Commands" })).toBeInTheDocument();
  });

  it("keeps Shift+Enter a newline and still sends a plain Enter", () => {
    const sendMessage = vi.fn(async () => {});
    const input = renderComposer({ sendMessage });

    fireEvent.change(input, { target: { value: "Send this" } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(sendMessage).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(sendMessage).toHaveBeenCalledWith("Send this", expect.anything());
  });
});

describe("ThreadComposer focus chip", () => {
  const statement = "Reduce the time to reconcile a failed payment";
  const focusedSubject = { kind: "outcome", id: "O-9" };

  function withFocus(overrides: Record<string, unknown> = {}) {
    renderComposer({ focusedSubject, focusedSubjectLabel: statement, ...overrides });
  }

  it("admits which record the agent was told about", () => {
    withFocus();

    expect(screen.getByRole("button", { name: `Looking at: ${statement}` })).toBeTruthy();
  });

  it("announces the focus to a screen reader", () => {
    withFocus();

    const announced = screen
      .getAllByRole("status")
      .some((region) => (region.textContent ?? "").includes(statement));
    expect(announced).toBe(true);
  });

  it("says nothing when the screen has selected nothing", () => {
    renderComposer();

    expect(screen.queryByRole("button", { name: /Looking at/ })).toBeNull();
  });

  it("says nothing about a selection the canvas cannot name", () => {
    renderComposer({ focusedSubject, focusedSubjectLabel: null });

    expect(screen.queryByRole("button", { name: /Looking at/ })).toBeNull();
  });

  it("takes the person to the record when they press the chip", () => {
    const revealFocusedSubject = vi.fn();
    withFocus({ revealFocusedSubject });

    fireEvent.click(screen.getByRole("button", { name: `Looking at: ${statement}` }));

    expect(revealFocusedSubject).toHaveBeenCalledOnce();
  });

  it("stops speaking for the screen when the person clears it", () => {
    const clearFocus = vi.fn();
    withFocus({ clearFocus });

    fireEvent.click(
      screen.getByRole("button", { name: "Stop telling the agent what you are looking at" }),
    );

    expect(clearFocus).toHaveBeenCalledOnce();
  });
});

describe("ThreadComposer mixed clipboard paste", () => {
  const draft = "first line\nsecond line";

  /**
   * jsdom performs no clipboard default action, so the test supplies the one a
   * browser would: when the composer leaves the paste unprevented, the text is
   * inserted at the caret and the input event the app listens for is fired.
   */
  function paste(
    input: HTMLTextAreaElement,
    { text, files }: { text?: string; files?: File[] },
  ): boolean {
    const clipboardData = {
      files: files ?? [],
      getData: (type: string) => (type === "text/plain" ? (text ?? "") : ""),
    };
    const notPrevented = fireEvent.paste(input, { clipboardData });
    if (notPrevented && text) {
      const start = input.selectionStart ?? input.value.length;
      const end = input.selectionEnd ?? start;
      const next = input.value.slice(0, start) + text + input.value.slice(end);
      fireEvent.change(input, { target: { value: next } });
    }
    return notPrevented;
  }

  it("keeps the pasted text when the clipboard also carries an image", async () => {
    const sendMessage = vi.fn(async () => {});
    const input = renderComposer({ sendMessage });
    fireEvent.change(input, { target: { value: draft } });
    input.setSelectionRange(10, 10);
    const image = new File(["png"], "screenshot.png", { type: "image/png" });

    const notPrevented = paste(input, { text: "inserted", files: [image] });

    expect(notPrevented).toBe(true);
    expect(input.value).toBe("first lineinserted\nsecond line");
    expect(await screen.findByText("screenshot.png")).toBeInTheDocument();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("inserts text-only paste once and attaches nothing", () => {
    const input = renderComposer();
    fireEvent.change(input, { target: { value: draft } });
    input.setSelectionRange(10, 10);

    paste(input, { text: "inserted" });

    expect(input.value).toBe("first lineinserted\nsecond line");
    // More than one list can live in the composer now (the starter cards
    // above the input are list items too), so name the list this test is
    // about: an empty Attachments list is what "attaches nothing" means.
    expect(screen.queryByRole("list", { name: "Attachments" })).toBeNull();
  });

  it("attaches an image-only paste and inserts no text", async () => {
    const input = renderComposer();
    fireEvent.change(input, { target: { value: draft } });
    input.setSelectionRange(10, 10);
    const image = new File(["png"], "screenshot.png", { type: "image/png" });

    const notPrevented = paste(input, { files: [image] });

    expect(notPrevented).toBe(false);
    expect(input.value).toBe(draft);
    expect(await screen.findByText("screenshot.png")).toBeInTheDocument();
  });

  it("keeps the text and still names a refused file", () => {
    const pushToast = vi.fn();
    const input = renderComposer({ pushToast });
    fireEvent.change(input, { target: { value: draft } });
    input.setSelectionRange(10, 10);
    const zip = new File(["x"], "archive.zip", { type: "application/zip" });

    paste(input, { text: "inserted", files: [zip] });

    expect(input.value).toBe("first lineinserted\nsecond line");
    expect(pushToast).toHaveBeenCalledWith("error", expect.stringContaining("archive.zip"));
    expect(screen.queryByText("archive.zip")).toBeNull();
  });

  it("inserts multiline unicode text verbatim", () => {
    const input = renderComposer();
    fireEvent.change(input, { target: { value: "α β" } });
    input.setSelectionRange(3, 3);

    paste(input, { text: "héllo\nwörld" });

    expect(input.value).toBe("α βhéllo\nwörld");
  });

  it("never sends the turn from a paste", () => {
    const sendMessage = vi.fn(async () => {});
    const input = renderComposer({ sendMessage });
    const image = new File(["png"], "screenshot.png", { type: "image/png" });

    paste(input, { text: "inserted", files: [image] });

    expect(sendMessage).not.toHaveBeenCalled();
  });
});

/**
 * A file the browser hands over by name but gives nothing back for: a locked
 * transcript, a disk hiccup, a tab that lost the handle.
 */
function unreadableFile(name: string): File {
  const file = new File(["x"], name, { type: "text/markdown" });
  Object.defineProperty(file, "text", {
    value: () => Promise.reject(new Error("Read interrupted")),
  });
  return file;
}

function readableFile(name: string): File {
  return new File(["a thought worth sending"], name, { type: "text/markdown" });
}

function composerWithFiles(overrides: Record<string, unknown> = {}) {
  vi.mocked(useStudio).mockReturnValue(context([], overrides));
  const { container } = render(
    <StudioRuntimeProvider>
      <ThreadComposer onCommand={() => {}} />
    </StudioRuntimeProvider>,
  );
  return {
    root: container.querySelector(".composer") as HTMLElement,
    input: screen.getByRole("textbox", { name: "Message the studio" }) as HTMLTextAreaElement,
  };
}

function dropFiles(root: HTMLElement, files: File[]) {
  fireEvent.dragEnter(root, { dataTransfer: { types: ["Files"], files } });
  fireEvent.drop(root, { dataTransfer: { types: ["Files"], files } });
}

describe("ThreadComposer unreadable attachments", () => {
  it("names the file and says it could not be read", async () => {
    const { root } = composerWithFiles();

    dropFiles(root, [unreadableFile("notes.md")]);

    const failure = await screen.findByText(ATTACHMENT_READ_FAILURE);
    expect(failure.closest(".attachment-chip")).toHaveTextContent("notes.md");
  });

  it("keeps the draft and the readable file beside a failed one", async () => {
    const { root, input } = composerWithFiles();
    fireEvent.change(input, { target: { value: "a draft in progress" } });

    dropFiles(root, [readableFile("good.md"), unreadableFile("notes.md")]);
    await screen.findByText(ATTACHMENT_READ_FAILURE);

    expect(screen.getByText("good.md")).toBeInTheDocument();
    expect(input.value).toBe("a draft in progress");
  });

  it("leaves the failed chip on the tab path so it can be removed", async () => {
    const { root } = composerWithFiles();

    dropFiles(root, [unreadableFile("notes.md")]);

    const remove = await screen.findByRole("button", { name: "Remove notes.md" });
    expect(focusableWithin(root)).toContain(remove);

    fireEvent.click(remove);

    await waitFor(() => expect(screen.queryByText(ATTACHMENT_READ_FAILURE)).toBeNull());
  });

  it("holds the turn back while a file could not be read", async () => {
    const sendMessage = vi.fn(async () => {});
    const { root, input } = composerWithFiles({ sendMessage });

    dropFiles(root, [readableFile("good.md"), unreadableFile("notes.md")]);
    await screen.findByText(ATTACHMENT_READ_FAILURE);

    fireEvent.change(input, { target: { value: "Read these" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(sendMessage).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
  });

  it("sends once the failed file is gone, and with only the readable one", async () => {
    const sendMessage = vi.fn(async () => {});
    const { root, input } = composerWithFiles({ sendMessage });

    dropFiles(root, [readableFile("good.md"), unreadableFile("notes.md")]);
    await screen.findByText(ATTACHMENT_READ_FAILURE);

    fireEvent.click(screen.getByRole("button", { name: "Remove notes.md" }));
    await waitFor(() => expect(screen.queryByText(ATTACHMENT_READ_FAILURE)).toBeNull());

    fireEvent.change(input, { target: { value: "Read these" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    const [text, attachments] = sendMessage.mock.calls[0] as unknown as [
      string,
      { name: string }[],
    ];
    expect(text).toBe("Read these");
    expect(attachments.map((attachment) => attachment.name)).toEqual(["good.md"]);
  });
});

/**
 * A text file long enough to exceed the per-file character cap, so the adapter
 * refuses it instead of quietly shortening what the model would receive.
 */
function oversizedFile(name: string): File {
  return new File(["a".repeat(MAX_ATTACHMENT_CHARS + 5)], name, { type: "text/markdown" });
}

describe("ThreadComposer oversized attachments", () => {
  it("names the file and the limit on the chip instead of pretending it was sent", async () => {
    const { root } = composerWithFiles();

    dropFiles(root, [oversizedFile("interview.md")]);

    const failure = await screen.findByText(tooLargeMessage("interview.md"));
    const chip = failure.closest(".attachment-chip");
    expect(chip).toHaveTextContent("interview.md");
    expect(chip).toHaveTextContent("20,000");
  });

  it("keeps the draft and the readable file beside an oversized one", async () => {
    const { root, input } = composerWithFiles();
    fireEvent.change(input, { target: { value: "a draft in progress" } });

    dropFiles(root, [readableFile("good.md"), oversizedFile("interview.md")]);
    await screen.findByText(tooLargeMessage("interview.md"));

    expect(screen.getByText("good.md")).toBeInTheDocument();
    expect(input.value).toBe("a draft in progress");
  });

  it("leaves the chip reachable by keyboard and lets the remove control clear it", async () => {
    const { root } = composerWithFiles();

    dropFiles(root, [oversizedFile("interview.md")]);

    const remove = await screen.findByRole("button", { name: "Remove interview.md" });
    expect(focusableWithin(root)).toContain(remove);

    fireEvent.click(remove);

    await waitFor(() => expect(screen.queryByText(tooLargeMessage("interview.md"))).toBeNull());
  });

  it("holds the turn back while an oversized file is attached", async () => {
    const sendMessage = vi.fn(async () => {});
    const { root, input } = composerWithFiles({ sendMessage });

    dropFiles(root, [oversizedFile("interview.md")]);
    await screen.findByText(tooLargeMessage("interview.md"));

    fireEvent.change(input, { target: { value: "Read this" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(sendMessage).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
  });
});

describe("ThreadComposer @ mentions (#426)", () => {
  const sampleCanvas = {
    jobs: [{ id: "JOB-1", name: "Provision API credentials" }],
    steps: [{ id: "STEP-1", job_id: "JOB-1", name: "Locate token drawer" }],
    outcomes: [
      {
        id: "OUT-1",
        job_id: "JOB-1",
        statement: "Minimize time to rotate expired secrets",
        opportunity_score: 14.5,
      },
    ],
    evidence: [],
    source: "mcp" as const,
  };

  it("opens on word-boundary @ and stays closed mid-word", () => {
    const input = renderComposer({ canvas: sampleCanvas });

    fireEvent.change(input, { target: { value: "alice@example" } });
    expect(screen.queryByRole("listbox", { name: "Mention a studio record" })).toBeNull();

    fireEvent.change(input, { target: { value: "Check @" } });
    const listbox = screen.getByRole("listbox", { name: "Mention a studio record" });
    expect(listbox).toBeInTheDocument();
    expect(input).toHaveAttribute("aria-controls", listbox.id);
    expect(input).toHaveAttribute(
      "aria-activedescendant",
      screen.getByRole("option", { name: /JOB-1/ }).id,
    );
    expect(screen.getByRole("option", { name: /OUT-1/ })).toBeInTheDocument();
  });

  it("moves highlight with ArrowDown and inserts @<id> with trailing space on Enter without sending", () => {
    const sendMessage = vi.fn(async () => {});
    const input = renderComposer({ canvas: sampleCanvas, sendMessage });

    fireEvent.change(input, { target: { value: "Review @" } });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input).toHaveAttribute(
      "aria-activedescendant",
      screen.getByRole("option", { name: /STEP-1/ }).id,
    );
    fireEvent.keyDown(input, { key: "Enter" });

    expect(sendMessage).not.toHaveBeenCalled();
    expect(input.value).toBe("Review @STEP-1 ");
    expect(screen.queryByRole("listbox", { name: "Mention a studio record" })).toBeNull();
  });

  it("inserts @<id> on Tab and keeps focus inside the composer", () => {
    const input = renderComposer({ canvas: sampleCanvas });
    input.focus();

    fireEvent.change(input, { target: { value: "@" } });
    fireEvent.keyDown(input, { key: "Tab" });

    expect(input.value).toBe("@JOB-1 ");
    expect(document.activeElement).toBe(input);
  });

  it("closes on Escape without sending", () => {
    const sendMessage = vi.fn(async () => {});
    const input = renderComposer({ canvas: sampleCanvas, sendMessage });

    fireEvent.change(input, { target: { value: "Check @" } });
    expect(screen.getByRole("listbox", { name: "Mention a studio record" })).toBeInTheDocument();

    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("listbox", { name: "Mention a studio record" })).toBeNull();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("ignores composing Enter and keyCode 229 when mention popover is open", () => {
    const sendMessage = vi.fn(async () => {});
    const input = renderComposer({ canvas: sampleCanvas, sendMessage });

    fireEvent.change(input, { target: { value: "Check @" } });
    composingKeyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });

    expect(input.value).toBe("Check @");
    expect(sendMessage).not.toHaveBeenCalled();
    expect(screen.getByRole("listbox", { name: "Mention a studio record" })).toBeInTheDocument();
  });

  it("sends unknown @id verbatim when Enter is pressed without fabrication", () => {
    const sendMessage = vi.fn(async () => {});
    const input = renderComposer({ canvas: sampleCanvas, sendMessage });

    fireEvent.change(input, { target: { value: "Check @MISSING-99" } });
    expect(screen.getByText("No matching records")).toBeInTheDocument();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(sendMessage).toHaveBeenCalledWith("Check @MISSING-99", expect.anything());
  });

  it("opens mid-string on @ at caret and inserts @<id> without clobbering trailing text", () => {
    const input = renderComposer({ canvas: sampleCanvas });

    fireEvent.change(input, { target: { value: "Review  now" } });
    fireEvent.change(input, { target: { value: "Review @ now", selectionStart: 8 } });

    expect(screen.getByRole("listbox", { name: "Mention a studio record" })).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Enter" });

    expect(input.value).toBe("Review @JOB-1 now");
    expect(screen.queryByRole("listbox", { name: "Mention a studio record" })).toBeNull();
  });
});
describe("ThreadComposer attachment tray", () => {
  it("keeps the file size visible beside a failed row's state, reason, and Retry", async () => {
    const { root } = composerWithFiles();

    dropFiles(root, [unreadableFile("notes.md")]);

    const failure = await screen.findByText(ATTACHMENT_READ_FAILURE);
    const chip = failure.closest(".attachment-chip") as HTMLElement;
    expect(chip).toHaveTextContent("notes.md");
    expect(within(chip).getByText(formatFileSize(1))).toBeInTheDocument();
    expect(within(chip).getByText("Failed")).toBeInTheDocument();
    expect(within(chip).getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("announces each file result in a persistent polite status region", async () => {
    const { root } = composerWithFiles();
    let finishReading: (text: string) => void = () => {};
    const slow = new File(["x"], "slow.md", { type: "text/markdown" });
    Object.defineProperty(slow, "text", {
      value: () =>
        new Promise<string>((resolve) => {
          finishReading = resolve;
        }),
    });

    dropFiles(root, [slow]);

    await screen.findByText("Reading");
    const status = root.querySelector<HTMLElement>(".composer__attachments [role='status']");
    expect(status).not.toBeNull();
    expect(status?.getAttribute("aria-live")).toBe("polite");

    finishReading("a thought worth sending");

    expect(await screen.findByText("slow.md: Ready")).toBeInTheDocument();
  });

  it("announces why a failed file could not be read", async () => {
    const { root } = composerWithFiles();

    dropFiles(root, [unreadableFile("notes.md")]);

    expect(await screen.findByText(`notes.md: ${ATTACHMENT_READ_FAILURE}`)).toBeInTheDocument();
  });

  it("shows one row per file, in drop order, each with its state word", async () => {
    const { root } = composerWithFiles();

    dropFiles(root, [readableFile("first.md"), readableFile("second.md"), readableFile("third.md")]);

    // Every row says what it is doing without relying on colour, and says it
    // for its own file: three files, three Ready words, in drop order.
    expect(await screen.findAllByText("Ready")).toHaveLength(3);
    const rows = within(screen.getByRole("list", { name: "Attachments" })).getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.querySelector(".attachment-chip__name")?.textContent)).toEqual([
      "first.md",
      "second.md",
      "third.md",
    ]);
    for (const row of rows) {
      expect(within(row).getByText("Ready")).toBeInTheDocument();
    }
  });

  it("holds Send while a file is still being read, and releases it when it is", async () => {
    const sendMessage = vi.fn(async () => {});
    const { root, input } = composerWithFiles({ sendMessage });
    let finishReading: (text: string) => void = () => {};
    const slow = new File(["x"], "slow.md", { type: "text/markdown" });
    Object.defineProperty(slow, "text", {
      value: () =>
        new Promise<string>((resolve) => {
          finishReading = resolve;
        }),
    });

    dropFiles(root, [slow]);

    // The row appears before the text does, so a slow file is visible rather
    // than a tray that looks empty — but the turn cannot carry a name and no
    // text, so Send waits for the read.
    const reading = await screen.findByText("Reading");
    expect(reading.closest(".attachment-chip")).toHaveTextContent("slow.md");
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();

    fireEvent.change(input, { target: { value: "Read this" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(sendMessage).not.toHaveBeenCalled();

    finishReading("a thought worth sending");

    await screen.findByText("Ready");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Send message" })).not.toBeDisabled(),
    );
  });

  it("retries only the failed file, re-running extraction for it alone", async () => {
    const { root } = composerWithFiles();
    const retried = readableFile("later.md");
    const text = vi.fn(() => Promise.resolve("a thought worth sending"));
    Object.defineProperty(retried, "text", { value: text });
    const brokenReads = vi.fn(() => Promise.reject(new Error("Read interrupted")));
    const broken = new File(["x"], "notes.md", { type: "text/markdown" });
    Object.defineProperty(broken, "text", { value: brokenReads });

    dropFiles(root, [retried, broken]);
    await screen.findByText(ATTACHMENT_READ_FAILURE);
    expect(brokenReads).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => expect(brokenReads).toHaveBeenCalledTimes(2));
    // The other file was not read again: one bad file does not cost the good one.
    expect(text).toHaveBeenCalledTimes(1);
  });

  it("clears the failure and re-enables Send when Retry succeeds", async () => {
    const { root, input } = composerWithFiles();
    let attempt = 0;
    const flaky = new File(["x"], "notes.md", { type: "text/markdown" });
    Object.defineProperty(flaky, "text", {
      value: () => {
        attempt += 1;
        return attempt === 1
          ? Promise.reject(new Error("Read interrupted"))
          : Promise.resolve("a thought worth sending");
      },
    });

    dropFiles(root, [flaky]);
    await screen.findByText(ATTACHMENT_READ_FAILURE);
    fireEvent.change(input, { target: { value: "Read this" } });
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await screen.findByText("Ready");
    await waitFor(() => expect(screen.queryByText(ATTACHMENT_READ_FAILURE)).toBeNull());
    expect(screen.getByRole("button", { name: "Send message" })).not.toBeDisabled();
  });

  it("names the file and the count limit and never drops a file silently", async () => {
    const sendMessage = vi.fn(async () => {});
    const { root, input } = composerWithFiles({ sendMessage });
    const files = [1, 2, 3, 4, 5, 6].map(
      (n) => new File(["x"], `notes-${n}.txt`, { type: "text/plain" }),
    );

    dropFiles(root, files);

    await screen.findByText("notes-5.txt");
    expect(screen.queryByText("notes-6.txt")).toBeNull();
    expect(screen.getByText(/notes-6\.txt exceeds the 5-file attachment limit/)).toBeInTheDocument();

    // A file refused for the count never becomes a row, so it holds nothing
    // back: the message says what was left out and the turn still goes.
    fireEvent.change(input, { target: { value: "Take these" } });
    expect(screen.getByRole("button", { name: "Send message" })).not.toBeDisabled();
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    const [text] = sendMessage.mock.calls[0] as unknown as [string];
    expect(text).toBe("Take these");
  });

  it("retries a failed file when the tray already holds five files", async () => {
    const { root } = composerWithFiles();
    let attempt = 0;
    const flaky = new File(["x"], "notes.md", { type: "text/markdown" });
    Object.defineProperty(flaky, "text", {
      value: () => {
        attempt += 1;
        return attempt === 1
          ? Promise.reject(new Error("Read interrupted"))
          : Promise.resolve("a thought worth sending");
      },
    });

    dropFiles(root, [
      flaky,
      readableFile("second.md"),
      readableFile("third.md"),
      readableFile("fourth.md"),
      readableFile("fifth.md"),
    ]);
    await screen.findByText(ATTACHMENT_READ_FAILURE);
    expect(screen.getByText("5 of 5 files")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => expect(screen.queryByText(ATTACHMENT_READ_FAILURE)).toBeNull());
    expect(screen.getByText("5 of 5 files")).toBeInTheDocument();
    expect(screen.getAllByText("Ready")).toHaveLength(5);
  });
});

describe("ThreadComposer autocomplete", () => {
  const emptyCanvas = { source: "mcp" as const, jobs: [], steps: [], outcomes: [] };
  const jobCanvas = {
    source: "mcp" as const,
    jobs: [{ id: "j1", name: "Onboard a customer" }],
    steps: [],
    outcomes: [],
  };

  it("shows the no_job hint as placeholder on empty draft and inserts it on Tab", () => {
    const input = renderComposer({ canvas: emptyCanvas });
    expect(input.placeholder).toBe("Let's figure out what our customers are struggling with.");

    fireEvent.keyDown(input, { key: "Tab" });
    expect(input.value).toBe("Let's figure out what our customers are struggling with.");
  });

  it("shows ghost suffix while typing and completes on Tab", () => {
    const input = renderComposer({ canvas: jobCanvas });
    fireEvent.change(input, { target: { value: "Min" } });

    expect(document.querySelector(".composer__ghost-suffix")?.textContent).toBe(
      "imize the time it takes to ",
    );

    fireEvent.keyDown(input, { key: "Tab" });
    expect(input.value).toBe("Minimize the time it takes to ");
  });

  it("dismisses ghost suggestion on Escape so a following Tab is not prevented", () => {
    const input = renderComposer({ canvas: jobCanvas });
    fireEvent.change(input, { target: { value: "Min" } });
    expect(document.querySelector(".composer__ghost-suffix")).not.toBeNull();

    fireEvent.keyDown(input, { key: "Escape" });
    expect(document.querySelector(".composer__ghost-suffix")).toBeNull();

    const tabEvent = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    input.dispatchEvent(tabEvent);
    expect(tabEvent.defaultPrevented).toBe(false);
  });

  it("never intercepts Shift+Tab", () => {
    const input = renderComposer({ canvas: emptyCanvas });
    const shiftTab = new KeyboardEvent("keydown", {
      key: "Tab",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(shiftTab);
    expect(shiftTab.defaultPrevented).toBe(false);
    expect(input.value).toBe("");
  });

  it("suppresses ghost text when slash palette is open and lets Tab choose the command", () => {
    const onCommand = vi.fn();
    const input = renderComposer({ canvas: jobCanvas }, onCommand);
    fireEvent.change(input, { target: { value: "/help" } });

    expect(document.querySelector(".composer__ghost-suffix")).toBeNull();
    fireEvent.keyDown(input, { key: "Tab" });
    expect(onCommand).toHaveBeenCalled();
  });

  it("ignores Tab while IME is composing", () => {
    const input = renderComposer({ canvas: emptyCanvas });
    composingKeyDown(input, { key: "Tab" });
    expect(input.value).toBe("");
  });

  it("keeps default placeholder when canvas is null", () => {
    const input = renderComposer({ canvas: null });
    expect(input.placeholder).toBe("Ask anything, or paste notes from a customer…");
  });

  it("still provides local autocomplete when model is offline", () => {
    const input = renderComposer({
      canvas: jobCanvas,
      llmHealth: { healthy: false, message: "offline" },
    });
    fireEvent.change(input, { target: { value: "Min" } });
    expect(document.querySelector(".composer__ghost-suffix")?.textContent).toBe(
      "imize the time it takes to ",
    );
  });
});

describe("ThreadComposer visual state", () => {
  it("sets data-state=idle at rest", () => {
    renderComposer();
    expect(document.querySelector(".composer__shell")?.getAttribute("data-state")).toBe("idle");
  });

  it("sets data-state=offline when unhealthy", () => {
    renderComposer({ llmHealth: { healthy: false, message: "offline" } });
    expect(document.querySelector(".composer__shell")?.getAttribute("data-state")).toBe("offline");
  });

  it("sets data-state=thinking when running without assistant output", () => {
    renderComposer({
      streaming: true,
      messages: [{ id: "u-1", parentId: null, role: "user", content: "Hello" }],
    });
    expect(document.querySelector(".composer__shell")?.getAttribute("data-state")).toBe("thinking");
  });

  it("sets data-state=streaming once assistant output arrives", () => {
    renderComposer({
      streaming: true,
      messages: [
        { id: "u-1", parentId: null, role: "user", content: "Hello" },
        { id: "a-1", parentId: "u-1", role: "assistant", content: "Working on it" },
      ],
    });
    expect(document.querySelector(".composer__shell")?.getAttribute("data-state")).toBe("streaming");
  });

  it("sets data-state=approval when the last assistant message has a pending tool approval", () => {
    renderComposer({
      streaming: false,
      messages: [
        { id: "u-1", parentId: null, role: "user", content: "Save it" },
        {
          id: "a-1",
          parentId: "u-1",
          role: "assistant",
          content: "",
          parts: [
            {
              kind: "tool",
              id: "tc-1",
              name: "record_outcome",
              status: "running",
              approval: { id: "ap-1", prompt: "Record outcome?", arguments: {} },
            },
          ],
        },
      ],
    });
    expect(document.querySelector(".composer__shell")?.getAttribute("data-state")).toBe("approval");
  });
});

describe("ThreadComposer drop overlay", () => {
  it("renders .composer__drop-overlay with 'Drop files to attach' inside the drop surface", () => {
    const { root } = composerWithFiles();
    const overlay = root.querySelector(".composer__drop-overlay");
    expect(overlay).toBeInTheDocument();
    expect(overlay).toHaveTextContent("Drop files to attach");
  });
});

describe("ThreadComposer Element shell", () => {
  it("renders the composer shell and actions from the vendored Element", () => {
    renderComposer();

    const shell = document.querySelector("[data-slot='composer-bar']");
    expect(shell).not.toBeNull();
    expect(shell).toHaveClass("composer__shell");
    expect(shell).toHaveAttribute("data-tour", "composer");

    const actions = document.querySelector("[data-slot='composer-actions']");
    expect(actions).not.toBeNull();
    expect(actions).toHaveClass("composer__actions");
    expect(actions?.querySelector('button[aria-label="Send message"]')).not.toBeNull();
  });

  it("declares the Enter shortcut on Send and avoids misattributing Meta+K to the composer", () => {
    const input = renderComposer();

    expect(input).not.toHaveAttribute("aria-keyshortcuts");
    expect(screen.getByRole("button", { name: "Send message" })).toHaveAttribute(
      "aria-keyshortcuts",
      "Enter",
    );
  });

  it("keeps the visual state on the Element shell", () => {
    renderComposer();
    expect(document.querySelector("[data-slot='composer-bar']")).toHaveAttribute(
      "data-state",
      "idle",
    );
  });

  it("returns focus to the owning textarea when dismissing the mobile command palette even with another composer mounted", () => {
    vi.mocked(useStudio).mockReturnValue(context(history));
    render(
      <>
        <StudioRuntimeProvider>
          <ThreadComposer onCommand={() => {}} />
        </StudioRuntimeProvider>
        <StudioRuntimeProvider>
          <ThreadComposer onCommand={() => {}} />
        </StudioRuntimeProvider>
      </>,
    );

    const textboxes = screen.getAllByRole("textbox", { name: "Message the studio" });
    expect(textboxes).toHaveLength(2);

    fireEvent.change(textboxes[1], { target: { value: "/" } });
    const closeBtn = screen.getByRole("button", { name: "Close commands" });
    closeBtn.focus();
    expect(closeBtn).toHaveFocus();

    fireEvent.click(closeBtn);

    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(textboxes[1]).toHaveFocus();
    expect(textboxes[0]).not.toHaveFocus();
    expect((textboxes[1] as HTMLTextAreaElement).value).toBe("/");
  });
});

function setCompact(matches: boolean) {
  vi.stubGlobal(
    "matchMedia",
    (query: string) => ({
      matches: query === COMPACT_QUERY ? matches : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ThreadComposer model picker placement (#1819)", () => {
  it("keeps the model picker in the composer above the compact breakpoint", () => {
    setCompact(false);
    renderComposer();

    expect(screen.getByRole("combobox", { name: /Model Auto/ })).toBeInTheDocument();
  });

  it("removes the model picker from the composer at the compact breakpoint", () => {
    setCompact(true);
    renderComposer();

    expect(screen.queryByRole("combobox", { name: /Model/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Attach a file" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send message" })).toBeInTheDocument();
  });
});
