import { useSyncExternalStore } from "react";

import { SERVICE_WORKER_URL } from "./swRouting";

/**
 * The update handshake between the page and the service worker.
 *
 * The worker never calls `skipWaiting` on its own, so a new build waits until the
 * page says the moment is safe. This module is the page side of that deal: it
 * notices a waiting worker, tells the app so it can offer a reload, and takes the
 * waiting worker only when the person asks.
 *
 * The rules are plain functions over a narrow interface, so a unit test can drive
 * the whole handshake without a service-worker global.
 */

/** The subset of `ServiceWorker` the handshake uses. */
export interface WorkerLike {
  state: string;
  addEventListener(type: "statechange", listener: () => void): void;
  postMessage(message: unknown): void;
}

/** The subset of `ServiceWorkerRegistration` the handshake uses. */
export interface RegistrationLike {
  waiting: WorkerLike | null;
  installing: WorkerLike | null;
  addEventListener(type: "updatefound", listener: () => void): void;
  removeEventListener(type: "updatefound", listener: () => void): void;
  update?: () => Promise<unknown>;
}

/** Minimum interval between visibility-triggered service worker update checks. */
export const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1_000;

/** The subset of `ServiceWorkerContainer` the handshake uses. */
export interface ContainerLike {
  controller: unknown;
  addEventListener(
    type: "controllerchange",
    listener: () => void,
    options?: { once?: boolean },
  ): void;
  register(scriptURL: string): Promise<RegistrationLike>;
}

/**
 * Whether a waiting worker is an update for this page.
 *
 * A page with no controller is a first install: the new worker activates at once
 * and there is nothing to offer. A controlled page with a waiting worker has a
 * new build staged, which is the one case worth a reload.
 */
export function isUpdateWaiting(registration: RegistrationLike, controlled: boolean): boolean {
  return controlled && registration.waiting !== null;
}

export interface UpdateWatch {
  registration: RegistrationLike;
  /**
   * Whether this page is already controlled by a worker, read live.
   *
   * Read at report time, not capture time: a first load registers the worker and
   * becomes controlled only after it activates, so a value captured when the
   * watch is attached can be stale by the time a build is staged.
   */
  isControlled: () => boolean;
  /** Whether the browser is online; offline boots must not evict cached assets. */
  isOnline?: () => boolean;
  /** Called once when a new build is waiting. */
  onUpdateReady: () => void;
}

/**
 * Watch a registration for a new build.
 *
 * If a worker is already waiting at boot while online, it is silently asked to
 * skipWaiting (no reload) so fresh loads/refreshes land on the latest build.
 * Mid-session installs (`updatefound`) fire `onUpdateReady` at most once.
 */
export function watchForUpdates({
  registration,
  isControlled,
  isOnline = () => typeof navigator === "undefined" || navigator.onLine !== false,
  onUpdateReady,
}: UpdateWatch): () => void {
  let fired = false;
  const report = () => {
    if (!fired && isUpdateWaiting(registration, isControlled())) {
      fired = true;
      onUpdateReady();
    }
  };

  // Follow an installing worker to `installed`, when it is waiting but not yet
  // controlling. The listener is attached defensively: the worker may already be
  // installed by the time we get here.
  const track = (installing: WorkerLike | null) => {
    if (!installing) {
      return;
    }
    const onStateChange = () => {
      if (installing.state === "installed") {
        report();
      }
    };
    installing.addEventListener("statechange", onStateChange);
    onStateChange();
  };

  const onUpdateFound = () => track(registration.installing);

  registration.addEventListener("updatefound", onUpdateFound);
  // An install already under way when the watch attached: its `updatefound` may
  // have fired before the listener existed, so follow it directly.
  track(registration.installing);
  // A worker already waiting when this page loaded: silently activate it when
  // online so fresh loads and manual refreshes land on the latest build.
  if (isUpdateWaiting(registration, isControlled()) && isOnline()) {
    registration.waiting?.postMessage({ type: "SKIP_WAITING" });
  }

  return () => registration.removeEventListener("updatefound", onUpdateFound);
}

/**
 * Take a waiting worker and reload once it controls the page.
 *
 * `skipWaiting` is only ever asked for here, from a person's click. The reload
 * waits for `controllerchange` so the new worker — and its new cache — serves the
 * next document, rather than reloading into the old one. It reloads at most once,
 * so the update can never loop.
 *
 * The listener is registered `once`, so it cannot outlive the reload it was
 * attached for: a later `controllerchange` from a second update that day must not
 * fire a stale reload. The `reloaded` flag covers a duplicate dispatch that
 * arrives before the browser deregisters the listener.
 */
