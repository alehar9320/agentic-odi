import { useEffect } from "react";

import { useStudio } from "../../state/StudioContext";
import type { PeekTarget } from "../../types";
import { CloseIcon } from "../icons";
import { OutcomeCard } from "../canvas/OutcomeCard";

interface PeekDrawerProps {
  target: PeekTarget;
  onClose: () => void;
}

/**
 * A peek drawer: a card's detail overlaid on the canvas, right side, fixed
 * width. It never reflows the canvas; closing restores focus to the card.
 *
 * Reduced motion: the drawer appears and disappears without a slide.
 */
export function PeekDrawer({ target, onClose }: PeekDrawerProps) {
  const { canvasState } = useStudio();
  const data = canvasState.data;
  const outcome = data?.outcomes.find((o) => o.id === target.id);

  // Escape closes the drawer without reaching the app-level handler (which
  // would return to the thread or stop streaming).
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  if (!outcome) {
    return null;
  }

  return (
    <>
      <button
        type="button"
        className="peek__scrim"
        aria-label="Close detail"
        onClick={onClose}
      />
      <aside
        className="peek"
        role="region"
        aria-label="Peek detail"
        tabIndex={-1}
      >
        <button
          type="button"
          className="peek__close"
          aria-label="Close detail"
          title="Close"
          onClick={onClose}
        >
          <CloseIcon size={16} />
        </button>
        <div className="peek__body">
          <OutcomeCard outcome={outcome} />
        </div>
      </aside>
    </>
  );
}
