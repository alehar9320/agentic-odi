import { useState } from "react";

import { useStudio } from "../../state/StudioContext";
import { ChevronDownIcon, MoreIcon, SparkIcon } from "../icons";

/**
 * Starter reference data — matches the YC RFS topics from #1391.
 * This is a minimal inline dataset so the picker works without #1391 landing.
 */
export interface StarterReference {
  id: string;
  title: string;
  description: string;
  sourceUrl: string;
  featured: boolean;
}

export const STARTER_REFERENCES: StarterReference[] = [
  {
    id: "yc-rfs-winter-2027-ai-agents",
    title: "AI agents for enterprise workflows",
    description: "Replace fragile RPA with ODI-scoped agents that cite evidence.",
    sourceUrl: "https://www.ycombinator.com/rfs/ai-agents-enterprise-workflows",
    featured: true,
  },
  {
    id: "yc-rfs-winter-2027-dev-tools",
    title: "Developer tools that explain themselves",
    description: "Turn opaque CLI output into queryable evidence and outcomes.",
    sourceUrl: "https://www.ycombinator.com/rfs/dev-tools-explain-themselves",
    featured: true,
  },
  {
    id: "yc-rfs-winter-2027-climate-finance",
    title: "Climate finance for small projects",
    description: "Score and bundle micro-projects so capital flows to the long tail.",
    sourceUrl: "https://www.ycombinator.com/rfs/climate-finance-small-projects",
    featured: true,
  },
  {
    id: "yc-rfs-winter-2027-healthcare-admin",
    title: "Healthcare admin that patients can audit",
    description: "Make prior-authorization evidence transparent and appealable.",
    sourceUrl: "https://www.ycombinator.com/rfs/healthcare-admin-patients-audit",
    featured: false,
  },
  {
    id: "yc-rfs-winter-2027-supply-chain",
    title: "Supply-chain visibility without EDI",
    description: "Ingest unstructured carrier updates into a shared outcome graph.",
    sourceUrl: "https://www.ycombinator.com/rfs/supply-chain-visibility",
    featured: false,
  },
];

export function StarterReferencePicker({
  compact = false,
  onSelect,
  onStartOwn,
}: {
  /** Compact mode: 3 featured + toggle + own-context (for Hero). */
  compact?: boolean;
  /** Called when a starter reference is chosen. */
  onSelect?: (reference: StarterReference) => void;
  /** Called when "Start with my own context" is clicked. */
  onStartOwn?: () => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const { openSetup } = useStudio();

  const featured = STARTER_REFERENCES.filter((r) => r.featured);
  const more = STARTER_REFERENCES.filter((r) => !r.featured);
  const display = showAll ? STARTER_REFERENCES : featured;

  function handleSelect(reference: StarterReference) {
    onSelect?.(reference);
    // Also open setup so IntroConversation can load the reference
    openSetup();
  }

  function handleStartOwn() {
    onStartOwn?.();
    openSetup();
  }

  if (compact) {
    return (
      <div className="starter-picker starter-picker--compact" role="region" aria-label="Starter references">
        <div className="starter-picker__list" role="list">
          {display.map((ref) => (
            <button
              key={ref.id}
              type="button"
              className="starter-picker__item"
              onClick={() => handleSelect(ref)}
              title={ref.description}
            >
              <SparkIcon size={14} aria-hidden="true" />
              <span className="starter-picker__title">{ref.title}</span>
              <a
                className="starter-picker__source"
                href={ref.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                aria-label={`Source: ${ref.sourceUrl}`}
              >
                ↗
              </a>
            </button>
          ))}
          {!showAll && more.length > 0 && (
            <button
              type="button"
              className="starter-picker__toggle"
              onClick={() => setShowAll(true)}
            >
              <MoreIcon size={14} aria-hidden="true" />
              <span>{more.length} more…</span>
            </button>
          )}
          {showAll && (
            <button
              type="button"
              className="starter-picker__toggle"
              onClick={() => setShowAll(false)}
            >
              <ChevronDownIcon size={14} aria-hidden="true" />
              <span>Show fewer</span>
            </button>
          )}
        </div>
        {onStartOwn && (
          <button
            type="button"
            className="starter-picker__own-context quiet-action"
            onClick={handleStartOwn}
          >
            <SparkIcon size={14} aria-hidden="true" />
            Start with my own context
          </button>
        )}
      </div>
    );
  }

  // Full mode (for IntroConversation step) - not needed for #1392 but kept for completeness
  return (
    <div className="starter-picker" role="region" aria-label="Starter references">
      <h3 className="starter-picker__heading">Pick a starter reference</h3>
      <p className="starter-picker__lead">
        Explore a familiar problem from YC's Requests for Startups to see how ODI works.
      </p>
      <div className="starter-picker__list" role="list">
        {STARTER_REFERENCES.map((ref) => (
          <button
            key={ref.id}
            type="button"
            className="starter-picker__item"
            onClick={() => handleSelect(ref)}
          >
            <div className="starter-picker__content">
              <span className="starter-picker__title">{ref.title}</span>
              <span className="starter-picker__description">{ref.description}</span>
            </div>
            <a
              className="starter-picker__source"
              href={ref.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              aria-label={`Source: ${ref.sourceUrl}`}
            >
              ↗
            </a>
          </button>
        ))}
      </div>
      <button type="button" className="quiet-action starter-picker__own-context" onClick={handleStartOwn}>
        <SparkIcon size={14} aria-hidden="true" />
        Start with my own context
      </button>
    </div>
  );
}