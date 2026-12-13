import { useMemo } from "react";

import { greetingCandidates } from "../../lib/greeting";
import { isUnderserved } from "../../lib/odi";
import { useStudio } from "../../state/StudioContext";
import { StarterReferencePicker } from "../../onboarding/StarterReferencePicker";

/**
 * The empty state.
 *
 * One still sentence, a quiet aside, and nothing else: secondary navigation
 * lives in LeftDrawer, and starter prompts live below the composer.
 *
 * When there is no brief and no jobs, we also show starter references so a
 * brand-new user can pick a familiar problem in the first five seconds.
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

  // Show starter references only when there's no brief and no jobs
  const showStarterReferences = !brief && jobs === 0;

  return (
    <div className="hero">
      {brief?.product_name ? <p className="hero__eyebrow">{brief.product_name}</p> : null}
      <h1 className="hero__line">{current?.text ?? "What do you want to win?"}</h1>
      <p className="hero__sub">
        {brief?.target_user
          ? `For ${brief.target_user}. Tell me where they get stuck.`
          : "One sentence is enough. I'll help you test whether it's worth chasing."}
      </p>
      {showStarterReferences && (
        <div className="hero__starters">
          <StarterReferencePicker
            mode="compact"
            onSelect={(ref) => {
              openSetup({ starterReference: ref });
            }}
            onStartOwn={() => {
              openSetup();
            }}
          />
        </div>
      )}
    </div>
  );
}
