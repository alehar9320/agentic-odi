import { useEffect, useRef } from "react";

import { getStudioBff } from "../bff";
import { versionLabel } from "../lib/brand";
import { useOnlineStatus } from "../lib/onlineStatus";
import { dismissAppUpdate, reloadForUpdate, useAppUpdate } from "../lib/swUpdate";
import { useStudio } from "../state/StudioContext";
import { useUpdateServiceOptional, useUpdateSnapshotOptional } from "../updater";
import { bannerView } from "../updater/machine";
import { useBanner } from "./BannerProvider";
import { appendNotice } from "./activityStore";
import type { BannerActionId } from "./types";

/**
 * The reactive half of the banner system.
 *
 * The store knows nothing about the studio; this component is the one place
 * that reads studio state and turns conditions into banners. Because it also
 * clears a banner when its condition goes away, a stale warning cannot linger —
 * the sidecar strip disappears the moment the sidecar answers.
 *
 * Adding a state-driven banner is a line here, not a new component.
 */
export function BannerBridge() {
  const { raise, resolve, view } = useBanner();
  const {
    llmHealth,
    streaming,
    storageFull,
  } = useStudio();
  const online = useOnlineStatus();
  const appUpdate = useAppUpdate();
  const desktopSnapshot = useUpdateSnapshotOptional();
  // Banners that are already in the activity history; a resolved banner leaves
  // the set so a later recurrence is recorded again.
  const recordedBanners = useRef(new Set<string>());

  useEffect(() => {
    const visibleIds = new Set(view.visible.map((banner) => banner.id));
    for (const id of [...recordedBanners.current]) {
      if (!visibleIds.has(id)) {
        recordedBanners.current.delete(id);
      }
    }
    for (const banner of view.visible) {
      if (recordedBanners.current.has(banner.id)) {
        continue;
      }
      recordedBanners.current.add(banner.id);
      void getStudioBff()
        .then((bff) =>
          appendNotice(bff, {
            severity: banner.severity,
            title: banner.title,
            detail: banner.body,
            context: null,
          }),
        )
        .catch(() => undefined);
    }
  }, [view.visible]);

  useEffect(() => {
    // One sentence when the connection goes, resolved when it comes back. The
    // stable kind means a flapping connection updates this row in place instead
    // of stacking a copy per event, so it is not repeated on every action.
    if (!online) {
      raise({ kind: "offline" });
    } else {
      resolve("offline");
    }
  }, [online, raise, resolve]);

  useEffect(() => {
    // A staged build is offered once, and never mid-sentence: while a turn is
    // streaming the offer waits, so activating the new worker cannot reload the
    // page under a reply that is still arriving.
    if (appUpdate.ready && !appUpdate.dismissed && !streaming) {
      raise({ kind: "app-update-ready", key: "app-update-ready" });
    } else {
      resolve("app-update-ready");
    }
  }, [appUpdate.ready, appUpdate.dismissed, streaming, raise, resolve]);

  useEffect(() => {
    const view = desktopSnapshot ? bannerView(desktopSnapshot) : null;
    if (view?.kind === "ready" && !streaming) {
      raise({
        kind: "update-ready",
        key: "update-ready",
        title: `${versionLabel(view.version)} ready`,
        body: view.pendingInstall
          ? "Updating closes and reopens Studio."
          : "Restart to apply, or it will update next time you open Studio.",
        actions: [
          {
            label: view.pendingInstall ? "Update & restart" : "Restart",
            action: "restart",
            tone: "primary",
          },
        ],
      });
    } else {
      resolve("update-ready");
    }
  }, [desktopSnapshot, streaming, raise, resolve]);

  useEffect(() => {
    // The offline strip is the one line while the browser has no network.
    if (!online) {
      raise({ kind: "offline" });
    } else {
      resolve("offline");
    }
  }, [online, raise, resolve]);

  useEffect(() => {
    // Same reason as the sidecar strip: the offline line says what still works.
    if (llmHealth.healthy === false && online) {
      raise({ kind: "model-offline" });
    } else {
      resolve("model-offline");
    }
  }, [llmHealth.healthy, online, raise, resolve]);

  // A full origin is not dismissed by a retry: the strip stays until the write
  // pause clears, which only happens when the person frees space or exports.
  useEffect(() => {
    if (storageFull) {
      raise({ kind: "storage-full" });
    } else {
      resolve("storage-full");
    }
  }, [storageFull, raise, resolve]);

  return null;
}

/**
 * Turns a banner button into a studio call, and a dismissal into a durable
 * choice. Imperative actions (recheck, open a panel) resolve here; anything else
 * is sent as the user's next message, so the agent keeps one authority and one
 * audit trail.
 */
export function useBannerActionDispatcher(): {
  onIntent: (intent: string) => void;
  onAction: (action: BannerActionId) => void;
  onDismiss: (id: string) => void;
} {
  const { dismiss } = useBanner();
  const updateService = useUpdateServiceOptional();
  const {
    recheckConnections,
    openSetup,
    openPanel,
    exportWorkspace,
    ask,
  } = useStudio();

  function onAction(action: BannerActionId) {
    switch (action) {
      case "recheck-sidecar":
        void recheckConnections();
        break;
      case "open-setup":
        openSetup();
        break;
      case "open-capture":
        openPanel("capture");
        break;
      case "open-jobmap":
        openPanel("jobmap");
        break;
      case "export-workspace":
        // The one way out of a full disk: take the work with you. Nothing is
        // cleared, and no write is retried.
        void exportWorkspace();
        break;
      case "install-update":
      case "restart":
        void updateService?.installAndRestart();
        break;
      case "reload-app":
        // Take the waiting worker and reload into the new build. This is the one
        // place an update activates, and only from a person's click.
        reloadForUpdate();
        break;
    }
  }

function onDismiss(id: string) {
    // The update offer is once per page: dismissing it must not bring it back on
    // the next render, and it must never loop.
    if (id === "app-update-ready") {
      dismissAppUpdate();
    } else if (id === "update-ready") {
      updateService?.dismiss();
    }
    dismiss(id);
  }

  return { onIntent: ask, onAction, onDismiss };
}
