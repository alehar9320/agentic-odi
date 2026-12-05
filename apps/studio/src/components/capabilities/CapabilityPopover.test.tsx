import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { capabilityCatalogue, type Capability } from "../../bff/capabilities/registry";

vi.mock("../../state/StudioContext", () => ({
  useStudio: vi.fn(),
}));

import { useStudio } from "../../state/StudioContext";
import { expectAccessible } from "../../test/axe";
import { CapabilityPopover, describeCapabilities } from "./CapabilityPopover";

const stubContext = (overrides: Record<string, unknown> = {}) => ({
  capabilities: [] as Capability[],
  openSetup: vi.fn(),
  refreshCapabilities: vi.fn(async () => undefined),
  ...overrides,
});

function renderPopover(overrides: Record<string, unknown> = {}) {
  vi.mocked(useStudio).mockReturnValue(stubContext(overrides) as never);
  return render(<CapabilityPopover />);
}

function probed(
  id: string,
  status: "available" | "unavailable" | "unknown",
  reason?: string,
  failed?: boolean,
): Capability {
  const entry = capabilityCatalogue.find((capability) => capability.id === id)!;
  return {
    ...entry,
    status,
    ...(reason ? { reason } : {}),
    ...(failed ? { failed: true } : {}),
  };
}

