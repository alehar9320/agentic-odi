import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { BlockedReasonNote } from "./BlockedReasonNote";

const openSetup = vi.fn();
const openPanel = vi.fn();
const closeCustomize = vi.fn();
const recheckConnections = vi.fn().mockResolvedValue(undefined);
const studio = vi.hoisted(() => ({ hostPolicyReason: null as unknown }));

vi.mock("../state/StudioContext", () => ({
  useStudio: () => ({
    closeCustomize,
    openSetup,
    openPanel,
    recheckConnections,
    hostPolicyReason: studio.hostPolicyReason,
  }),
}));

describe("BlockedReasonNote", () => {
  it("says why in place and offers one real next action", () => {
    render(<BlockedReasonNote capability="sidecar-connectors" id="install-blocked" />);

    const note = document.getElementById("install-blocked");
    expect(note).not.toBeNull();
    expect(note?.textContent).toContain("optional local-service add-on");

    closeCustomize.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Start the local service" }));
    expect(openSetup).toHaveBeenCalledTimes(1);
    // Setup renders in the chat stage, which Customize replaces while it is
    // open: leaving Customize first is what makes the action visible.
    expect(closeCustomize).toHaveBeenCalledTimes(1);
    expect(openPanel).not.toHaveBeenCalled();
  });

  it("sends a missing model to the settings panel", () => {
    openSetup.mockClear();
    render(<BlockedReasonNote capability="endpoint-model" />);

    fireEvent.click(screen.getByRole("button", { name: "Add a model" }));
    expect(openPanel).toHaveBeenCalledWith("settings");
  });

  it("names the origin the page's policy refused (#1295)", () => {
    studio.hostPolicyReason = {
      sentence:
        "This page's security policy can only call approved model providers. https://example-llm.invalid isn't one of them.",
      action: { label: "Use a supported provider", kind: "add-model" },
    };
    openPanel.mockClear();

    render(<BlockedReasonNote capability="endpoint-model" />);

    expect(screen.getByText(/https:\/\/example-llm\.invalid isn't one of them/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Use a supported provider" }));
    expect(openPanel).toHaveBeenCalledWith("settings");

    studio.hostPolicyReason = null;
  });
});
