import { useMemo } from "react";

import { greetingCandidates } from "../../lib/greeting";
import { isUnderserved } from "../../lib/odi";
import { loadConversationId, loadSession } from "../../lib/session";
import { resolveResumeTarget } from "../../lib/resume";
import { useStudio } from "../../state/StudioContext";
import { useCanvasState } from "../../state/canvas/CanvasContext";
import { ResumeCard } from "./ResumeCard";

/**
 * The empty state.
 *
 * One still sentence and nothing else: secondary navigation lives in
 * LeftDrawer, starter prompts live below the composer, and the problem-space
 * picker lives in the intro conversation behind "Browse problem spaces".
 */
export function Hero() {
  const { displayName, llmHealth, brief } = useStudio();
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

  const resume = resolveResumeTarget({
    session: loadSession(),
    conversationId: loadConversationId(),
    canvas,
  });

  return (
    <div className="hero">
      {brief?.product_name ? <p className="hero__eyebrow">{brief.product_name}</p> : null}
      <h1 className="hero__line">{current?.text ?? "Find what's worth building."}</h1>
      {resume ? <ResumeCard key={resume.id} target={resume} /> : null}
    </div>
  );
}
