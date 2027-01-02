import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { getStudioBff } from "../bff/index";
import { subscribeOutboxChanged } from "../bff/outbox";
import { DEFAULT_SYNC_CALL_TIMEOUT_MS } from "../bff/sync/startOutboxSync";
import { asStudioError, isTransportFailure, sendQueuedCapture } from "../api/studioApi";
import type { Outcome } from "../types";
import { isOnline, useOnlineStatus } from "./onlineStatus";

export interface CaptureQueue {
  /** The captures still waiting to sync, oldest first. */
  queued: Outcome[];
  /** How many captures are waiting to sync, which is what the badge shows. */
  waiting: number;
  /** The captures the sidecar refused, kept so they are surfaced, not dropped. */
  failed: Outcome[];
  /** Replay the queue now; returns how many were sent. */
  replay: () => Promise<number>;
  /** Re-read the queue from the store. */
  refresh: () => Promise<void>;
  /** Drop one queued capture by its id. */
  discard: (id: string) => Promise<void>;
}

function withDeadline<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const error = new Error(`${label} timed out after ${timeoutMs}ms`);
      error.name = "TimeoutError";
      reject(error);
    }, timeoutMs);
    (timer as { unref?: () => void }).unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * The offline capture queue, as the UI sees it: the waiting captures and a
 * replay.
 *
 * Replay runs when the browser comes back online, and the drain guard inside
 * the BFF makes it send each record at most once even if two tabs both call
 * it. Nothing here blocks the UI: the count updates after the replay settles,
 * and a capture that fails stays queued.
 */
export function useCaptureQueue(mcpUrl: string): CaptureQueue {
  const online = useOnlineStatus();
  const [queued, setQueued] = useState<Outcome[]>([]);
  const [failed, setFailed] = useState<Outcome[]>([]);
  const replayingRef = useRef(false);

  const refresh = useCallback(async () => {
    const bff = await getStudioBff();
    const [nextQueued, nextFailed] = await Promise.all([
      bff.listQueuedCaptures(),
      bff.listFailedCaptures(),
    ]);
    setQueued(nextQueued);
    setFailed(nextFailed);
  }, []);

  const replay = useCallback(async () => {
    if (replayingRef.current) {
      return 0;
    }
    replayingRef.current = true;
    try {
      const bff = await getStudioBff();
      const sent = await bff.replayCaptures(async (record) => {
        try {
          const outcome = await withDeadline(
            sendQueuedCapture(record, mcpUrl),
            DEFAULT_SYNC_CALL_TIMEOUT_MS,
            `capture send ${record.id}`,
          );
          return outcome.id ? { serverId: outcome.id } : undefined;
        } catch (error) {
          // Transport failures, timeouts, and retryable sidecar errors (e.g.
          // 502 while MCP is restarting) keep the capture pending for the next
          // attempt rather than marking it permanently refused.
          const problem = asStudioError(error);
          if (isTransportFailure(error) || problem.retryable) {
            throw error;
          }
          // A real refusal is not retried forever, but it is not dropped
          // either: mark it failed so the record is surfaced, and let the drain
          // skip past it to the captures behind it.
          await bff.failQueuedCapture(record.id, problem.message);
        }
      });
      await refresh();
      return sent;
    } finally {
      replayingRef.current = false;
    }
  }, [mcpUrl, refresh]);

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
      // A capture queued before a reload is still waiting. Try it now instead
      // of waiting for an `online` event that may never come: the sidecar can
      // return while the browser's own connection never changed. A sidecar
      // that is still gone fails the send as a transport failure, which the
      // drain keeps pending for the next attempt.
      if (isOnline()) {
        await replay().catch(() => undefined);
      }
    };
    void load();
    // Refresh whenever the background outbox sync drains or updates records.
    return subscribeOutboxChanged(() => {
      void refresh().catch(() => undefined);
    });
  }, [refresh, replay]);

  // Replay once each time the browser comes back online. Watching the count
  // too would re-enter whenever a failed record kept it up, so the trigger is
  // the transition, not the number.
  const wasOnline = useRef(online);
  useEffect(() => {
    const cameBack = online && !wasOnline.current;
    wasOnline.current = online;
    if (cameBack) {
      // A transport failure leaves the record pending for the next attempt; the
      // rejection is caught here so the automatic replay cannot surface as an
      // unhandled one.
      void replay().catch(() => undefined);
    }
  }, [online, replay]);

  return useMemo(
    () => ({ queued, waiting: queued.length, failed, replay, refresh, discard }),
    [queued, failed, replay, refresh, discard],
  );
}
