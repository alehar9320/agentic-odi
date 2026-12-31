/**
 * One polite live region for the whole app.
 *
 * When `<Announcer />` is mounted at the root, `announce` hands each sentence
 * to its single queued `aria-live="polite"` region so bursts read in order
 * without talking over one another. When no React `<Announcer />` is subscribed
 * (e.g. headless store/receipt callers or isolated tests), it falls back to a
 * single shared `#studio-announcer` DOM node so write receipts are still heard.
 */

type Listener = (message: string) => void;

let listener: Listener | null = null;
let region: HTMLElement | null = null;
let pendingTimer: ReturnType<typeof setTimeout> | null = null;

function cancelPending(): void {
  if (pendingTimer !== null) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
}

function ensureRegion(): HTMLElement | null {
  if (typeof document === "undefined" || !document.body) {
    return null;
  }
  if (region && region.isConnected) {
    return region;
  }
  const existing = document.getElementById("studio-announcer");
  if (existing) {
    region = existing;
    return region;
  }
  const created = document.createElement("div");
  created.id = "studio-announcer";
  created.className = "sr-only";
  created.setAttribute("aria-live", "polite");
  created.setAttribute("aria-atomic", "true");
  document.body.appendChild(created);
  region = created;
  return region;
}

/**
 * Say one sentence. An empty/nullish message is a no-op.
 */
export function announce(message: string | null | undefined): void {
  if (!message) {
    return;
  }
  const sentence = message.trim();
  if (!sentence) {
    return;
  }
  if (listener) {
    listener(sentence);
    return;
  }
  const node = ensureRegion();
  if (!node) {
    return;
  }
  cancelPending();
  // Clear synchronously and restore on a later task: a live region only re-reads
  // text that actually changed, so assistive technology needs an observable
  // empty state between repeated identical sentences.
  node.textContent = "";
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    if (node.isConnected) {
      node.textContent = sentence;
    }
  }, 0);
}

/**
 * Make `next` the region that hears announcements. Returns the cleanup that
 * gives the slot back — and only if this listener still holds it, so an
 * unmounting region cannot disconnect the one that replaced it.
 */
export function subscribeToAnnouncements(next: Listener): () => void {
  listener = next;
  return () => {
    if (listener === next) {
      listener = null;
    }
  };
}

/** Test seam: forget the cached region/listener and cancel any pending restore. */
export function resetAnnouncer(): void {
  cancelPending();
  region = null;
  listener = null;
}
