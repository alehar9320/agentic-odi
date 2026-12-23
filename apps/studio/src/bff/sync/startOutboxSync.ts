import { drainOutbox } from "../outbox";
import type { LocalStore } from "../store/types";
import type { SyncTarget } from "./types";

export interface StartOutboxSyncOptions {
  store: LocalStore;
  target: SyncTarget;
  /** How often to probe for a reachable target. */
  intervalMs?: number;
  /** Max time to wait for a single `isReady()` or `send()` call before aborting. */
  callTimeoutMs?: number;
}

export interface OutboxSyncHandle {
  /** Drain once now when the target is ready. Returns how many records were sent. */
  flush(): Promise<number>;
  stop(): void;
}

export const DEFAULT_SYNC_INTERVAL_MS = 30_000;
export const DEFAULT_SYNC_CALL_TIMEOUT_MS = 15_000;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`));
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
 * Drain the outbox once the target becomes reachable, and again on every poll
 * while it stays reachable.
 *
 * Draining is safe to repeat: `drainOutbox` takes the cross-tab guard, and each
 * record carries its id as an idempotency key, so a record that already reached
 * the target is never applied twice. Overlapping ticks share one run, and every
 * target call is bounded by a deadline so a stalled socket cannot pin the
 * guard or hold the lease forever.
 */
export function startOutboxSync(options: StartOutboxSyncOptions): OutboxSyncHandle {
  const callTimeoutMs = options.callTimeoutMs ?? DEFAULT_SYNC_CALL_TIMEOUT_MS;
  let running: Promise<number> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  function flush(): Promise<number> {
    if (running) {
      return running;
    }
    running = (async () => {
      try {
        const ready = await withTimeout(
          Promise.resolve(options.target.isReady()),
          callTimeoutMs,
          "outbox sync probe",
        );
        if (!ready) {
          return 0;
        }
        const outcome = await drainOutbox({
          store: options.store,
          send: (record) =>
            withTimeout(
              Promise.resolve(options.target.send(record)),
              callTimeoutMs,
              `outbox send ${record.entity} ${record.id}`,
            ),
        });
        return outcome.sent;
      } finally {
        running = null;
      }
    })();
    return running;
  }

  const trigger = () => {
    void flush().catch(() => undefined);
  };

  timer = setInterval(trigger, options.intervalMs ?? DEFAULT_SYNC_INTERVAL_MS);
  // A background poll must never keep a test process (or a closing tab) alive.
  (timer as { unref?: () => void }).unref?.();

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("online", trigger);
  }

  trigger();

  return {
    flush,
    stop() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("online", trigger);
      }
    },
  };
}
