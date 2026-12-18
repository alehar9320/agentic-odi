import { useMediaQuery } from "../../lib/useMediaQuery";
import { useStudio } from "../../state/StudioContext";
import type { BriefingItem } from "../../types";

/** The card never grows past this many lines; the rest of a run is in the store. */
const MAX_LINES = 4;

const KIND_LABEL: Record<BriefingItem["kind"], string> = {
  added: "Added",
  changed: "Changed",
  failed: "Failed",
};

/**
 * The one thing a person reads with coffee: what the last finished run left.
 *
 * Every line is a record the store really holds — the banner never invents a
 * line to look busy, and an empty briefing says so. Activating a line opens the
 * record it names through the studio's one navigation path, so a briefing line
 * and a signal card land the person in the same place.
 *
 * The card hides once the reader dismisses that run id, and a later run shows
 * again: dismissal is per run, not permanent.
 */
export function BriefingBanner() {
  const { briefing, dismissedBriefings, dismissBriefing, openRecord } = useStudio();
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");

  if (!briefing || dismissedBriefings.includes(briefing.run_id)) {
    return null;
  }

  const items = briefing.items.slice(0, MAX_LINES);

  return (
    <section
      className={`card briefing-banner${reducedMotion ? " briefing-banner--still" : ""}`}
      aria-label="Since you were away"
    >
      <div className="card__head">
        <div>
          <span className="hero__eyebrow">From the last run</span>
          <h2 className="briefing-banner__title">Since you were away</h2>
        </div>
        <button
          type="button"
          className="quiet-action"
          onClick={() => dismissBriefing(briefing.run_id)}
        >
          Dismiss
        </button>
      </div>

      {items.length === 0 ? (
        <p className="briefing-banner__empty">Nothing changed overnight.</p>
      ) : (
        <ul className="briefing-banner__lines">
          {items.map((item) => (
            <li key={`${item.record_kind}:${item.record_id}`}>
              <button
                type="button"
                className="briefing-banner__line"
                onClick={() => openRecord(item.record_kind, item.record_id)}
              >
                <span className={`briefing-banner__kind briefing-banner__kind--${item.kind}`}>
                  {KIND_LABEL[item.kind]}
                </span>
                <span className="briefing-banner__text">{item.text}</span>
                <span className="sr-only">
                  {" \u2014 opens the "}
                  {item.record_kind} {item.record_id}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
