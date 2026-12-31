import { useEffect, useState } from "react";

import { SAMPLE_JOB_NAME, SAMPLE_OUTCOMES, SAMPLE_OUTCOME_ID, SAMPLE_QUOTE, SAMPLE_QUOTE_SOURCE } from "../lib/sampleLoop";

/**
 * Scene one: hear the work.
 *
 * The person reads one customer sentence and picks the outcome it implies. The
 * two wrong picks are named for what they are — the workaround the quote
 * describes and a solution — so a miss teaches the distinction instead of
 * merely failing. Nothing is scored, stored, or fetched.
 */

type PickId = "outcome" | "workaround" | "solution";

interface Pick {
  id: PickId;
  text: string;
  /** Shown when this pick is chosen and it is not the outcome. */
  correction?: string;
}

const OUTCOME_TEXT =
  SAMPLE_OUTCOMES.find((outcome) => outcome.id === SAMPLE_OUTCOME_ID)?.statement ?? "";

const PICKS: Pick[] = [
  {
    id: "workaround",
    text: "Keep a shared spreadsheet tracking which config keys went into each deploy.",
    correction:
      "That is the workaround in the quote — the spreadsheet — not the outcome it implies. Try again.",
  },
  {
    id: "outcome",
    text: OUTCOME_TEXT,
  },
  {
    id: "solution",
    text: "Auto-sync the config spreadsheet into the deploy pipeline.",
    correction:
      "That is a solution. The outcome is what the person is trying to get done, before any solution. Try again.",
  },
];

export function HearScene() {
  const [picked, setPicked] = useState<PickId | null>(null);

  // The scene heading holds focus, so the number keys are read here.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      const index = ["1", "2", "3"].indexOf(event.key);
      if (index === -1) {
        return;
      }
      const target = event.target;
      if (target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) {
        return;
      }
      event.preventDefault();
      setPicked(PICKS[index].id);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const chosen = picked ? PICKS.find((pick) => pick.id === picked) ?? null : null;
  const solved = picked === "outcome";

  return (
    <div className="wizard-hear">
      <figure className="wizard-quote">
        <blockquote className="wizard-quote__text">“{SAMPLE_QUOTE}”</blockquote>
        <figcaption className="wizard-quote__source">
          <span className="badge badge--amber">Sample</span> {SAMPLE_QUOTE_SOURCE}
        </figcaption>
      </figure>

      <p className="wizard-hear__ask" id="wizard-hear-ask">
        Which outcome does that sentence imply?
      </p>

      <div className="wizard-hear__picks" role="group" aria-labelledby="wizard-hear-ask">
        {PICKS.map((pick, index) => {
          const selected = pick.id === picked;
          const correct = solved && selected;
          return (
            <button
              key={pick.id}
              type="button"
              className={
                correct
                  ? "wizard-pick is-correct"
                  : selected
                    ? "wizard-pick is-missed"
                    : "wizard-pick"
              }
              aria-pressed={selected}
              onClick={() => setPicked(pick.id)}
            >
              <span className="wizard-pick__key" aria-hidden="true">
                {index + 1}
              </span>
              <span className="wizard-pick__text">{pick.text}</span>
            </button>
          );
        })}
      </div>

      <div role="status" aria-live="polite">
        {solved ? (
          <div className="wizard-hear__reveal">
            <p className="wizard-hear__reveal-label">The job behind the quote</p>
            <p className="wizard-hear__reveal-text">{SAMPLE_JOB_NAME}</p>
          </div>
        ) : (
          <p className="wizard-hint">
            {chosen?.correction ?? "Pick one. The numbers come next."}
          </p>
        )}
      </div>
    </div>
  );
}
