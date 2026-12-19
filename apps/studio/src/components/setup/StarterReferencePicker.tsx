import { useState } from "react";

import {
  featuredStarterReferences,
  moreStarterReferences,
  type StarterReference,
} from "../../lib/starterReferences";

interface StarterReferencePickerProps {
  onSelect: (reference: StarterReference) => void;
  onUseOwn: () => void;
  /** Drops the lead sentence and keeps the strip to three cards by default. */
  compact?: boolean;
}

/**
 * Three published problems to start from, plus a way out for someone who
 * brought their own. The compact form is the empty-state strip; the full form
 * is the first screen of the context interview.
 */
export function StarterReferencePicker({
  onSelect,
  onUseOwn,
  compact = false,
}: StarterReferencePickerProps) {
  const [expanded, setExpanded] = useState(false);
  const more = moreStarterReferences();
  const references = expanded
    ? [...featuredStarterReferences(), ...more]
    : featuredStarterReferences();

  return (
    <section
      className={`starter-picker${compact ? " starter-picker--compact" : ""}`}
      aria-label="Starter references"
    >
      {compact ? null : (
        <p className="starter-picker__lead">
          Pick a familiar problem to see how this works, or bring your own context.
        </p>
      )}
      <ul className="starter-picker__list">
        {references.map((reference) => (
          <li key={reference.id} className="starter-picker__item">
            <button
              type="button"
              className="starter-picker__card"
              onClick={() => onSelect(reference)}
            >
              <span className="starter-picker__title">{reference.title}</span>
              <span className="starter-picker__summary">{reference.summary}</span>
              <span className="starter-picker__source">{reference.source_label}</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="starter-picker__actions">
        {more.length > 0 ? (
          <button
            type="button"
            className="starter-picker__more"
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? "Show fewer" : `Show ${more.length} more alternatives`}
          </button>
        ) : null}
        <button type="button" className="starter-picker__own" onClick={onUseOwn}>
          I'll enter my own context
        </button>
      </div>
    </section>
  );
}
