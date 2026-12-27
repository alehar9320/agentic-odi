import { useState } from "react";

import {
  featuredStarterReferences,
  moreStarterReferences,
  type StarterReference,
} from "../../lib/starterReferences";

export interface StarterReferencePickerProps {
  onSelect: (reference: StarterReference) => void;
  onUseOwn: () => void;
  /** The empty-state strip: three cards and a quieter secondary row. */
  compact?: boolean;
}

/**
 * A short list of familiar problems to borrow.
 *
 * Three featured references first, the rest behind one toggle, and an explicit
 * way out for someone who already has their own context. Nothing here invents
 * an answer: picking a reference only names the problem space the interview
 * will start from.
 */
export function StarterReferencePicker({
  onSelect,
  onUseOwn,
  compact = false,
}: StarterReferencePickerProps) {
  const [expanded, setExpanded] = useState(false);
  const more = moreStarterReferences();
  const shown = expanded
    ? [...featuredStarterReferences(), ...more]
    : featuredStarterReferences();

  return (
    <div
      className={compact ? "starter-picker starter-picker--compact" : "starter-picker"}
      role="group"
      aria-label="Starter references"
    >
      <ul className="starter-picker__list">
        {shown.map((reference) => (
          <li key={reference.id}>
            <button
              type="button"
              className="starter-picker__card"
              onClick={() => onSelect(reference)}
            >
              <span className="starter-picker__title">{reference.title}</span>
              <span className="starter-picker__tagline">{reference.tagline}</span>
              <span className="starter-picker__source">
                {reference.source.batch} · {reference.source.label}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <div className="starter-picker__actions">
        {more.length ? (
          <button
            type="button"
            className="quiet-action"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded ? "Show fewer" : `Show ${more.length} more alternatives`}
          </button>
        ) : null}
        <button type="button" className="quiet-action" onClick={onUseOwn}>
          {compact ? "Start with my own context" : "I'll enter my own context"}
        </button>
      </div>
    </div>
  );
}
