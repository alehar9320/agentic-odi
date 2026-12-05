import { useState } from "react";

import {
  allStarterReferences,
  featuredStarterReferences,
  moreStarterReferences,
} from "../../lib/starterReferences";
import { ExternalLinkIcon, SparkIcon } from "../icons";

export interface StarterReferencePickerProps {
  onSelect: (referenceId: string) => void;
  onUseOwn: () => void;
  compact?: boolean;
}

/**
 * A picker for curated starter references.
 *
 * In compact mode (Hero): shows exactly 3 featured references with a toggle
 * for 3 more, and a "Start with my own context" button.
 *
 * In full mode (IntroConversation): shows all 6 references grouped as
 * featured + more, with the same actions.
 */
export function StarterReferencePicker({
  onSelect,
  onUseOwn,
  compact = false,
}: StarterReferencePickerProps) {
  const [showMore, setShowMore] = useState(false);
  const featured = featuredStarterReferences();
  const more = moreStarterReferences();
  const visible = showMore ? allStarterReferences() : featured;

  return (
    <section className={`starter-picker${compact ? " starter-picker--compact" : ""}`}>
      <div className="starter-picker__list" role="list" aria-label="Starter references">
        {visible.map((ref) => (
          <article
            key={ref.id}
            className="starter-picker__card"
            role="listitem"
            tabIndex={0}
            onClick={() => onSelect(ref.id)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onSelect(ref.id);
              }
            }}
          >
            <header className="starter-picker__card-header">
              <SparkIcon size={16} className="starter-picker__spark" aria-hidden="true" />
              <h3 className="starter-picker__title">{ref.title}</h3>
            </header>
            <p className="starter-picker__problem">{ref.problem}</p>
            <footer className="starter-picker__card-footer">
              <a
                href={ref.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="starter-picker__source"
              >
                <ExternalLinkIcon size={12} aria-hidden="true" />
                <span>{ref.sourceLabel}</span>
              </a>
            </footer>
          </article>
        ))}
      </div>

      {featured.length < allStarterReferences().length && (
        <button
          type="button"
          className="starter-picker__toggle"
          onClick={() => setShowMore((prev) => !prev)}
        >
          {showMore ? "Show fewer" : `Show ${more.length} more alternatives`}
        </button>
      )}

      <div className="starter-picker__divider" aria-hidden="true" />

      <button type="button" className="starter-picker__own" onClick={onUseOwn}>
        <SparkIcon size={16} className="starter-picker__own-spark" aria-hidden="true" />
        <span>I'll enter my own context</span>
      </button>
    </section>
  );
}