export function activateWaiting(
  registration: RegistrationLike,
  container: {
    addEventListener(
      type: "controllerchange",
      listener: () => void,
      options?: { once?: boolean },
    ): void;
  },
  reload: () => void,
): boolean {
  const waiting = registration.waiting;
  if (!waiting) {
    return false;
  }
  let reloaded = false;
  const onControllerChange = () => {
    if (reloaded) {
      return;
    }
    reloaded = true;
    reload();
  };
  container.addEventListener("controllerchange", onControllerChange, { once: true });
  waiting.postMessage({ type: "SKIP_WAITING" });
  return true;
}

/** What the shell reads to decide whether to offer a reload. */
export interface AppUpdateState {
  /** A new build is staged and waiting. */
  ready: boolean;
  /** The person hid the offer; it stays hidden for this page. */
  dismissed: boolean;
}

const EMPTY: AppUpdateState = { ready: false, dismissed: false };

let state: AppUpdateState = EMPTY;
let registration: RegistrationLike | null = null;
let container: ContainerLike | null = null;
const listeners = new Set<() => void>();

function setState(next: Partial<AppUpdateState>): void {
  const merged = { ...state, ...next };
  if (merged.ready === state.ready && merged.dismissed === state.dismissed) {
    return;
  }
  state = merged;
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

function getSnapshot(): AppUpdateState {
  return state;
}

/** Subscribe to the update offer. Defaults to nothing waiting. */
export function useAppUpdate(): AppUpdateState {
  return useSyncExternalStore(subscribe, getSnapshot, () => EMPTY);
}

/** Hide the reload offer for this page. */
export function dismissAppUpdate(): void {
  setState({ dismissed: true });
}

/**
 * Reload into the new build, once.
 *
 * The waiting worker is asked to take over; the reload waits for it to control
 * the page. With no waiting worker — a stale tab, a test — a plain reload is the
 * honest fallback, so the button is never dead. `reload` is injected so a test can
 * watch the handshake without navigating.
 */
export function reloadForUpdate(reload: () => void = () => window.location.reload()): void {
  if (
    registration &&
    activateWaiting(registration, container ?? window.navigator.serviceWorker, reload)
  ) {
    return;
  }
  reload();
}

/** Reset module state. Tests only. */
export function resetAppUpdateForTests(): void {
  state = EMPTY;
  registration = null;
  container = null;
  listeners.clear();
}

/**
 * Ask a waiting worker to skipWaiting when the page is hidden/unloading, without
 * attaching a reload listener, so the next navigation loads the new build.
 */
export function activateWaitingOnPageHide(
  registration: RegistrationLike,
  target: Pick<Window, "addEventListener" | "removeEventListener"> | undefined =
    typeof window === "undefined" ? undefined : window,
): () => void {
  if (!target) {
    return () => {};
  }
  const onPageHide = () => {
    registration.waiting?.postMessage({ type: "SKIP_WAITING" });
  };
  target.addEventListener("pagehide", onPageHide);
  return () => target.removeEventListener("pagehide", onPageHide);
}

/**
 * Register the worker and watch for the next build.
 *
 * Production only: in dev the worker would cache Vite's module responses and
 * serve stale code, and a failure to register must never break the app. Returns
 * the disposer so a test can stop the watch.
 */
export function initServiceWorker(
  serviceWorker: ContainerLike | undefined = typeof navigator === "undefined"
    ? undefined
    : (navigator.serviceWorker as ContainerLike | undefined),
  onReady: () => void = () => setState({ ready: true }),
): () => void {
  if (!serviceWorker) {
    return () => {};
  }
  container = serviceWorker;
  let disposed = false;
  let disposeWatch: () => void = () => {};
  let disposePageHide: () => void = () => {};
  let disposeVisibility: () => void = () => {};

  void serviceWorker
    .register(SERVICE_WORKER_URL)
    .then((registered) => {
      if (disposed) {
        return;
      }
      registration = registered;
      disposeWatch = watchForUpdates({
        registration: registered,
        isControlled: () => Boolean(serviceWorker.controller),
        onUpdateReady: onReady,
      });
      disposePageHide = activateWaitingOnPageHide(registered);

      if (typeof document !== "undefined") {
        let lastCheckAt = Date.now();
        const onVisibilityChange = () => {
          if (document.visibilityState !== "visible") {
            return;
          }
          const now = Date.now();
          if (now - lastCheckAt >= UPDATE_CHECK_INTERVAL_MS) {
            lastCheckAt = now;
            void registered.update?.().catch(() => undefined);
          }
        };
        document.addEventListener("visibilitychange", onVisibilityChange);
        disposeVisibility = () => document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    })
    .catch(() => {
      // An unregistered worker costs the offline shell, not the app.
    });
  return () => {
    disposed = true;
    disposeWatch();
    disposePageHide();
    disposeVisibility();
  };
}
