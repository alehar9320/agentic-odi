import { useState } from "react";

import {
  isResumeDismissed,
  writeDismissedTarget,
  type ResumeTarget,
} from "../../lib/resume";
import { useStudio } from "../../state/StudioContext";

/**
 * One calm card for a person who comes back to a board they were working on.
 *
 * It never explains the whole product, never asks for a decision, and never
 * steals focus: it sits above the composer like the guidance line and closes
 * with one action. The dismissal is per saved target, so a different record
 * can still earn one more card.
 */
export function ResumeCard({ target }: { target: ResumeTarget }) {
  const { focusSubject, openConversation, openPanel, conversationId } =
    useStudio();
  const [dismissed, setDismissed] = useState(() =>
    isResumeDismissed(target.id),
  );

  if (dismissed) {
    return null;
  }

  function dismiss() {
    setDismissed(true);
    writeDismissedTarget(target.id);
  }

  function continueWhereYouLeftOff() {
    if (target.kind === "thread") {
      void openConversation(target.id);
      return;
    }
    focusSubject(target.kind, target.id);
    // With a thread open, focusSubject already routes to the subject in place.
    // Without one, it only records the subject, so open the owning lens here.
    if (!conversationId) {
      openPanel(target.ownerPanel ?? "landscape");
    }
  }

  return (
    <section className="resume-card" aria-label="Pick up where you left off">
      <div className="resume-card__copy">
        <p className="resume-card__eyebrow">Pick up where you left off</p>
        <p className="resume-card__title">{target.title}</p>
        <p className="resume-card__next">{target.nextLine}</p>
      </div>
      <button
        type="button"
        className="resume-card__action"
        onClick={continueWhereYouLeftOff}
      >
        {target.actionLabel}
      </button>
      <button
        type="button"
        className="resume-card__dismiss"
        aria-label="Dismiss this card"
        title="Don't show this again"
        onClick={dismiss}
      >
        ✕
      </button>
    </section>
  );
}
