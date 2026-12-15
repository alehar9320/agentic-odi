import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../state/StudioContext", () => ({
  useStudio: vi.fn(),
}));

import { useStudio, type StudioContextValue } from "../../state/StudioContext";
import { DEFAULT_USER_PROFILE } from "../../lib/profile";
import { ProfileMenu } from "./ProfileMenu";

const stubContext = (overrides: Record<string, unknown> = {}) =>
  ({
    displayName: "Ada",
    userProfile: { ...DEFAULT_USER_PROFILE },
    updateUserProfile: vi.fn(() => true),
    brief: { product_name: "Acme", role: "PM", target_user: "teams", job_statement: "j", core_problem: "p" },
    settings: { base_url: "", api_key: "", model_name: "", mcp_url: "" },
    saveSettings: vi.fn(),
    openSetup: vi.fn(),
    openSettingsSection: vi.fn(),
    ...overrides,
  }) as unknown as StudioContextValue;

describe("ProfileMenu", () => {
  it("shows displayName or Local profile fallback on the trigger", () => {
    vi.mocked(useStudio).mockReturnValue(stubContext({ displayName: "" }));
    const { rerender } = render(<ProfileMenu />);
    expect(screen.getByRole("button", { name: /local profile/i })).toBeInTheDocument();

    vi.mocked(useStudio).mockReturnValue(stubContext({ displayName: "Ada" }));
    rerender(<ProfileMenu />);
    expect(screen.getByRole("button", { name: /ada/i })).toBeInTheDocument();
  });

  it("switches appearance, density, and navigates to Profile & preferences", () => {
    const ctx = stubContext();
    vi.mocked(useStudio).mockReturnValue(ctx);
    const onNavigate = vi.fn();

    render(<ProfileMenu onNavigate={onNavigate} />);
    fireEvent.click(screen.getByRole("button", { name: /ada/i }));

    expect(screen.getByText("Local mode")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /sign in & cloud sync/i })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Light" }));
    expect(ctx.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ theme: "light" }));

    fireEvent.click(screen.getByRole("button", { name: "System" }));
    const lastCall = vi.mocked(ctx.saveSettings).mock.calls.at(-1)?.[0];
    expect(lastCall?.theme).toBeUndefined();

    fireEvent.click(screen.getByRole("button", { name: "Compact" }));
    expect(ctx.updateUserProfile).toHaveBeenCalledWith({ density: "compact" });

    fireEvent.click(screen.getByRole("button", { name: /profile & preferences/i }));
    expect(ctx.openSettingsSection).toHaveBeenCalledWith("settings-profile");
    expect(onNavigate).toHaveBeenCalled();
  });
});
