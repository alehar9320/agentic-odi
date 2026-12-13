export const USER_PROFILE_KEY = "studio.profile";

export const AVATAR_TONES = ["neutral", "indigo", "emerald", "amber", "rose", "sky"] as const;
export type AvatarTone = (typeof AVATAR_TONES)[number];
export type InterfaceDensity = "comfortable" | "compact";

export interface UserProfile {
  avatarDataUrl: string | null;
  avatarTone: AvatarTone;
  density: InterfaceDensity;
}

export const DEFAULT_USER_PROFILE: UserProfile = {
  avatarDataUrl: null,
  avatarTone: "neutral",
  density: "comfortable",
};

export const MAX_AVATAR_UPLOAD_BYTES = 5 * 1024 * 1024;
export const MAX_AVATAR_DATA_URL_LENGTH = 90_000;

const ALLOWED_UPLOAD_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

const SAFE_DATA_URL_PREFIXES = [
  "data:image/png;base64,",
  "data:image/jpeg;base64,",
  "data:image/webp;base64,",
];

export function avatarInitial(displayName?: string | null): string {
  const trimmed = displayName?.trim();
  return trimmed ? trimmed.slice(0, 1).toUpperCase() : "Y";
}

function isAvatarTone(value: unknown): value is AvatarTone {
  return typeof value === "string" && (AVATAR_TONES as readonly string[]).includes(value);
}

function isDensity(value: unknown): value is InterfaceDensity {
  return value === "comfortable" || value === "compact";
}

function isSafeAvatarDataUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > MAX_AVATAR_DATA_URL_LENGTH) {
    return false;
  }
  return SAFE_DATA_URL_PREFIXES.some((prefix) => value.startsWith(prefix));
}

export function sanitizeUserProfile(raw: unknown): UserProfile {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_USER_PROFILE };
  }
  const record = raw as Record<string, unknown>;
  return {
    avatarDataUrl: isSafeAvatarDataUrl(record.avatarDataUrl) ? record.avatarDataUrl : null,
    avatarTone: isAvatarTone(record.avatarTone) ? record.avatarTone : DEFAULT_USER_PROFILE.avatarTone,
    density: isDensity(record.density) ? record.density : DEFAULT_USER_PROFILE.density,
  };
}

function defaultStorage(): Storage | null {
  return typeof localStorage === "undefined" ? null : localStorage;
}

export function loadUserProfile(storage: Storage | null = defaultStorage()): UserProfile {
  try {
    const raw = storage?.getItem(USER_PROFILE_KEY);
    if (!raw) {
      return { ...DEFAULT_USER_PROFILE };
    }
    return sanitizeUserProfile(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_USER_PROFILE };
  }
}

export function saveUserProfile(
  profile: UserProfile,
  storage: Storage | null = defaultStorage(),
): boolean {
  if (!storage) {
    return false;
  }
  try {
    storage.setItem(USER_PROFILE_KEY, JSON.stringify(sanitizeUserProfile(profile)));
    return true;
  } catch {
    return false;
  }
}

export function applyDensity(
  density: InterfaceDensity,
  root: HTMLElement | null = typeof document === "undefined" ? null : document.documentElement,
): void {
  if (!root) {
    return;
  }
  root.dataset.density = density;
}

export async function prepareAvatarFile(file: File): Promise<string> {
  if (!ALLOWED_UPLOAD_TYPES.has(file.type)) {
    throw new Error("Please choose a PNG, JPEG, WebP, or GIF image.");
  }
  if (file.size > MAX_AVATAR_UPLOAD_BYTES) {
    throw new Error("Profile photo must be 5 MB or smaller.");
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Could not read that image file."));
      img.src = objectUrl;
    });

    const size = 128;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Image processing is unavailable in this browser.");
    }

    const srcSide = Math.min(image.naturalWidth || size, image.naturalHeight || size);
    const sx = Math.max(0, ((image.naturalWidth || size) - srcSide) / 2);
    const sy = Math.max(0, ((image.naturalHeight || size) - srcSide) / 2);
    ctx.drawImage(image, sx, sy, srcSide, srcSide, 0, 0, size, size);

    const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
    if (!isSafeAvatarDataUrl(dataUrl)) {
      throw new Error("Processed image is too large to store locally.");
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
