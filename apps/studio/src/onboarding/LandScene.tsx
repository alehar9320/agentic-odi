import { useEffect, useId, useMemo, useState } from "react";

import { OpportunityPlot } from "../components/canvas/OpportunityLandscape";
import {
  formatOpportunityScore,
  isUnderserved,
  opportunityArithmetic,
  opportunityPill,
} from "../lib/odi";
import {
  SAMPLE_EVIDENCE,
  SAMPLE_JOB_NAME,
  SAMPLE_MISSING_EVIDENCE,
  SAMPLE_OUTCOME_ID,
  SAMPLE_QUOTE,
  SAMPLE_QUOTE_SOURCE,
  SAMPLE_READINGS,
  sampleCanvas,
  scoreSampleOutcome,
} from "../lib/sampleLoop";
import type { Outcome } from "../types";

/**
 * Step 4: where it lands.
 *
 * The sample quote becomes a scored outcome on the existing wizard step. The
 * person picks which of three readings is the job; a wrong pick names what it
 * actually is, and the right one reveals the linked evidence and outcome
 * records. Two sliders then score that outcome with the real `opportunityScore`
 * and show the arithmetic before the number.
 *
 * The scored outcome is plotted on the landscape the person would use for
 * their own work, highlighted against two comparisons. It is labelled as a
 * sample everywhere, and the note names what the sample does not prove, so the
 * tour ends on the artifact rather than a summary.
 */
