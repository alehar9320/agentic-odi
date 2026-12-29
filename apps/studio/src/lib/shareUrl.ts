/**
 * Build a browser-openable share URL from a page origin, or return null when
 * the origin cannot produce one.
 *
 * Tauri's webview reports `tauri://localhost` (Linux/macOS) or
 * `http://tauri.localhost` (Windows). Neither can be opened by a regular
 * browser, so the desktop app falls back to downloading a self-contained
 * HTML file instead of showing a link it cannot hand out.
 */

/** The page origin when it can produce a browser-openable link, else null. */
export function shareableOrigin(origin: string): string | null {
  try {
    const url = new URL(origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.hostname === "tauri.localhost") return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** `null` when the origin cannot produce a browser-openable link. */
export function shareUrlFor(origin: string, pathAndFragment: string): string | null {
  const base = shareableOrigin(origin);
  return base === null ? null : `${base}${pathAndFragment}`;
}

/** Read window.location.origin through one seam so tests can mock it. */
export function currentShareOrigin(): string {
  return typeof window === "undefined" ? "" : window.location.origin;
}
