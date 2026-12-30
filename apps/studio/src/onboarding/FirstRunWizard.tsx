import { useCallback, useEffect, useId, useRef, useState } from "react";

import { useStudio } from "../state/StudioContext";
import { useOnboarding } from "./context";
import { STEPS, goalById, type GoalId } from "./content";
import { stepAt } from "./machine";
import { HearScene } from "./HearScene";
import { LandScene } from "./LandScene";
import { ScoreScene } from "./ScoreScene";
import { GoalStep } from "./steps";
import { planSampleRemovalForCanvas, removeSampleRecords, sampleRecordsIn } from "./sampleCleanup";
import {
  SAMPLE_OUTCOME_ID,
  SAMPLE_OUTCOMES,
  sampleRecordsForTour,
} from "../lib/sampleLoop";
import { focusableWithin } from "../lib/useFocusTrap";
import "./onboarding.css";

const DEFAULT_SAMPLE_OUTCOME = SAMPLE_OUTCOMES.find(
  (outcome) => outcome.id === SAMPLE_OUTCOME_ID,
);

/**
 * The tour, as a shell around three scenes that do the work rather than
 * describe it. The shell owns the dialog, the focus trap, Escape, the scene
 * dots, and the two skip controls; each scene owns its own interaction and
 * needs no network, no model, and no credential.
 */
