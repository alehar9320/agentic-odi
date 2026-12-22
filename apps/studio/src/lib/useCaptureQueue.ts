import { useCallback, useEffect, useMemo, useState } from "react";

import { getStudioBff } from "../bff/index";
import type { Outcome } from "../types";

export interface CaptureQueue {
  /** The captures still waiting to sync, oldest first. */
  queued: Outcome[];
  /** How many captures are waiting to sync, which is what the badge shows. */
  waiting: number;
  /** The captures the sidecar refused, kept so they are surfaced, not dropped. */
  failed: Outcome[];
  /** Re-read the queue from the store. */
  refresh: () => Promise<void>;
  /** Drop one queued capture by its id. */
  discard: (id: string) => Promise<void>;
}

/**
 * The offline capture queue, as the UI sees it: the waiting and refused
 * captures from the shared outbox. Delivery is the shared outbox sync's job
 * (`startOutboxSync`); this hook only keeps the badge in step with the store
 * on load, when the browser reconnects, and while anything is still queued.
 */
export function useCaptureQueue(): CaptureQueue {
  const [queued, setQueued] = useState<Outcome[]>([]);
  const [failed, setFailed] = useState<Outcome[]>([]);

  const refresh = useCallback(async () => {
    const bff = await getStudioBff();
    const [nextQueued, nextFailed] = await Promise.all([
      bff.listQueuedCaptures(),
      bff.listFailedCaptures(),
    ]);
    setQueued(nextQueued);
    setFailed(nextFailed);
  }, []);

  const discard = useCallback(
    async (id: string) => {
      const bff = await getStudioBff();
      await bff.discardQueuedCapture(id);
      await refresh();
    },
    [refresh],
  );

  useEffect(() => {
    // Wrapped so the first read is asynchronous: the store opens a database,
    // and a synchronous setState in the effect body would cascade renders.
    const load = async () => {
      await Promise.resolve();
      await refresh();
    };
    void load();
    const onOnline = () => {
      void refresh().catch(() => undefined);
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [refresh]);

  useEffect(() => {
    if (queued.length === 0 && failed.length === 0) {
      return;
    }
    // The shared outbox sync drains in the background; refresh while there is
    // something to show so the badge follows its acknowledgement.
    const timer = setInterval(() => {
      void refresh().catch(() => undefined);
    }, 3_000);
    return () => clearInterval(timer);
  }, [queued.length, failed.length, refresh]);

  return useMemo(
    () => ({ queued, waiting: queued.length, failed, refresh, discard }),
    [queued, failed, refresh, discard],
  );
}
