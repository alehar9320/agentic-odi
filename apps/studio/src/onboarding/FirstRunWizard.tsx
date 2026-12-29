import { useCallback, useEffect, useId, useRef, useState } from "react";

import { useStudio } from "../state/StudioContext";
import { useOnboarding } from "./context";
import { SCENES } from "./content";
import { LAST_SCENE_INDEX, sceneAt } from "./machine";
import { LandScene } from "./LandScene";
import { HearScene } from "./scenes/HearScene";
import { ScoreScene } from "./scenes/ScoreScene";
import { planSampleRemovalForCanvas, removeSampleRecords, sampleRecordsIn } from "./sampleCleanup";
import { sampleRecordsForTour } from "../lib/sampleLoop";
import { focusableWithin } from "../lib/useFocusTrap";
import "./onboarding.css";

export function FirstRunWizard() {
  const { enabled, open, state, advance, skipScene, back, complete, skip } = useOnboarding();
  const { openPanel, canvasState, deleteEvidence, deleteJob, deleteOutcome, deleteStep } =
    useStudio();

  const panelRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const leadId = useId();
  const [busyExit, setBusyExit] = useState(false);

  const sceneIndex = state.scene;
  const sceneId = sceneAt(sceneIndex);
  const scene = SCENES[sceneIndex];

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
  }, [open, sceneIndex]);

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      // A slider keeps the arrow keys; Enter on it moves to the next scene.
      if (event.key === "Enter") {
        const target = event.target;
        if (target instanceof HTMLInputElement && target.type === "range") {
          event.preventDefault();
          advance();
          return;
        }
      }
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
    },
    [advance],
  );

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
    openPanel("landscape");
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
          <span className="wizard-wordmark">{scene.label}</span>
          <span className="badge badge--amber">Sample</span>
        </header>

        <ol className="wizard-progress" aria-hidden="true">
          {SCENES.map((entry, index) => (
            <li
              key={entry.id}
              className={
                index < sceneIndex
                  ? "wizard-progress__item is-done"
                  : index === sceneIndex
                    ? "wizard-progress__item is-current"
                    : "wizard-progress__item"
              }
            />
          ))}
        </ol>

        <p className="sr-only">
          Scene {sceneIndex + 1} of {SCENES.length}: {scene.label}
        </p>

        <div className="wizard-body" key={sceneId}>
          <h2 className="wizard-title" id={titleId} ref={headingRef} tabIndex={-1}>
            {scene.title}
          </h2>
          <p className="wizard-lead" id={leadId}>
            {scene.lead}
          </p>

          {sceneId === "hear" ? <HearScene /> : null}
          {sceneId === "score" ? <ScoreScene /> : null}
          {sceneId === "place" ? <LandScene /> : null}
        </div>

        <footer className="wizard-footer">
          <div className="wizard-footer__skips">
            <button type="button" className="wizard-text-button" onClick={skip}>
              Skip the tour
            </button>
            <button type="button" className="wizard-text-button" onClick={skipScene}>
              Skip this scene
            </button>
          </div>
          <div className="wizard-footer__actions">
            {sceneIndex > 0 ? (
              <button type="button" className="button button--ghost" onClick={back}>
                Back
              </button>
            ) : null}

            {sceneIndex === LAST_SCENE_INDEX ? (
              <>
                <button
                  type="button"
                  className="button button--ghost"
                  onClick={keepSample}
                  disabled={busyExit}
                >
                  Keep the sample to poke at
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
