import { useState } from "react";

import { CompassIcon, SparkIcon } from "../components/icons";

export type StarterReferencePickerMode = "full" | "compact";

export interface StarterReference {
  id: string;
  title: string;
  description: string;
  sourceUrl: string;
  sourceLabel: string;
}

interface StarterReferencePickerProps {
  mode?: StarterReferencePickerMode;
  onSelect: (reference: StarterReference) => void;
  onStartOwn: () => void;
}

/**
 * A picker for starter references — familiar problem spaces from YC's
 * Requests for Startups that users can explore to see how ODI works.
 *
 * In `compact` mode (Hero), shows 3 featured references + "More" toggle + "Start with my own context".
 * In `full` mode (IntroConversation), shows all references with descriptions.
 */
export function StarterReferencePicker({
  mode = "full",
  onSelect,
  onStartOwn,
}: StarterReferencePickerProps) {
  const [expanded, setExpanded] = useState(false);
  const references = getStarterReferences();

  const featured = references.slice(0, 3);

  const displayRefs = mode === "compact" && !expanded ? featured : references;

  return (
    <div className={`starter-picker starter-picker--${mode}`}>
      <div className="starter-picker__list" role="list" aria-label="Starter references">
        {displayRefs.map((ref) => (
          <button
            key={ref.id}
            type="button"
            className="starter-picker__item"
            onClick={() => onSelect(ref)}
          >
            <span className="starter-picker__icon" aria-hidden="true">
              <CompassIcon size={20} />
            </span>
            <div className="starter-picker__content">
              <span className="starter-picker__title">{ref.title}</span>
              {mode === "full" && (
                <span className="starter-picker__description">{ref.description}</span>
              )}
            </div>
            <span className="starter-picker__badge">
              <SparkIcon size={12} />
              YC RFS
            </span>
          </button>
        ))}
      </div>

      {mode === "compact" && references.length > 3 && (
        <button
          type="button"
          className="starter-picker__toggle"
          onClick={() => setExpanded(!expanded)}
          aria-expanded={expanded}
        >
          {expanded ? "Show fewer" : `Show all ${references.length} references`}
        </button>
      )}

      <button
        type="button"
        className="starter-picker__own"
        onClick={onStartOwn}
      >
        <SparkIcon size={16} />
        Start with my own context
      </button>

      {mode === "full" && (
        <p className="starter-picker__note">
          Each reference is a real YC Request for Startups topic. You can switch
          references or start your own at any time from the reference bar.
        </p>
      )}
    </div>
  );
}

/**
 * The curated list of starter references. Each is a real YC RFS topic
 * with a stable id, title, description, and external source link.
 */
export interface StarterReference {
  id: string;
  title: string;
  description: string;
  sourceUrl: string;
  sourceLabel: string;
}

function getStarterReferences(): StarterReference[] {
  return [
    {
      id: "ai-dev-tools",
      title: "AI developer tools that actually reduce toil",
      description:
        "Teams spend hours on repetitive coding tasks that AI could handle — but most tools add friction instead of removing it.",
      sourceUrl: "https://www.ycombinator.com/rfs/ai-developer-tools",
      sourceLabel: "YC RFS · AI Developer Tools",
    },
    {
      id: "b2b-saas-pricing",
      title: "B2B SaaS pricing that matches customer value",
      description:
        "Usage-based and outcome-based pricing models are hard to implement, so most companies default to seats and leave money on the table.",
      sourceUrl: "https://www.ycombinator.com/rfs/b2b-saas-pricing",
      sourceLabel: "YC RFS · B2B SaaS Pricing",
    },
    {
      id: "clinical-trial-recruiting",
      title: "Clinical trial recruiting that finds patients faster",
      description:
        "80% of trials miss enrollment deadlines because finding eligible patients is still a manual, fragmented process.",
      sourceUrl: "https://www.ycombinator.com/rfs/clinical-trial-recruiting",
      sourceLabel: "YC RFS · Clinical Trial Recruiting",
    },
    {
      id: "construction-project-visibility",
      title: "Construction project visibility for owners",
      description:
        "Project owners can't see real-time status across trades, so delays and cost overruns are discovered months too late.",
      sourceUrl: "https://www.ycombinator.com/rfs/construction-project-visibility",
      sourceLabel: "YC RFS · Construction Project Visibility",
    },
    {
      id: "government-procurement",
      title: "Government procurement that doesn't take 18 months",
      description:
        "Vendors and agencies both lose — vendors to compliance overhead, agencies to limited competition and inflated prices.",
      sourceUrl: "https://www.ycombinator.com/rfs/government-procurement",
      sourceLabel: "YC RFS · Government Procurement",
    },
    {
      id: "legacy-code-modernization",
      title: "Legacy code modernization without the rewrite risk",
      description:
        "Enterprises have billions of lines of COBOL and Java that can't be rewritten — they need incremental, verified modernization.",
      sourceUrl: "https://www.ycombinator.com/rfs/legacy-code-modernization",
      sourceLabel: "YC RFS · Legacy Code Modernization",
    },
    {
      id: "supply-chain-visibility",
      title: "Supply chain visibility beyond tier 1",
      description:
        "Most companies only see direct suppliers. Disruptions in tier 2 and 3 cascade invisibly until shelves are empty.",
      sourceUrl: "https://www.ycombinator.com/rfs/supply-chain-visibility",
      sourceLabel: "YC RFS · Supply Chain Visibility",
    },
  ];
}