export function LandScene() {
  const [selectedOutcomeId, setSelectedOutcomeId] = useState<string | null>(
    SAMPLE_OUTCOME_ID,
  );
  const [hoveredOutcome, setHoveredOutcome] = useState<Outcome | null>(null);
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [importance, setImportance] = useState(9);
  const [satisfaction, setSatisfaction] = useState(3);
  const prefix = useId();
  const questionId = useId();

  const sampleOutcome = useMemo(
    () => scoreSampleOutcome(importance, satisfaction),
    [importance, satisfaction],
  );
  const score = sampleOutcome.opportunity_score ?? 0;
  const underserved = isUnderserved(score);
  const pill = opportunityPill(score);
  const canvas = useMemo(() => {
    const base = sampleCanvas();
    return {
      ...base,
      outcomes: base.outcomes.map((outcome) =>
        outcome.id === SAMPLE_OUTCOME_ID ? sampleOutcome : outcome,
      ),
    };
  }, [sampleOutcome]);

  const chosen = SAMPLE_READINGS.find((option) => option.id === chosenId) ?? null;
  const correct = chosen?.kind === "job";

  // 1 / 2 / 3 choose an answer, so the reading is completable from the keyboard.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      const index = Number(event.key) - 1;
      const reading = SAMPLE_READINGS[index];
      if (Number.isInteger(index) && reading) {
        event.preventDefault();
        setChosenId(reading.id);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const selectedOutcome = useMemo(
    () => canvas.outcomes.find((outcome) => outcome.id === selectedOutcomeId) ?? null,
    [canvas.outcomes, selectedOutcomeId],
  );

  return (
    <div className="wizard-land">
      <div className="card">
        <p className="card__id">Sample brief</p>
        <p className="card__statement">{SAMPLE_JOB_NAME}</p>
        <blockquote className="card__statement">“{SAMPLE_QUOTE}”</blockquote>
        <p className="card__meta">Source: {SAMPLE_QUOTE_SOURCE}</p>
      </div>

      <section className="wizard-land__reading" aria-labelledby={questionId}>
        <p className="wizard-land__question" id={questionId}>
          What is this person trying to get done?
        </p>
        <div className="wizard-land__answers" role="group" aria-labelledby={questionId}>
          {SAMPLE_READINGS.map((option, index) => {
            const selected = option.id === chosenId;
            const state = selected
              ? option.kind === "job"
                ? " is-correct"
                : " is-wrong"
              : "";
            return (
              <button
                key={option.id}
                type="button"
                className={`wizard-land__answer${selected ? " is-chosen" : ""}${state}`}
                aria-pressed={selected}
                onClick={() => setChosenId(option.id)}
              >
                <span className="wizard-land__answer-key" aria-hidden="true">
                  {index + 1}
                </span>
                <span>{option.text}</span>
              </button>
            );
          })}
        </div>

        {chosen ? (
          <p
            className={`wizard-land__verdict${correct ? " is-correct" : " is-wrong"}`}
            role="status"
          >
            {chosen.verdict}
          </p>
        ) : (
          <p className="wizard-hint">Choose one. A wrong pick costs nothing — try again.</p>
        )}

        {correct ? (
          <div className="wizard-land__records" role="group" aria-label="Sample records">
            <article className="card">
              <header className="card__head">
                <span className="card__id">Evidence record</span>
              </header>
              <blockquote className="card__statement">
                “{SAMPLE_EVIDENCE.content ?? SAMPLE_QUOTE}”
              </blockquote>
              <p className="card__meta">
                Source: {SAMPLE_EVIDENCE.source_name ?? SAMPLE_QUOTE_SOURCE}
              </p>
            </article>
            <article className="card">
              <header className="card__head">
                <span className="card__id">Outcome record — linked to the evidence</span>
              </header>
              <p className="card__statement">{sampleOutcome.statement}</p>
              <p className="card__meta">
                Evidence {SAMPLE_EVIDENCE.id} → outcome {sampleOutcome.id}
              </p>
            </article>
          </div>
        ) : null}
      </section>

      <section className="wizard-land__scoring" aria-label="Score the sample outcome">
        <p className="wizard-land__question">Score the outcome</p>
        <p className="card__statement">{sampleOutcome.statement}</p>
        <div className="wizard-land__sliders">
          <label className="wizard-land__slider" htmlFor={`${prefix}-importance`}>
            <span className="wizard-land__slider-name">Importance</span>
            <span className="wizard-land__slider-value">{importance}</span>
            <input
              id={`${prefix}-importance`}
              type="range"
              min={1}
              max={10}
              step={1}
              value={importance}
              onChange={(event) => setImportance(Number(event.target.value))}
            />
          </label>
          <label className="wizard-land__slider" htmlFor={`${prefix}-satisfaction`}>
            <span className="wizard-land__slider-name">Satisfaction</span>
            <span className="wizard-land__slider-value">{satisfaction}</span>
            <input
              id={`${prefix}-satisfaction`}
              type="range"
              min={1}
              max={10}
              step={1}
              value={satisfaction}
              onChange={(event) => setSatisfaction(Number(event.target.value))}
            />
          </label>
        </div>
        <p className="wizard-land__arithmetic" aria-live="polite">
          {opportunityArithmetic(importance, satisfaction)}
        </p>
        <p className="wizard-land__score">
          <span className="wizard-land__score-label">Opportunity</span>{" "}
          <b>{formatOpportunityScore(score)}</b>{" "}
          <span
            className={`wizard-land__band ${underserved ? "is-underserved" : "is-served"}`}
          >
            {pill.label}
          </span>
        </p>
        <p className="wizard-hint">
          The score is a sorting device, not a verdict. Drag satisfaction up and the label
          changes where the score crosses the threshold of 10.
        </p>
      </section>

      <p className="wizard-land__note">
        <span className="badge badge--amber">Sample</span> The outcome you just scored,
        plotted on the landscape you would use for your own work. Nothing here is yours
        yet.
      </p>

      <div className="wizard-land__plot">
        <OpportunityPlot
          outcomes={canvas.outcomes}
          selectedOutcomeId={selectedOutcomeId}
          highlightedOutcomeId={SAMPLE_OUTCOME_ID}
          onSelectOutcome={(id) =>
            setSelectedOutcomeId((prev) => (prev === id ? null : id))
          }
          onHoverOutcome={setHoveredOutcome}
          activeOutcome={hoveredOutcome}
          inspectedOutcome={hoveredOutcome ?? selectedOutcome}
          compact
        />
      </div>

      <div className="wizard-land__missing">
        <p className="wizard-land__missing-label">What the sample does not prove</p>
        <ul className="wizard-land__missing-list">
          {SAMPLE_MISSING_EVIDENCE.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}
