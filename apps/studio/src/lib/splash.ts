/**
 * The desktop splash handover (#963).
 *
 * On launch the shell shows a `splashscreen` window and keeps `main` hidden. The
 * frontend signals `set_complete` one frame after React's first commit (with a
 * timer fallback for a hidden window), without waiting for first-boot work. The
 * Rust side reveals `main` and retires the splash after a short minimum display.
 *
 * Nothing here runs in the browser: the splash is a desktop window, and the
 * browser keeps its own boot shell. A browser build therefore never imports the
 * Tauri API, and a desktop build that fails to report still gets a window from
 * the shell's watchdog.
 */
import { isTauri } from "../bridge/desktopBridge";

/**
 * The longest the frontend waits for the shell to acknowledge.
 *
 * This bounds only the frontend's wait for an acknowledgement; it never reveals
 * `main` itself. The shell's 8 s watchdog still reveals `main` if the report
 * never arrives, so a lost message cannot leave the app on the splash.
 */
export const SPLASH_ACK_TIMEOUT_MS = 2_000;

/**
 * Tell the shell the app is up, so it can reveal `main` and close the splash.
 *
 * Safe to call anywhere: it is a no-op in the browser, and it never throws or
 * rejects, because a handover that failed to send must not become an error the
 * person sees. Resolves when the shell acknowledges or the timeout elapses.
 */
export async function signalSplashComplete(): Promise<void> {
  if (!isTauri()) {
    return;
  }
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await Promise.race([
      invoke("set_complete"),
      new Promise<void>((resolve) => {
        setTimeout(resolve, SPLASH_ACK_TIMEOUT_MS);
      }),
    ]);
  } catch {
    /* The shell's watchdog reveals the window; a failed report is not fatal. */
  }
}
