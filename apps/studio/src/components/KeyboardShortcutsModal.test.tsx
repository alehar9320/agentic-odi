import { render, screen, fireEvent } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import desktopCss from "../styles/desktop.css?raw";

import { KeyboardShortcutsModal } from "./KeyboardShortcutsModal";
import { DESKTOP_SHORTCUTS } from "../lib/shortcuts";

describe("KeyboardShortcutsModal", () => {
  it("does not render content when isOpen is false", () => {
    render(
      <KeyboardShortcutsModal isOpen={false} onClose={vi.fn()} />
    );
    expect(
      screen.queryByRole("dialog", { name: "Keyboard shortcuts" })
    ).not.toBeInTheDocument();
  });

  it("renders dialog title, description, all 3 category headings, and all shortcut labels when isOpen is true", () => {
    render(<KeyboardShortcutsModal isOpen={true} onClose={vi.fn()} />);

    expect(screen.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeInTheDocument();
    expect(screen.getByText("Navigate Agentic ODI without leaving the keyboard.")).toBeInTheDocument();

    expect(screen.getByRole("heading", { name: "Navigation" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Conversation" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Workspace" })).toBeInTheDocument();

    for (const shortcut of DESKTOP_SHORTCUTS) {
      expect(screen.getByText(shortcut.label)).toBeInTheDocument();
    }
  });

  it("renders <kbd> elements for shortcut keys", () => {
    render(<KeyboardShortcutsModal isOpen={true} onClose={vi.fn()} />);

    const kbds = document.querySelectorAll("kbd.shortcuts-modal__kbd");
    expect(kbds.length).toBeGreaterThan(0);
  });

  it("calls onClose when clicking Done", () => {
    const onClose = vi.fn();
    render(<KeyboardShortcutsModal isOpen={true} onClose={onClose} />);

    const doneButton = screen.getByRole("button", { name: "Done" });
    fireEvent.click(doneButton);

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("leaves scrolling to the Dialog instead of nesting a second scroller", () => {
    const start = desktopCss.indexOf(".shortcuts-modal__content {");
    expect(start).toBeGreaterThanOrEqual(0);

    const block = desktopCss.slice(start, desktopCss.indexOf("}", start));
    expect(block).toContain("display: flex");
    expect(block).not.toContain("max-height");
    expect(block).not.toContain("overflow-y");
  });
});
