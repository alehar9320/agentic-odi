import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { DEFAULT_USER_PROFILE } from "../../lib/profile";
import { ProfileSection } from "./sections/ProfileSection";

function renderProfile(overrides: Partial<Parameters<typeof ProfileSection>[0]> = {}) {
  const props = {
    displayName: "Ada",
    setDisplayName: vi.fn(),
    userProfile: { ...DEFAULT_USER_PROFILE },
    updateUserProfile: vi.fn(() => true),
    settings: { base_url: "", api_key: "", model_name: "", mcp_url: "" },
    saveSettings: vi.fn(),
    ...overrides,
  };
  return { ...render(<ProfileSection {...props} />), props };
}

describe("ProfileSection", () => {
  it("edits display name and selects avatar accent", () => {
    const { props } = renderProfile();

    const input = screen.getByLabelText(/your name/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Grace" } });
    expect(props.setDisplayName).toHaveBeenCalledWith("Grace");

    fireEvent.click(screen.getByRole("radio", { name: "Indigo" }));
    expect(props.updateUserProfile).toHaveBeenCalledWith({ avatarTone: "indigo" });
  });

  it("rejects SVG upload with an alert", async () => {
    renderProfile();
    const fileInput = screen.getByLabelText(/upload profile photo/i);
    const svg = new File(["<svg></svg>"], "bad.svg", { type: "image/svg+xml" });

    fireEvent.change(fileInput, { target: { files: [svg] } });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/PNG, JPEG, WebP, or GIF/i);
  });

  it("allows removing an existing photo", () => {
    const { props } = renderProfile({
      userProfile: {
        avatarDataUrl: "data:image/jpeg;base64,/9j/4AAQ=",
        avatarTone: "neutral",
        density: "comfortable",
      },
    });

    fireEvent.click(screen.getByRole("button", { name: /remove photo/i }));
    expect(props.updateUserProfile).toHaveBeenCalledWith({ avatarDataUrl: null });
  });

  it("toggles appearance, density, and shows honest local-profile seam", async () => {
    const { props } = renderProfile();

    fireEvent.click(screen.getByRole("button", { name: "Dark" }));
    expect(props.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ theme: "dark" }));

    fireEvent.click(screen.getByRole("button", { name: "Compact" }));
    expect(props.updateUserProfile).toHaveBeenCalledWith({ density: "compact" });

    await waitFor(() => {
      expect(screen.getByText(/Local profile/i)).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: /sign in — coming soon/i })).toBeDisabled();
  });
});
