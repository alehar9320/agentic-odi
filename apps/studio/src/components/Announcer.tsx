import { useEffect, useRef, useState } from "react";

import { subscribeToAnnouncements } from "../lib/announce";

/**
 * How long one sentence holds the region before the next takes it.
 *
 * Long enough that a screen reader finishes a short confirmation, short enough
 * that a burst of three actions does not feel stuck.
 */
const ANNOUNCE_GAP_MS = 1200;

/**
 * How long the region stays empty before a sentence is restored.
 *
 * Two identical confirmations in a row are still two sentences: if the text
 * never changes, a reader says nothing the second time. Clearing first makes
 * each one a change to the region.
 */
const ANNOUNCE_RESTORE_MS = 50;

/**
 * The one polite live region for outcome confirmations.
 *
 * It owns a queue, not a single string: a burst of three actions becomes three
 * sentences read in order, where three separate live regions would talk over
 * one another. Mounted once, near the root.
 */
export function Announcer() {
  const [current, setCurrent] = useState("");
  const queue = useRef<string[]>([]);
  const shown = useRef("");
  const timer = useRef<number | null>(null);
  const restore = useRef<number | null>(null);

  useEffect(() => {
    function advance() {
      const next = queue.current.shift();
      if (next === undefined) {
        timer.current = null;
        shown.current = "";
        setCurrent("");
        return;
      }
      if (next === shown.current) {
        // Clear first, restore in a later task, so an identical sentence is
        // heard again rather than deduplicated by an unchanged region.
        shown.current = "";
        setCurrent("");
        restore.current = window.setTimeout(() => {
          restore.current = null;
          shown.current = next;
          setCurrent(next);
        }, ANNOUNCE_RESTORE_MS);
      } else {
        shown.current = next;
        setCurrent(next);
      }
      timer.current = window.setTimeout(advance, ANNOUNCE_GAP_MS);
    }

    const unsubscribe = subscribeToAnnouncements((message) => {
      queue.current.push(message);
      if (timer.current === null) {
        advance();
      }
    });

    return () => {
      unsubscribe();
      if (timer.current !== null) {
        window.clearTimeout(timer.current);
        timer.current = null;
      }
      if (restore.current !== null) {
        window.clearTimeout(restore.current);
        restore.current = null;
      }
    };
  }, []);

  return (
    <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
      {current}
    </p>
  );
}
