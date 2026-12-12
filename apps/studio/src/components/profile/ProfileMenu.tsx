import { useState } from "react";
import { Popover as PopoverPrimitive } from "radix-ui";

import { DEFAULT_USER_PROFILE } from "../../lib/profile";
import { useStudio } from "../../state/StudioContext";
import type { StudioTheme } from "../../types";
import { UserAvatar } from "./UserAvatar";

export interface ProfileMenuProps {
  onNavigate?: () => void;
}

export function ProfileMenu({ onNavigate }: ProfileMenuProps) {
  const {
    displayName = "",
    userProfile = DEFAULT_USER_PROFILE,
    updateUserProfile,
    brief = null,
    settings,
    saveSettings,
    openSetup,
    openSettingsSection,
  } = useStudio();
  const [open, setOpen] = useState(false);

  const name = displayName.trim() || "Local profile";
  const subtitle = brief?.role?.trim() || "Local mode";
  const currentTheme: "system" | StudioTheme = settings.theme ?? "system";

  function selectTheme(next: "system" | StudioTheme) {
    const updated = { ...settings };
    if (next === "system") {
      delete updated.theme;
    } else {
      updated.theme = next;
    }
    saveSettings(updated);
  }

  return (
    <div className="drawer__profile-bar">
      <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
        <PopoverPrimitive.Trigger asChild>
          <button
            type="button"
            className="profile-chip"
            title={`${name} — ${subtitle}`}
          >
            <UserAvatar
              displayName={displayName}
              avatarDataUrl={userProfile.avatarDataUrl}
              tone={userProfile.avatarTone}
              size="sm"
              decorative
            />
            <span className="profile-chip__meta">
              <span className="profile-chip__name">{name}</span>
              <span className="profile-chip__sub">{subtitle}</span>
            </span>
          </button>
        </PopoverPrimitive.Trigger>

        <PopoverPrimitive.Portal>
          <PopoverPrimitive.Content
            className="profile-popover"
            side="top"
            align="start"
            sideOffset={8}
          >
            <div className="profile-popover__head">
              <UserAvatar
                displayName={displayName}
                avatarDataUrl={userProfile.avatarDataUrl}
                tone={userProfile.avatarTone}
                size="md"
                decorative
              />
              <div className="profile-popover__identity">
                <p className="profile-popover__name">{name}</p>
                <p className="profile-popover__sub">
                  {brief?.product_name ? brief.product_name : "Stored in this browser"}
                </p>
              </div>
              <span className="profile-popover__badge">Local mode</span>
            </div>

            <div className="profile-popover__group">
              <span className="profile-popover__label">Appearance</span>
              <div className="profile-segmented" role="group" aria-label="Appearance">
                {(["system", "light", "dark"] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    className="profile-segmented__btn"
                    aria-pressed={currentTheme === option}
                    onClick={() => selectTheme(option)}
                  >
                    {option === "system" ? "System" : option === "light" ? "Light" : "Dark"}
                  </button>
                ))}
              </div>
            </div>

            <div className="profile-popover__group">
              <span className="profile-popover__label">Interface density</span>
              <div className="profile-segmented" role="group" aria-label="Interface density">
                {(["comfortable", "compact"] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    className="profile-segmented__btn"
                    aria-pressed={userProfile.density === option}
                    onClick={() => updateUserProfile?.({ density: option })}
                  >
                    {option === "comfortable" ? "Comfortable" : "Compact"}
                  </button>
                ))}
              </div>
            </div>

            <div className="profile-popover__actions">
              <button
                type="button"
                className="profile-popover__action"
                onClick={() => {
                  setOpen(false);
                  openSettingsSection?.("settings-profile");
                  onNavigate?.();
                }}
              >
                <span>Profile &amp; preferences</span>
              </button>
              <button
                type="button"
                className="profile-popover__action"
                onClick={() => {
                  setOpen(false);
                  openSetup?.();
                  onNavigate?.();
                }}
              >
                <span>Workspace context</span>
              </button>
              <button
                type="button"
                className="profile-popover__action"
                disabled
                aria-disabled="true"
              >
                <span>Sign in &amp; cloud sync</span>
                <span className="profile-popover__badge">Coming soon</span>
              </button>
              <p className="profile-popover__note">
                Stored in this browser until accounts are added.
              </p>
            </div>
          </PopoverPrimitive.Content>
        </PopoverPrimitive.Portal>
      </PopoverPrimitive.Root>
    </div>
  );
}
