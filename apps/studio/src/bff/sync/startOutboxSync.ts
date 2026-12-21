import { drainOutbox } from "../outbox";
import type { LocalStore } from "../store/types";
import type { SyncTarget } from "./types";

export interface StartOutboxSyncOptions {
  store: LocalStore;
  target: SyncTarget;
  /** How often to probe for a reachable target. */
  intervalMs?: number;
}

export interface OutboxSyncHandle {
  /** Drain once now when the target is ready. Returns how many records were sent. */
  flush(): Promise<number>;
  stop(): void;
}

export const DEFAULT_SYNC_INTERVAL_MS = 30_000;

/**
 * Drain the outbox once the target becomes reachable, and again on every poll
 * while it stays reachable.
 *
 * Draining is safe to repeat: `drainOutbox` takes the cross-tab guard, and each
 * record carries its id as an idempotency key, so a record that already reached
 * the target is never applied twice. Overlapping ticks share one run.
 */
export function startOutboxSync(options: StartOutboxSyncOptions): OutboxSyncHandle {
  let running: Promise<number> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  function flush(): Promise<number> {
    if (running) {
      return running;
    }
    running = (async () => {
      try {
        if (!(await options.target.isReady())) {
          return 0;
        }
        const outcome = await drainOutbox({
          store: options.store,
          send: (record) => options.target.send(record),
        });
        return outcome.sent;
      } finally {
        running = null;
      }
    })();
    return running;
  }

  timer = setInterval(() => {
    void flush().catch(() => undefined);
  }, options.intervalMs ?? DEFAULT_SYNC_INTERVAL_MS);
  // A background poll must never keep a test process (or a closing tab) alive.
  (timer as { unref?: () => void }).unref?.();

  void flush().catch(() => undefined);

  return {
    flush,
    stop() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    },
  };
}
