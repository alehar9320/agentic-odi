import { useMemo } from "react";

import { greetingCandidates } from "../../lib/greeting";
import { isUnderserved } from "../../lib/odi";
import { loadConversationId, loadSession } from "../../lib/session";
import { resolveResumeTarget } from "../../lib/resume";
import { useStudio } from "../../state/StudioContext";
import { useCanvasState } from "../../state/canvas/CanvasContext";
import { ResumeCard } from "./ResumeCard";
import { StarterReferencePicker } from "../setup/StarterReferencePicker";

/**
 * The empty state.
 *
 * One still sentence, a quiet aside, and nothing else: secondary navigation
 * lives in LeftDrawer, and starter prompts live below the composer. A brand-new
 * user also gets three familiar problems to borrow, and loses them the moment
 * they have a brief or any work of their own.
 */
export function Hero() {
  const { displayName, llmHealth, brief, openSetup } = useStudio();
  const { canvas } = useCanvasState();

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
  const showStarters = !brief && jobs === 0;

  const resume = resolveResumeTarget({
    session: loadSession(),
    conversationId: loadConversationId(),
    canvas,
  });

  return (
    <div className="hero">
      {brief?.product_name ? (
        <p className="hero__eyebrow">{brief.product_name}</p>
      ) : null}
      <h1 className="hero__line">
        {current?.text ?? "Find what's worth building."}
      </h1>
      {showStarters ? (
        <div className="hero__starters">
          <p className="hero__starters-lead">
            Or borrow a problem space to start from.
          </p>
          <StarterReferencePicker
            compact
            onSelect={(reference) => openSetup(reference.id)}
            onUseOwn={() => openSetup()}
          />
        </div>
      ) : null}
      {resume ? <ResumeCard key={resume.id} target={resume} /> : null}
    </div>
  );
}
