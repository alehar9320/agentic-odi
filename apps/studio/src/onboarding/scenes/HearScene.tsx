import { useEffect, useState } from "react";

import { SAMPLE_JOB_NAME, SAMPLE_QUOTE, SAMPLE_QUOTE_SOURCE } from "../../lib/sampleLoop";
import { SAMPLE_PARAPHRASES } from "../content";

/**
 * Scene one: hear it.
 *
 * One labelled sample quote and three paraphrases. Two of them are refused by
 * name — the workaround the customer already uses and a solution to build — and
 * the person can try again. The correct pick reveals the job statement.
 */
export function HearScene() {
  const [picked, setPicked] = useState<string | null>(null);
  const chosen = SAMPLE_PARAPHRASES.find((entry) => entry.id === picked) ?? null;
  const solved = chosen?.verdict === "job";

  // 1/2/3 choose a paraphrase, so the scene is completable without a pointer.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const index = Number(event.key) - 1;
      const entry = SAMPLE_PARAPHRASES[index];
      if (event.key.length === 1 && entry) {
        event.preventDefault();
        setPicked(entry.id);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="wizard-hear">
      <figure className="wizard-quote">
        <blockquote className="wizard-quote__text">“{SAMPLE_QUOTE}”</blockquote>
        <figcaption className="wizard-quote__source">{SAMPLE_QUOTE_SOURCE}</figcaption>
      </figure>

      <p className="wizard-hint">Which sentence names what the customer is trying to do?</p>

      <div className="wizard-choices" role="group" aria-label="Paraphrases of the quote">
        {SAMPLE_PARAPHRASES.map((entry, index) => {
          const selected = entry.id === picked;
          return (
            <button
              key={entry.id}
              type="button"
              className="wizard-choice"
              aria-pressed={selected}
              onClick={() => setPicked(entry.id)}
            >
              <span className="wizard-choice__key" aria-hidden="true">
                {index + 1}
              </span>
              <span className="wizard-choice__text">{entry.text}</span>
            </button>
          );
        })}
      </div>

      {chosen && !solved ? (
        <p className="wizard-verdict wizard-verdict--no" role="status">
          Not quite. {chosen.refusal} Try another.
        </p>
      ) : null}

      {solved ? (
        <div className="wizard-job" role="status">
          <p className="wizard-job__label">That is the job statement.</p>
          <p className="wizard-job__text">{SAMPLE_JOB_NAME}</p>
        </div>
      ) : null}
    </div>
  );
}
