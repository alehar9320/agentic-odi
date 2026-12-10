import { useState } from "react";

import { avatarInitial, type AvatarTone } from "../../lib/profile";

export interface UserAvatarProps {
  displayName?: string | null;
  avatarDataUrl?: string | null;
  tone?: AvatarTone;
  size?: "xs" | "sm" | "md" | "lg";
  className?: string;
  decorative?: boolean;
}

export function UserAvatar({
  displayName,
  avatarDataUrl,
  tone = "neutral",
  size = "sm",
  className,
  decorative = false,
}: UserAvatarProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = Boolean(avatarDataUrl && avatarDataUrl !== failedSrc);
  const labelName = displayName?.trim() || "Your";

  return (
    <span
      className={`user-avatar user-avatar--${size}${className ? ` ${className}` : ""}`}
      data-avatar-tone={tone}
      aria-hidden={decorative || undefined}
    >
      {showImage ? (
        <img
          className="user-avatar__img"
          src={avatarDataUrl ?? undefined}
          alt={decorative ? "" : `${labelName} avatar`}
          onError={() => setFailedSrc(avatarDataUrl ?? null)}
        />
      ) : (
        <span className="user-avatar__initial">{avatarInitial(displayName)}</span>
      )}
    </span>
  );
}
