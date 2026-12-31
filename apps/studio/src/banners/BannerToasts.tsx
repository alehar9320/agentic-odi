import { useEffect, useRef } from "react";

import { useNoticesActions, useToasts } from "../state/notices/NoticesContext";
import { useBanner } from "./BannerProvider";
import type { BannerKind } from "./types";

const TOAST_KIND: Record<string, BannerKind> = {
  success: "success",
  error: "error",
  info: "info",
};

/**
 * The last mile between the studio's existing `pushToast` calls and the banner
 * system.
 *
 * Every toast the studio raises becomes a banner, keyed by the toast id, so the
 * two cannot drift and no call site has to change. Only toasts that actually
 * left are cleared, so a new toast does not restart the animation of the ones
 * already on screen.
 *
 * Reads only the toast list from `NoticesContext`, so a settings or theme
 * change elsewhere never re-renders this component.
 */
export function BannerToasts() {
  const toasts = useToasts();
  const { reportVisibleToasts } = useNoticesActions();
  const { raise, dismiss, view } = useBanner();
  const shown = useRef<Set<string>>(new Set());

  useEffect(() => {
    const live = new Set(toasts.map((toast) => `toast-${toast.id}`));
    for (const key of shown.current) {
      if (!live.has(key)) {
        dismiss(key);
      }
    }
    for (const toast of toasts) {
      raise({
        kind: TOAST_KIND[toast.kind] ?? "info",
        key: `toast-${toast.id}`,
        body: toast.message,
        ...(toast.durationMs ? { durationMs: toast.durationMs } : {}),
        ...(toast.action
          ? { actions: [{ label: toast.action.label, run: toast.action.run, tone: "ghost" as const }] }
          : {}),
      });
    }
    shown.current = live;
  }, [toasts, raise, dismiss]);

  useEffect(() => {
    if (!reportVisibleToasts) {
      return;
    }
    const visibleIds = view.visible
      .filter((banner) => banner.id.startsWith("toast-"))
      .map((banner) => Number(banner.id.slice("toast-".length)))
      .filter((id) => Number.isFinite(id));
    reportVisibleToasts(visibleIds);
  }, [view.visible, reportVisibleToasts]);

  useEffect(() => {
    if (!reportVisibleToasts) {
      return;
    }
    return () => reportVisibleToasts(null);
  }, [reportVisibleToasts]);

  return null;
}