beforeEach(() => {
  vi.mocked(useStudio).mockReturnValue(stubContext() as never);
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("describeCapabilities", () => {
  it("gives every capability the registry models a word", () => {
    // A new capability with no wording fails here rather than rendering blank.
    const rows = describeCapabilities([]);
    expect(rows.map((row) => row.id)).toEqual(capabilityCatalogue.map((entry) => entry.id));
    for (const row of rows) {
      expect(row.word.length).toBeGreaterThan(0);
    }
  });

  it("says a probed capability works here", () => {
    const rows = describeCapabilities([probed("local-data", "available")]);
    const row = rows.find((entry) => entry.id === "local-data");
    expect(row?.state).toBe("works");
    expect(row?.word).toBe("Works here");
  });

  it("says a missing sidecar capability needs the local service", () => {
    const rows = describeCapabilities([probed("sidecar-mcp", "unavailable")]);
    expect(rows.find((entry) => entry.id === "sidecar-mcp")?.word).toBe(
      "Needs the local service",
    );
  });

  it("says a missing model capability needs a model", () => {
    const rows = describeCapabilities([probed("endpoint-model", "unavailable")]);
    expect(rows.find((entry) => entry.id === "endpoint-model")?.word).toBe("Needs a model");
  });

  it("keeps a probe's own unknown instead of inventing a requirement", () => {
    // The registry reports `unknown` for a configured but unproven capability
    // (#515). Turning that into "Needs a model" would claim more than it knows.
    const rows = describeCapabilities([probed("endpoint-model", "unknown")]);
    const row = rows.find((entry) => entry.id === "endpoint-model");
    expect(row?.state).toBe("unknown");
    expect(row?.word).toBe("Unknown — not checked yet");
  });

  it("shows a failed probe as Unknown instead of inventing a missing requirement", () => {
    const rows = describeCapabilities([
      probed("sidecar-mcp", "unknown", "MCP probe exploded", true),
    ]);
    const row = rows.find((entry) => entry.id === "sidecar-mcp");
    expect(row?.state).toBe("unknown");
    expect(row?.word).toBe("Unknown — not checked yet");
    expect(row?.reason).toBe("MCP probe exploded");
  });

  it("never claims a capability works when no probe has reached it", () => {
    const rows = describeCapabilities([]);
    for (const row of rows) {
      expect(row.state).toBe("unknown");
      expect(row.word).toBe("Unknown — not checked yet");
      expect(row.word).not.toContain("Works");
    }
  });

  it("carries a probe's own reason in preference to the description", () => {
    const rows = describeCapabilities([
      probed("endpoint-model", "unavailable", "This endpoint is on your machine."),
    ]);
    expect(rows.find((entry) => entry.id === "endpoint-model")?.reason).toBe(
      "This endpoint is on your machine.",
    );
  });
});

describe("CapabilityPopover", () => {
  it("labels the control in words, with no badge and no red dot", () => {
    const { container } = renderPopover();
    const trigger = screen.getByRole("button", { name: "What works here" });
    expect(trigger).toHaveAttribute("aria-haspopup", "dialog");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(container.querySelector(".bell-badge")).toBeNull();
  });

  it("opens a titled dialog from the keyboard, closes on Escape, and returns focus to the trigger", () => {
    renderPopover();
    const trigger = screen.getByRole("button", { name: "What works here" });

    // Enter and Space both activate a button; the dialog appears once.
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "What works here" });
    expect(within(dialog).getByText("What works here")).toBeInTheDocument();
    expect(document.activeElement).toBe(dialog);

    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(document.activeElement).toBe(trigger);
  });

  it("says Unknown for a capability no probe has reached, never Works", () => {
    renderPopover();
    fireEvent.click(screen.getByRole("button", { name: "What works here" }));

    expect(screen.queryByText("Works here")).not.toBeInTheDocument();
    expect(screen.getAllByText("Unknown — not checked yet")).toHaveLength(
      capabilityCatalogue.length,
    );
  });

  it("says what needs the service and offers to start it", () => {
    const openSetup = vi.fn();
    renderPopover({
      openSetup,
      capabilities: [
        probed("local-data", "available"),
        probed("sidecar-connectors", "unavailable"),
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "What works here" }));

    expect(screen.getByText("Needs the local service")).toBeInTheDocument();
    expect(screen.queryByText("Works here")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Start the local service" }));
    expect(openSetup).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("offers Retry, not the service action, when a probe failed", () => {
    const refreshCapabilities = vi.fn(async () => undefined);
    renderPopover({
      refreshCapabilities,
      capabilities: [
        probed("sidecar-mcp", "unknown", "MCP probe exploded", true),
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "What works here" }));

    expect(screen.queryByRole("button", { name: "Start the local service" })).toBeNull();
    expect(screen.queryByText("Needs the local service")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(refreshCapabilities).toHaveBeenCalledOnce();
  });

  it("does not offer Retry for a deterministic unavailable reason when no probe failed", () => {
    renderPopover({
      capabilities: [
        probed("endpoint-model", "unavailable", "This endpoint is on your machine."),
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "What works here" }));

    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Start the local service" })).toBeNull();
  });

  it("does not trap Tab inside the non-modal popover", () => {
    renderPopover({
      capabilities: [probed("sidecar-connectors", "unavailable")],
    });
    fireEvent.click(screen.getByRole("button", { name: "What works here" }));
    const action = screen.getByRole("button", { name: "Start the local service" });
    expect(document.activeElement).toBe(action);

    const tabEvent = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    action.dispatchEvent(tabEvent);
    expect(tabEvent.defaultPrevented).toBe(false);

    const shiftTabEvent = new KeyboardEvent("keydown", {
      key: "Tab",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    action.dispatchEvent(shiftTabEvent);
    expect(shiftTabEvent.defaultPrevented).toBe(false);
  });

  it("stops Escape from reaching the shell's window listener while open", () => {
    const shellListener = vi.fn();
    window.addEventListener("keydown", shellListener);
    try {
      renderPopover({
        capabilities: [probed("sidecar-connectors", "unavailable")],
      });
      const trigger = screen.getByRole("button", { name: "What works here" });
      fireEvent.click(trigger);
      const action = screen.getByRole("button", { name: "Start the local service" });

      fireEvent.keyDown(action, { key: "Escape" });

      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(shellListener).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(trigger);
    } finally {
      window.removeEventListener("keydown", shellListener);
    }
  });

  it("offers no footer action when nothing needs the service and no probe failed", () => {
    renderPopover({
      capabilities: capabilityCatalogue.map((entry) => probed(entry.id, "available")),
    });
    fireEvent.click(screen.getByRole("button", { name: "What works here" }));

    expect(screen.queryByRole("button", { name: "Start the local service" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("passes the accessibility sweep while the dialog is open", async () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        capabilities: [
          probed("local-data", "available"),
          probed("endpoint-model", "unknown"),
          probed("sidecar-mcp", "unavailable"),
        ],
      }) as never,
    );
    const { container } = render(
      <main>
        <h1>Studio</h1>
        <CapabilityPopover />
      </main>,
    );
    fireEvent.click(screen.getByRole("button", { name: "What works here" }));
    expect(screen.getByRole("dialog", { name: "What works here" })).toBeInTheDocument();

    await expectAccessible(container);
  });
});
