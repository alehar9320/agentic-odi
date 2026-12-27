import "@testing-library/jest-dom/vitest";
import { beforeEach } from "vitest";

import { setDataPort } from "../api/dataPort";

// assistant-ui's viewport measures the scroll container. jsdom has no layout,
// so the observer only needs to exist and to be inert.
class ResizeObserverMock {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

Object.defineProperty(globalThis, "ResizeObserver", {
  value: ResizeObserverMock,
  configurable: true,
});

// Node exposes an experimental localStorage global that shadows jsdom's and
// lacks clear/removeItem. Replace it with a small deterministic store so the
// app and the tests share one working implementation.
class MemoryStorage implements Storage {
  private readonly store = new Map<string, string>();

  get length(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }

  getItem(key: string): string | null {
    return this.store.has(key) ? (this.store.get(key) as string) : null;
  }

  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }

  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
}

Object.defineProperty(globalThis, "localStorage", {
  value: new MemoryStorage(),
  configurable: true,
});

// jsdom does not implement ResizeObserver, which the assistant-ui viewport
// primitives subscribe to. Provide a no-op stub so the studio shell can render.
if (typeof globalThis.ResizeObserver === "undefined") {
  class ResizeObserver {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  Object.defineProperty(globalThis, "ResizeObserver", {
    value: ResizeObserver,
    configurable: true,
    writable: true,
  });
}

// The studio reads the address bar on boot. A test is a page load, so each one
// starts at the home address instead of inheriting a deep link from the test
// before it.
beforeEach(() => {
  // The data port is runtime state, not React state. A test is a fresh page, so
  // it starts on the sidecar default instead of inheriting a local choice.
  setDataPort("sidecar");
  window.history.replaceState({}, "", "/");
});
// jsdom 31 does not implement object URLs. Node's `URL.createObjectURL` is still
// reachable and looks callable, but it reads a Node `Blob`'s internal buffer and
// throws on jsdom's `Blob` ("Cannot read properties of undefined (reading
// '_buffer')"), so a `typeof` guard in the component cannot detect it. Give the
// environment a working pair; tests that assert on downloads stub these
// themselves and `vi.unstubAllGlobals()` restores this pair afterwards.
let objectUrlCount = 0;

Object.defineProperty(globalThis.URL, "createObjectURL", {
  value: () => `blob:jsdom/${++objectUrlCount}`,
  configurable: true,
  writable: true,
});

Object.defineProperty(globalThis.URL, "revokeObjectURL", {
  value: () => {},
  configurable: true,
  writable: true,
});

// jsdom lacks the Popover API, Web Animations, and layout geometry that
// @ui-sdk/core popups and menus call when opening.
if (typeof HTMLElement.prototype.showPopover !== "function") {
  HTMLElement.prototype.showPopover = function () {};
}
if (typeof HTMLElement.prototype.hidePopover !== "function") {
  HTMLElement.prototype.hidePopover = function () {};
}
if (typeof Element.prototype.getAnimations !== "function") {
  Element.prototype.getAnimations = () => [];
}
if (typeof Element.prototype.scrollIntoView !== "function") {
  Element.prototype.scrollIntoView = function () {};
}
if (typeof Element.prototype.checkVisibility !== "function") {
  Element.prototype.checkVisibility = () => true;
}
if (typeof document.elementFromPoint !== "function") {
  document.elementFromPoint = () => null;
}
if (typeof document.elementsFromPoint !== "function") {
  document.elementsFromPoint = () => [];
}
document.head.append(
  Object.assign(document.createElement("style"), {
    textContent: "[popover]:not([hidden]) { display: block !important }",
  }),
);

// jsdom 31.3+ implements window.matchMedia and defaults (prefers-color-scheme: light)
// to true, flipping tests that expect THEME_FALLBACK ("dark") when no theme is stored.
// Stub a deterministic baseline (no media query matches) while leaving it configurable
// for tests that exercise light mode, reduced motion, mobile breakpoints, or missing matchMedia.
Object.defineProperty(window, "matchMedia", {
  configurable: true,
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }),
});

