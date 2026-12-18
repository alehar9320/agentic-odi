/**
 * One queue for the sentences a screen reader should hear.
 *
 * A confirmation that had no region of its own — a copied reply, a copied
 * record id — is said through here instead of a live region per component, so
 * a burst of copies is three sentences in order rather than three voices at
 * once. A toast keeps the banner's own Radix live region, and the changelog
 * modal keeps its region while it hides the shell behind it.
 *
 * `announce` pushes a sentence onto a single queue. `Announcer` renders that
 * queue into one `aria-live="polite"` region, one sentence at a time.
 */

type Listener = (message: string) => void;

let listener: Listener | null = null;

/**
 * Say one sentence. Called from anywhere — a component, a state module — and
 * heard through whichever `Announcer` is mounted. When none is mounted the
 * sentence is dropped rather than queued forever.
 */
export function announce(message: string): void {
  const sentence = message.trim();
  if (!sentence || !listener) {
    return;
  }
  listener(sentence);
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
