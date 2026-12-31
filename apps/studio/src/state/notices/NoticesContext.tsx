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

/** Mirrors `DEFAULT_MAX_VISIBLE` in `banners/store.ts` so non-error toasts
 *  waiting behind persistent errors do not expire before they are shown. */
const MAX_VISIBLE_TOASTS = 3;

const TOAST_PRIORITY: Record<ToastKind, number> = {
  error: 3,
  info: 2,
  success: 1,
};

function defaultVisibleToastIds(toasts: Toast[]): Set<number> {
  const ordered = [...toasts].sort(
    (a, b) => TOAST_PRIORITY[b.kind] - TOAST_PRIORITY[a.kind] || b.id - a.id,
  );
  return new Set(ordered.slice(0, MAX_VISIBLE_TOASTS).map((toast) => toast.id));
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
  reportVisibleToasts?: (ids: number[] | null) => void;
} | null>(null);

export function NoticesProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [dismissedSidecarNotice, setDismissedSidecarNoticeState] = useState<boolean>(loadSidecarNoticeDismissed());
  const toastId = useRef(0);
  const toastsRef = useRef<Toast[]>(toasts);
  const reportedVisibleIds = useRef<Set<number> | null>(null);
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

  // A failure stays until the person dismisses it: an error that vanishes
  // while it is being read is the same as no error at all. Success and info
  // still expire on their own, but only once they hold a visible slot — if
  // persistent errors fill the stack, queued confirmations wait without
  // burning their display window unseen.
  const reconcileTimers = useCallback(
    (currentToasts: Toast[]) => {
      const visible = reportedVisibleIds.current ?? defaultVisibleToastIds(currentToasts);
      const byId = new Map(currentToasts.map((toast) => [toast.id, toast]));

      for (const id of Array.from(dismissTimers.current.keys())) {
        const toast = byId.get(id);
        if (!toast || toast.kind === "error" || !visible.has(id)) {
          clearDismissTimer(id);
        }
      }

      for (const toast of currentToasts) {
        if (toast.kind === "error" || !visible.has(toast.id) || dismissTimers.current.has(toast.id)) {
          continue;
        }
        dismissTimers.current.set(
          toast.id,
          window.setTimeout(() => {
            dismissTimers.current.delete(toast.id);
            setToasts((prev) => prev.filter((item) => item.id !== toast.id));
          }, toast.durationMs ?? 6000),
        );
      }
    },
    [clearDismissTimer],
  );

  useEffect(() => {
    toastsRef.current = toasts;
    reconcileTimers(toasts);
  }, [toasts, reconcileTimers]);

  const reportVisibleToasts = useCallback(
    (ids: number[] | null) => {
      reportedVisibleIds.current = ids === null ? null : new Set(ids);
      reconcileTimers(toastsRef.current);
    },
    [reconcileTimers],
  );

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
    () => ({
      pushToast,
      dismissToast,
      dismissedSidecarNotice,
      setDismissedSidecarNotice,
      reportVisibleToasts,
    }),
    [pushToast, dismissToast, dismissedSidecarNotice, setDismissedSidecarNotice, reportVisibleToasts],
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
