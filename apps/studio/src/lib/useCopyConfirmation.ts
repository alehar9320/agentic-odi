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
export function useCopyConfirmation(scope?: string): {
  copied: boolean;
  failed: boolean;
  copy: (text: string) => Promise<boolean>;
} {
  const [outcome, setOutcome] = useState<{
    kind: "copied" | "failed";
    scope: string | undefined;
  } | null>(null);
  const [prevScope, setPrevScope] = useState(scope);
  if (prevScope !== scope) {
    setPrevScope(scope);
    if (outcome !== null) {
      setOutcome(null);
    }
  }

  const timer = useRef<number | null>(null);
  const generation = useRef(0);
  const activeScope = useRef(scope);

  useEffect(() => {
    activeScope.current = scope;
    generation.current += 1;
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  }, [scope]);

  useEffect(
    () => () => {
      generation.current += 1;
      if (timer.current !== null) {
        window.clearTimeout(timer.current);
      }
    },
    [],
  );

  /** Show one outcome for the shared window, replacing whatever was showing. */
  const settle = useCallback(
    (next: "copied" | "failed", callScope: string | undefined, callGen: number) => {
      if (generation.current !== callGen || activeScope.current !== callScope) {
        return;
      }
      setOutcome({ kind: next, scope: callScope });
      if (timer.current !== null) {
        window.clearTimeout(timer.current);
      }
      timer.current = window.setTimeout(() => {
        if (generation.current === callGen && activeScope.current === callScope) {
          setOutcome(null);
        }
      }, COPY_CONFIRMATION_MS);
    },
    [],
  );

  const copy = useCallback(
    async (text: string) => {
      const callGen = (generation.current += 1);
      const callScope = activeScope.current;
      if (!navigator.clipboard) {
        settle("failed", callScope, callGen);
        return false;
      }
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        settle("failed", callScope, callGen);
        return false;
      }
      settle("copied", callScope, callGen);
      return true;
    },
    [settle],
  );

  const current = outcome !== null && outcome.scope === scope ? outcome.kind : "idle";
  return { copied: current === "copied", failed: current === "failed", copy };
}