export function FirstRunWizard() {
  const { enabled, open, state, chooseGoal, advance, skipStep, back, complete, skip } =
    useOnboarding();
  const { openPanel, openSetup, closeSetup, sendMessage, canvasState, deleteEvidence, deleteJob, deleteOutcome, deleteStep } =
    useStudio();

  const panelRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const leadId = useId();
  const [busyExit, setBusyExit] = useState(false);
  const [ratings, setRatings] = useState(() => ({
    importance: DEFAULT_SAMPLE_OUTCOME?.importance ?? 9,
    satisfaction: DEFAULT_SAMPLE_OUTCOME?.satisfaction ?? 3,
  }));

  const stepIndex = state.step;
  const stepId = stepAt(stepIndex);
  const step = STEPS[stepIndex];
  const activeGoal = goalById(state.goal);

  // Remember where focus came from, and give it back when the dialog closes.
  useEffect(() => {
    if (!open) {
      return;
    }
    const active = document.activeElement;
    openerRef.current = active instanceof HTMLElement ? active : null;
    return () => {
      openerRef.current?.focus();
    };
  }, [open]);

  // The page behind the dialog stays where it was; it just stops scrolling.
  useEffect(() => {
    if (!open) {
      return;
    }
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open]);

  // Escape is a document-level escape hatch, not a detail of the panel.
  useEffect(() => {
    if (!open) {
      return;
    }
    function onWindowKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        skip();
      }
    }
    window.addEventListener("keydown", onWindowKeyDown);
    return () => window.removeEventListener("keydown", onWindowKeyDown);
  }, [open, skip]);

  // Each scene announces itself by moving focus to its heading.
  useEffect(() => {
    if (open) {
      headingRef.current?.focus();
    }
  }, [open, stepIndex]);

  const onKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab" || !panelRef.current) {
      return;
    }
    const nodes = focusableWithin(panelRef.current);
    if (nodes.length === 0) {
      event.preventDefault();
      panelRef.current.focus();
      return;
    }
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    const active = document.activeElement;
    const inside = active instanceof HTMLElement && nodes.includes(active);

    // The scene heading holds the initial focus; a Tab from there must not
    // escape the dialog either.
    if (!inside) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
      return;
    }
    if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }, []);

  /** Send the person into the work they chose in the starting-point scene. */
  function enterGoalDestination() {
    if (!activeGoal) {
      openPanel("landscape");
      return;
    }
    if (activeGoal.destination.kind === "setup") {
      openSetup();
    } else if (activeGoal.destination.kind === "chat") {
      // Some starting points are a conversation, not a view: close the setup
      // questions so the chosen thread has the stage.
      closeSetup();
      void sendMessage(activeGoal.destination.prompt);
    } else {
      openPanel(activeGoal.destination.panel);
    }
  }

  /**
   * "Start with my own" leaves the sample behind. Only the records the tour
   * created are removed; a job a person made is never in the plan.
   */
  async function startOwn() {
    if (busyExit) {
      return;
    }
    setBusyExit(true);
    try {
      const records = planSampleRemovalForCanvas(
        canvasState.data,
        sampleRecordsForTour(),
        sampleRecordsIn(canvasState.data),
      );
      if (records.length) {
        await removeSampleRecords(records, {
          deleteEvidence,
          deleteOutcome,
          deleteStep,
          deleteJob,
        });
      }
    } catch {
      // The tour still ends; a failed cleanup must not trap the person.
    } finally {
      setBusyExit(false);
    }
    complete();
    enterGoalDestination();
  }

  /** "Keep the sample to poke at" leaves the marked sample in place. */
  function keepSample() {
    complete();
    openPanel("landscape");
  }

  if (!enabled || !open) {
    return null;
  }

  return (
    <div className="wizard-backdrop">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={leadId}
        className="wizard-panel"
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <header className="wizard-head">
          <span className="wizard-wordmark">{step.label}</span>
          <span className="wizard-count">
            {stepIndex + 1} / {STEPS.length}
          </span>
        </header>

        <ol className="wizard-progress" aria-hidden="true">
          {STEPS.map((entry, index) => (
            <li
              key={entry.id}
              className={
                index < stepIndex
                  ? "wizard-progress__item is-done"
                  : index === stepIndex
                    ? "wizard-progress__item is-current"
                    : "wizard-progress__item"
              }
            />
          ))}
        </ol>

        <p className="sr-only">
          Scene {stepIndex + 1} of {STEPS.length}: {step.label}
        </p>

        <div className="wizard-body" key={stepId}>
          <h2 className="wizard-title" id={titleId} ref={headingRef} tabIndex={-1}>
            {step.title}
          </h2>
          <p className="wizard-lead" id={leadId}>
            {step.lead}
          </p>

          {stepId === "hear" ? <HearScene /> : null}
          {stepId === "goal" ? (
            <GoalStep goal={state.goal} onSelect={(goal: GoalId) => chooseGoal(goal)} />
          ) : null}
          {stepId === "score" ? (
            <ScoreScene
              importance={ratings.importance}
              satisfaction={ratings.satisfaction}
              onChange={setRatings}
            />
          ) : null}
          {stepId === "land" ? (
            <LandScene
              importance={ratings.importance}
              satisfaction={ratings.satisfaction}
            />
          ) : null}
        </div>

        <footer className="wizard-footer">
          <div className="wizard-footer__skips">
            <button type="button" className="wizard-text-button" onClick={skip}>
              Skip the tour
            </button>
            {stepId !== "land" ? (
              <button type="button" className="wizard-text-button" onClick={skipStep}>
                Skip this scene
              </button>
            ) : null}
          </div>
          <div className="wizard-footer__actions">
            {stepIndex > 0 && stepId !== "land" ? (
              <button type="button" className="button button--ghost" onClick={back}>
                Back
              </button>
            ) : null}

            {stepId === "land" ? (
              <>
                <button
                  type="button"
                  className="button button--ghost"
                  onClick={keepSample}
                  disabled={busyExit}
                >
                  See the full landscape
                </button>
                <button
                  type="button"
                  className="button wizard-button--primary"
                  onClick={() => void startOwn()}
                  disabled={busyExit}
                >
                  Start with my own
                </button>
              </>
            ) : (
              <button
                type="button"
                className="button wizard-button--primary"
                onClick={advance}
                disabled={stepId === "goal" && state.goal === null}
              >
                Continue
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}
