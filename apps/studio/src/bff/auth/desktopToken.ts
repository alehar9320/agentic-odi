import { isTauri } from "../../bridge/desktopBridge";
import { STUDIO_TOKEN_KEY } from "./session";

/**
 * Seed the sidecar token into the webview before React renders.
 *
 * The sidecar issues a per-install token; the desktop shell reads that file
 * through the `studio_token` command and hands it to the SPA. The token never
 * travels over the network or into a bundle. Outside Tauri this is a no-op, so
 * the hosted Worker and the browser build keep their current auth story.
 */
export async function seedDesktopToken(): Promise<void> {
  if (!isTauri()) {
    return;
  }
  if (localStorage.getItem(STUDIO_TOKEN_KEY)) {
    return;
  }
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const token = await invoke<string | null>("studio_token");
    if (token) {
      localStorage.setItem(STUDIO_TOKEN_KEY, token);
    }
  } catch {
    // Leave storage untouched. If the command failed, the next boot retries and
    // the 401 notice explains a token that never arrived.
  }
}