import { useCallback, useEffect, useRef, useState } from "react";

/**
 * How long a "Copied" confirmation holds before the control reads "Copy" again.
 *
 * Short enough that a second copy re-triggers it without waiting, long enough
 * that the tick is seen. Shared by every copy control so the confirmation does
 * not time out at a different pace in two places.
 */
export const COPY_CONFIRMATION_MS = 1600;

/**
 * Copy text and confirm the outcome in place for `COPY_CONFIRMATION_MS`.
 *
 * Returns `copied` and `failed` for the control to read, and a `copy` that
 * resolves to whether the clipboard accepted the write. A refused write says
 * so instead of leaving the control reading "Copy" as if nothing happened. A
 * second copy restarts the confirmation rather than stacking timers.
 */
export function useCopyConfirmation(): {
  copied: boolean;
  failed: boolean;
  copy: (text: string) => Promise<boolean>;
} {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) {
        window.clearTimeout(timer.current);
      }
    },
    [],
  );

  /** Show one outcome for the shared window, replacing whatever was showing. */
  const settle = useCallback((next: "copied" | "failed") => {
    setStatus(next);
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
    }
    timer.current = window.setTimeout(() => setStatus("idle"), COPY_CONFIRMATION_MS);
  }, []);

  const copy = useCallback(
    async (text: string) => {
      if (!navigator.clipboard) {
        settle("failed");
        return false;
      }
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        settle("failed");
        return false;
      }
      settle("copied");
      return true;
    },
    [settle],
  );

  return { copied: status === "copied", failed: status === "failed", copy };
}
