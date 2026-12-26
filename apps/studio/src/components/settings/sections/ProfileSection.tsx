import { useEffect, useRef, useState, type ChangeEvent } from "react";

import { LocalAnonymousSession } from "../../../bff/auth/session";
import {
  AVATAR_TONES,
  DEFAULT_USER_PROFILE,
  prepareAvatarFile,
  type AvatarTone,
  type UserProfile,
} from "../../../lib/profile";
import type { StudioConfig, StudioTheme } from "../../../types";
import { UserAvatar } from "../../profile/UserAvatar";

interface ProfileSectionProps {
  displayName: string;
  setDisplayName: (name: string) => void;
  userProfile?: UserProfile;
  updateUserProfile?: (patch: Partial<UserProfile>) => boolean;
  settings: StudioConfig;
  saveSettings: (config: StudioConfig) => void;
}

const TONE_LABELS: Record<AvatarTone, string> = {
  neutral: "Neutral",
  indigo: "Indigo",
  emerald: "Emerald",
  amber: "Amber",
  rose: "Rose",
  sky: "Sky",
};

export function ProfileSection({
  displayName,
  setDisplayName,
  userProfile = DEFAULT_USER_PROFILE,
  updateUserProfile,
  settings,
  saveSettings,
}: ProfileSectionProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void new LocalAnonymousSession().workspaceId().then((id) => {
      if (active) {
        setWorkspaceId(id);
      }
    });
    return () => {
      active = false;
    };
  }, []);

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

  async function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) {
      return;
    }
    setPhotoError(null);
    try {
      const avatarDataUrl = await prepareAvatarFile(file);
      const saved = updateUserProfile?.({ avatarDataUrl }) ?? true;
      if (!saved) {
        setPhotoError("Could not save photo to browser storage.");
      }
    } catch (err) {
      setPhotoError(err instanceof Error ? err.message : "Could not process that image.");
    }
  }

  return (
    <div className="settings__section">
      <div className="profile-section__hero">
        <UserAvatar
          displayName={displayName}
          avatarDataUrl={userProfile.avatarDataUrl}
          tone={userProfile.avatarTone}
          size="lg"
          decorative
        />
        <div className="profile-section__photo-actions">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            className="sr-only"
            aria-label="Upload profile photo"
            onChange={(event) => void onFileChange(event)}
          />
          <button
            type="button"
            className="button button--ghost"
            onClick={() => fileInputRef.current?.click()}
          >
            Upload photo
          </button>
          {userProfile.avatarDataUrl ? (
            <button
              type="button"
              className="button button--ghost"
              onClick={() => {
                setPhotoError(null);
                updateUserProfile?.({ avatarDataUrl: null });
              }}
            >
              Remove photo
            </button>
          ) : null}
        </div>
      </div>

      {photoError ? (
        <p className="field__error" role="alert">
          {photoError}
        </p>
      ) : null}

      <div className="field">
        <span className="profile-popover__label">Avatar accent</span>
        <div className="profile-section__swatches" role="radiogroup" aria-label="Avatar accent">
          {AVATAR_TONES.map((tone) => (
            <button
              key={tone}
              type="button"
              role="radio"
              aria-checked={userProfile.avatarTone === tone}
              aria-label={TONE_LABELS[tone]}
              title={TONE_LABELS[tone]}
              className="profile-swatch"
              data-avatar-tone={tone}
              onClick={() => updateUserProfile?.({ avatarTone: tone })}
            />
          ))}
        </div>
      </div>

      <div className="field">
        <label htmlFor="profile-display-name">
          Your name{" "}
          <span className="field__hint">used in greetings, chat messages, and local attribution</span>
        </label>
        <input
          id="profile-display-name"
          className="input"
          value={displayName}
          placeholder="Ada"
          autoComplete="given-name"
          onChange={(event) => setDisplayName(event.target.value)}
        />
      </div>

      <div className="field">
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

      <div className="field">
        <span className="profile-popover__label">
          Interface density{" "}
          <span className="field__hint">tightens spacing in navigation and messages</span>
        </span>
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

      <div className="profile-seam">
        <div className="profile-seam__row">
          <p className="profile-seam__title">Local profile</p>
          <span className="profile-popover__badge">
            {workspaceId ? `Workspace ${workspaceId.slice(0, 8)}` : "Local mode"}
          </span>
        </div>
        <p className="profile-seam__meta">
          Stored in this browser. Your profile and data will carry over when sign-in and cloud sync
          arrive.
        </p>
        <div>
          <button type="button" className="button button--ghost" disabled aria-disabled="true">
            Sign in — Coming soon
          </button>
        </div>
      </div>
    </div>
  );
}
