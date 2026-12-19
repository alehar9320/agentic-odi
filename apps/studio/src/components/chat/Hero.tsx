import { useMemo } from "react";

import { greetingCandidates } from "../../lib/greeting";
import { SUMMARY_INDEX, saveIntroDraft } from "../../lib/intro";
import { isUnderserved } from "../../lib/odi";
import type { StarterReference } from "../../lib/starterReferences";
import { useStudio } from "../../state/StudioContext";
import { StarterReferencePicker } from "../setup/StarterReferencePicker";

/**
 * The empty state.
 *
 * One still sentence, a quiet aside, and nothing else: secondary navigation
 * lives in LeftDrawer, and starter prompts live below the composer. A person
 * with no brief and no job also gets three published problems to start from.
 */
export function Hero() {
  const { displayName, canvas, llmHealth, brief, openSetup } = useStudio();

  const jobs = canvas?.jobs.length ?? 0;
  const outcomes = canvas?.outcomes.length ?? 0;
  const underserved = (canvas?.outcomes ?? []).filter((outcome) =>
    isUnderserved(outcome.opportunity_score),
  ).length;

  const candidates = useMemo(
    () =>
      greetingCandidates({
        now: new Date(),
        displayName,
        jobCount: jobs,
        outcomeCount: outcomes,
        underservedCount: underserved,
        llmHealthy: llmHealth.healthy,
        productName: brief?.product_name,
        jobStatement: brief?.job_statement,
      }),
    [
      displayName,
      jobs,
      outcomes,
      underserved,
      llmHealth.healthy,
      brief?.product_name,
      brief?.job_statement,
    ],
  );

  // A first run gets one still sentence. Changing the headline while someone is
  // deciding what to say is the opposite of focus.
  const current = candidates[0];

  // The strip is for the blank page only. Once there is a brief or a job, the
  // person is already working, and the strip would be a second invitation.
  const showStarters = !brief && jobs === 0;

  // A chosen reference opens the interview on its summary: the five answers are
  // already there, and the person edits what is wrong before saving.
  const startFromReference = (reference: StarterReference) => {
    saveIntroDraft({
      turn: SUMMARY_INDEX,
      answers: reference.introAnswers,
      quotes: reference.introAnswers,
    });
    openSetup();
  };

  return (
    <div className="hero">
      {brief?.product_name ? <p className="hero__eyebrow">{brief.product_name}</p> : null}
      <h1 className="hero__line">{current?.text ?? "What do you want to win?"}</h1>
      <p className="hero__sub">
        {brief?.target_user
          ? `For ${brief.target_user}. Tell me where they get stuck.`
          : "One sentence is enough. I'll help you test whether it's worth chasing."}
      </p>
      {showStarters ? (
        <StarterReferencePicker
          compact
          onSelect={startFromReference}
          onUseOwn={openSetup}
        />
      ) : null}
    </div>
  );
}
