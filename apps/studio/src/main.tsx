/* eslint-disable react-refresh/only-export-components -- entry module: the Boot wrapper exists only to time the shell handover, and nothing imports this file */
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";

import App from "./App";
import { getStudioBff } from "./bff/index";
import { capabilityRegistry } from "./bff/capabilities/registry";
import { sidecarSyncTarget } from "./bff/sync/sidecarSyncTarget";
import { startOutboxSync } from "./bff/sync/startOutboxSync";
import { installDiagnosticsConsoleCapture } from "./diagnostics/bundle";
import { seedDesktopToken } from "./bff/auth/desktopToken";
import { removeBootShell } from "./lib/boot";
import { sharedSnapshotFromLocation, sharedTokenFromPath } from "./lib/share";
import { signalSplashComplete } from "./lib/splash";
import { initServiceWorker } from "./lib/swUpdate";
import { loadSettings } from "./state/settings/SettingsContext";
// The cascade order has one home: entry.css layers the product sheets and pulls
// in the vendor utilities last (issue #384), so main.tsx imports nothing else.
import "./styles/entry.css";

installDiagnosticsConsoleCapture();

/**
 * The hosted page's own policy can refuse the model provider a person chose,
 * and the browser reports that as an event rather than a failed request shape.
 * The registry keeps the refusal only when it names the configured endpoint, so
 * the Studio can say why in one sentence instead of failing silently (#1295).
 *
 * This sits in the entry module because a violation can fire before any panel
 * that would subscribe is mounted; the registry is the single place that hears
 * it, and the panels render what it recorded.
 */
document.addEventListener("securitypolicyviolation", (event) => {
  capabilityRegistry.observeHostPolicyViolation(event, loadSettings().base_url);
});

/**
 * Register the service worker and watch for the next build (#545).
 *
 * The worker precaches the shell, so the installed app opens with no network, and
 * it is what answers an uncached navigation with `/offline.html` (#546). It never
 * swaps code on its own: a new build waits until the person asks, through the
 * `app-update-ready` banner, so an update can never interrupt a streamed turn.
 *
 * Production only: in dev the worker would cache Vite's module responses and
 * serve stale code, and a failure to register must never break the app.
 */
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    initServiceWorker();
  });
}

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element #root not found");
}

/**
 * Drop the bootstrap shell from `index.html` once React has committed.
 *
 * The shell paints the first frame; it must not be in the accessibility tree
 * or focusable once the app is up. Removing it here — after the commit that
 * replaces the container — keeps the shell on screen until React has something
 * to show, so the handover is one colour and no blank frame.
 *
 * The same commit is what the desktop splash waits for (#963): the shell reveals
 * `main` and closes the splash when this reports in. It is sent on the frame
 * after the commit, so the window never appears half-painted, and it is a no-op
 * in the browser, which keeps this boot shell.
 */
function Boot() {
  useEffect(() => {
    removeBootShell();
    // Report once, on the frame after the commit so the window never appears
    // half-painted. A hidden macOS window can suspend requestAnimationFrame,
    // so a short timer reports anyway rather than stranding the splash until
    // its watchdog. Whichever fires first is the only report; cleanup cancels
    // the other.
    let reported = false;
    const report = () => {
      if (reported) {
        return;
      }
      reported = true;
      void signalSplashComplete();
    };
    const frame = requestAnimationFrame(report);
    const fallback = window.setTimeout(report, 250);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(fallback);
    };
  }, []);
  return <App />;
}

async function start() {
  if (!rootElement) {
    return;
  }
  await seedDesktopToken();
  createRoot(rootElement).render(
    <StrictMode>
      <Boot />
    </StrictMode>,
  );
}

void start();

/**
 * Replay work queued while the sidecar was unreachable once it appears (#1293).
 *
 * The outbox already records every local write; until now nothing drained it,
 * so work done in a browser tab never reached the desktop app. The sync target
 * probes for the sidecar and drains under the outbox's cross-tab guard, with the
 * record id as an idempotency key, so the work lands exactly once.
 *
 * A shared link is a read-only copy of someone else's work and holds no
 * workspace (#1292), so it neither probes the sidecar nor drains this browser's
 * outbox: opening a shared page must issue no `/api/**` request.
 */
function isSharedArtifactRoute(): boolean {
  return (
    sharedSnapshotFromLocation(window.location) !== null ||
    sharedTokenFromPath(window.location.pathname) !== null
  );
}

if (!isSharedArtifactRoute()) {
  void getStudioBff()
    .then((bff) => {
      startOutboxSync({ store: bff.store, target: sidecarSyncTarget() });
    })
    .catch(() => undefined);
}
