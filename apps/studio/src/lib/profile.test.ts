import { afterEach, describe, expect, it, vi } from "vitest";

import {
  AVATAR_TONES,
  DEFAULT_USER_PROFILE,
  MAX_AVATAR_DATA_URL_LENGTH,
  MAX_AVATAR_UPLOAD_BYTES,
  USER_PROFILE_KEY,
  applyDensity,
  avatarInitial,
  loadUserProfile,
  prepareAvatarFile,
  sanitizeUserProfile,
  saveUserProfile,
} from "./profile";

describe("avatarInitial", () => {
  it("returns the uppercased first character of a trimmed display name", () => {
    expect(avatarInitial("  ada lovelace  ")).toBe("A");
    expect(avatarInitial("grace")).toBe("G");
  });

  it("falls back to Y when displayName is empty or missing", () => {
    expect(avatarInitial("")).toBe("Y");
    expect(avatarInitial("   ")).toBe("Y");
    expect(avatarInitial(null)).toBe("Y");
    expect(avatarInitial(undefined)).toBe("Y");
  });
});

describe("sanitizeUserProfile", () => {
  it("returns defaults for non-object or corrupt inputs", () => {
    expect(sanitizeUserProfile(null)).toEqual(DEFAULT_USER_PROFILE);
    expect(sanitizeUserProfile("bad")).toEqual(DEFAULT_USER_PROFILE);
    expect(sanitizeUserProfile({ avatarTone: "neon", density: "huge" })).toEqual(
      DEFAULT_USER_PROFILE,
    );
  });

  it("accepts valid tones, density, and safe raster data URLs", () => {
    const validDataUrl = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
    for (const tone of AVATAR_TONES) {
      const result = sanitizeUserProfile({
        avatarDataUrl: validDataUrl,
        avatarTone: tone,
        density: "compact",
      });
      expect(result).toEqual({
        avatarDataUrl: validDataUrl,
        avatarTone: tone,
        density: "compact",
      });
    }
  });

  it("rejects SVG data URLs, javascript URLs, and oversized data URLs", () => {
    expect(
      sanitizeUserProfile({ avatarDataUrl: "data:image/svg+xml;base64,PHN2Zz4=" }).avatarDataUrl,
    ).toBeNull();
    expect(
      sanitizeUserProfile({ avatarDataUrl: "javascript:alert(1)" }).avatarDataUrl,
    ).toBeNull();
    expect(
      sanitizeUserProfile({
        avatarDataUrl: `data:image/png;base64,${"a".repeat(MAX_AVATAR_DATA_URL_LENGTH)}`,
      }).avatarDataUrl,
    ).toBeNull();
  });
});

describe("loadUserProfile & saveUserProfile", () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  it("round-trips a profile through storage", () => {
    const profile = {
      avatarDataUrl: "data:image/png;base64,iVBORw0KGgo=",
      avatarTone: "indigo" as const,
      density: "compact" as const,
    };
    expect(saveUserProfile(profile)).toBe(true);
    expect(loadUserProfile()).toEqual(profile);
  });

  it("returns defaults when stored JSON is corrupt", () => {
    window.localStorage.setItem(USER_PROFILE_KEY, "{not-json");
    expect(loadUserProfile()).toEqual(DEFAULT_USER_PROFILE);
  });

  it("returns false gracefully when storage throws QuotaExceededError", () => {
    const failingStorage = {
      setItem: vi.fn(() => {
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      }),
    } as unknown as Storage;
    expect(saveUserProfile(DEFAULT_USER_PROFILE, failingStorage)).toBe(false);
  });
});

describe("applyDensity", () => {
  it("sets data-density on the root element", () => {
    const root = document.createElement("html");
    applyDensity("compact", root);
    expect(root.dataset.density).toBe("compact");
    applyDensity("comfortable", root);
    expect(root.dataset.density).toBe("comfortable");
  });
});

describe("prepareAvatarFile", () => {
  it("rejects SVG files", async () => {
    const svg = new File(["<svg></svg>"], "avatar.svg", { type: "image/svg+xml" });
    await expect(prepareAvatarFile(svg)).rejects.toThrow(/PNG, JPEG, WebP, or GIF/i);
  });

  it("rejects non-image files", async () => {
    const txt = new File(["hello"], "notes.txt", { type: "text/plain" });
    await expect(prepareAvatarFile(txt)).rejects.toThrow(/PNG, JPEG, WebP, or GIF/i);
  });

  it("rejects files larger than 5 MB", async () => {
    const big = new File([new Uint8Array(MAX_AVATAR_UPLOAD_BYTES + 1)], "big.png", {
      type: "image/png",
    });
    await expect(prepareAvatarFile(big)).rejects.toThrow(/5 MB/i);
  });
});
