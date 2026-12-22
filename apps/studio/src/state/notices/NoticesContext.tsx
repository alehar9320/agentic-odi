/* eslint-disable react-refresh/only-export-components -- context module intentionally exports the hooks alongside the provider */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { appendNotice } from "../../banners/activityStore";
import { getStudioBff } from "../../bff";

export type ToastKind = "success" | "error" | "info";

export interface Toast {
  id: number;
  kind: ToastKind;
  message: string;
  /** One-off callback, for a toast that can hand back what it just took. */
  action?: { label: string; run: () => void };
  /** How long the toast stays up. Defaults to six seconds. */
  durationMs?: number;
}

export const SIDECAR_NOTICE_DISMISSED_KEY = "studio.sidecarNoticeDismissed";

function loadSidecarNoticeDismissed(): boolean {
  try {
    return localStorage.getItem(SIDECAR_NOTICE_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

/** Subscribes only to the toast list: re-renders when a toast appears or leaves. */
const ToastsContext = createContext<{ toasts: Toast[] } | null>(null);

/** Subscribes only to notices actions: identity-stable, so action-only consumers
 *  do not re-render when the toast list changes. */
const NoticesActionsContext = createContext<{
  pushToast: (
    kind: ToastKind,
    message: string,
    options?: { action?: { label: string; run: () => void }; durationMs?: number },
  ) => number;
  dismissToast: (id: number) => void;
  dismissedSidecarNotice: boolean;
  setDismissedSidecarNotice: (dismissed: boolean) => void;
} | null>(null);

export function NoticesProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [dismissedSidecarNotice, setDismissedSidecarNoticeState] = useState<boolean>(loadSidecarNoticeDismissed());
  const toastId = useRef(0);
  /** Pending auto-dismiss timers, so an unmount cannot leave one to fire into a
   *  torn-down window (and dismiss a toast on a provider that no longer exists). */
  const dismissTimers = useRef(new Map<number, number>());

  useEffect(() => {
    const timers = dismissTimers.current;
    return () => {
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
    };
  }, []);

  const clearDismissTimer = useCallback((id: number) => {
    const timer = dismissTimers.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      dismissTimers.current.delete(id);
    }
  }, []);

  const pushToast = useCallback(
    (
      kind: ToastKind,
      message: string,
      options?: { action?: { label: string; run: () => void }; durationMs?: number },
    ) => {
      const id = (toastId.current += 1);
      setToasts((prev) => [
        ...prev,
        {
          id,
          kind,
          message,
          ...(options?.action ? { action: options.action } : {}),
          ...(options?.durationMs ? { durationMs: options.durationMs } : {}),
        },
      ]);
      dismissTimers.current.set(
        id,
        window.setTimeout(() => {
          dismissTimers.current.delete(id);
          setToasts((prev) => prev.filter((toast) => toast.id !== id));
        }, options?.durationMs ?? 6000),
      );
      // Every toast also lands in the persistent activity history (#406).
      const severity = kind === "error" ? "critical" : kind === "success" ? "success" : "info";
      void getStudioBff()
        .then((bff) => appendNotice(bff, { severity, title: message, detail: "", context: null }))
        .catch(() => undefined);
      return id;
    },
    [],
  );

  const dismissToast = useCallback(
    (id: number) => {
      clearDismissTimer(id);
      setToasts((prev) => prev.filter((toast) => toast.id !== id));
    },
    [clearDismissTimer],
  );

  const setDismissedSidecarNotice = useCallback((dismissed: boolean) => {
    setDismissedSidecarNoticeState(dismissed);
    try {
      localStorage.setItem(SIDECAR_NOTICE_DISMISSED_KEY, dismissed ? "1" : "0");
    } catch {
      /* storage unavailable */
    }
  }, []);

  /** Re-renders only when the list actually changes. */
  const toastsValue = useMemo(() => ({ toasts }), [toasts]);
  /** Identity-stable unless a notice is dismissed. */
  const actionsValue = useMemo(
    () => ({ pushToast, dismissToast, dismissedSidecarNotice, setDismissedSidecarNotice }),
    [pushToast, dismissToast, dismissedSidecarNotice, setDismissedSidecarNotice],
  );

  return (
    <ToastsContext.Provider value={toastsValue}>
      <NoticesActionsContext.Provider value={actionsValue}>
        {children}
      </NoticesActionsContext.Provider>
    </ToastsContext.Provider>
  );
}

/** The toast list: re-renders when toasts are added or cleared. */
export function useToasts(): Toast[] {
  const context = useContext(ToastsContext);
  if (!context) {
    throw new Error("useToasts must be used within a NoticesProvider");
  }
  return context.toasts;
}

/** Notices actions: identity-stable across toast pushes. */
export function useNoticesActions() {
  const context = useContext(NoticesActionsContext);
  if (!context) {
    throw new Error("useNoticesActions must be used within a NoticesProvider");
  }
  return context;
}
