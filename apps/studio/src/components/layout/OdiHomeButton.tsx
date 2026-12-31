import { useEffect, useRef, useState, type RefObject } from "react";

import { OdiMascot } from "../OdiMascot";
import {
  canvasSnapshot,
  emitOdiReaction,
  reactionForCanvasTransition,
  subscribeOdiReaction,
  type OdiCanvasSnapshot,
  type OdiReaction,
} from "../../lib/odiReactions";
import { PRODUCT_NAME } from "../../lib/brand";
import { useCanvasState } from "../../state/canvas/CanvasContext";

/** How long the mascot keeps its reaction keyframe if the browser never fires animationend. */
const REACTION_CLEAR_MS = 1200;

export interface OdiHomeButtonProps {
  /** The drawer's existing home action, including its mid-stream confirmation. */
  onClick: () => void;
  isOnHome: boolean;
  /** The streaming ask owns the popup, exactly as the icon button did. */
  ariaHasPopup?: "dialog";
  ariaExpanded?: boolean;
  /** The shell's focus ref, so Escape after the ask restores focus here. */
  inputRef?: RefObject<HTMLButtonElement | null>;
}

/**
 * The home control with Odi in it. The mascot is decoration: the button keeps
 * its text label, and the mark is aria-hidden. A real canvas transition plays
 * one finite reaction — first score, a score crossing 10, or a completed map —
 * and nothing plays on load, navigation, or a timer.
 */
export function OdiHomeButton({
  onClick,
  isOnHome,
  ariaHasPopup,
  ariaExpanded,
  inputRef,
}: OdiHomeButtonProps) {
  const { canvas } = useCanvasState();
  const [reaction, setReaction] = useState<OdiReaction | null>(null);
  const previousSnapshot = useRef<OdiCanvasSnapshot | null>(null);

  useEffect(() => subscribeOdiReaction(setReaction), []);

  // Canvas-derived triggers are read as before/after transitions, so mounting,
  // navigating, or a canvas that already held the work never replays anything.
  useEffect(() => {
    const next = canvasSnapshot(canvas);
    const previous = previousSnapshot.current;
    previousSnapshot.current = next;
    if (!previous) return;
    const kind = reactionForCanvasTransition(previous, next);
    if (kind) emitOdiReaction(kind);
  }, [canvas]);

  // Clear on the keyframe's end, and with a timer so the attribute cannot get
  // stuck when the browser suppresses the animation (reduced motion, no frames).
  useEffect(() => {
    if (!reaction) return;
    const timer = window.setTimeout(() => setReaction(null), REACTION_CLEAR_MS);
    return () => window.clearTimeout(timer);
  }, [reaction]);

  return (
    <button
      type="button"
      ref={inputRef}
      className={`brand brand--home${isOnHome ? " is-active" : ""}`}
      onClick={onClick}
      aria-label={`${PRODUCT_NAME}, go to home`}
      aria-current={isOnHome ? "page" : undefined}
      aria-haspopup={ariaHasPopup}
      aria-expanded={ariaExpanded}
      title="Home"
    >
      <span className="brand__mark" aria-hidden="true">
        {reaction ? (
          <span
            key={reaction.id}
            className="odi-react"
            data-odi-reaction={reaction.kind}
            onAnimationEnd={() => setReaction(null)}
          >
            <OdiMascot size={32} />
          </span>
        ) : (
          <OdiMascot size={32} />
        )}
      </span>
    </button>
  );
}
