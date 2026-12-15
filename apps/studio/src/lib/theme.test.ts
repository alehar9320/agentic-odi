import { describe, expect, it, vi, afterEach } from "vitest";

import { resolveTheme, storedPreference } from "./theme";

function stubMatchMedia(matches: boolean): void {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: query.includes("prefers-color-scheme: light") ? matches : false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    }),
  });
}

describe("resolveTheme", () => {
  const original = window.matchMedia;

  afterEach(() => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: original,
    });
  });

  it("uses the stored choice even when the system disagrees", () => {
    stubMatchMedia(false);
    expect(resolveTheme("light")).toBe("light");
    stubMatchMedia(true);
    expect(resolveTheme("dark")).toBe("dark");
  });

  it("follows the media query when nothing is stored", () => {
    stubMatchMedia(true);
    expect(resolveTheme(undefined)).toBe("light");
    stubMatchMedia(false);
    expect(resolveTheme(undefined)).toBe("dark");
  });

  it("falls back to dark when the browser cannot answer the media query", () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: undefined,
    });
    expect(resolveTheme(undefined)).toBe("dark");
  });

  it("reads a stored system choice as the operating system, like no value at all", () => {
    stubMatchMedia(true);
    expect(resolveTheme("system")).toBe(resolveTheme(undefined));
    expect(resolveTheme("system")).toBe("light");
  });

  it("takes the caller's live answer over the query it would ask itself", () => {
    // The provider keeps a subscription open and passes what it holds, so a
    // system change repaints without re-reading the query per render.
    stubMatchMedia(false);
    expect(resolveTheme("system", true)).toBe("light");
    stubMatchMedia(true);
    expect(resolveTheme("system", false)).toBe("dark");
  });
});

describe("storedPreference", () => {
  it("puts the dot on Follow the system when nothing was ever stored", () => {
    expect(storedPreference(undefined)).toBe("system");
  });

  it("keeps a pinned palette and a chosen system as they were stored", () => {
    expect(storedPreference("light")).toBe("light");
    expect(storedPreference("dark")).toBe("dark");
    expect(storedPreference("system")).toBe("system");
  });
});
