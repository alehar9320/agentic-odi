import type { CanvasData, StudioBrief } from "../types";
import { buildDecisionBrief } from "./brief";
import { hasScore } from "./odi";
import { isSimulatedCanvas } from "./canvasProvenance";

/** The four beats, in the order the trail renders them. */
export type ProofBeatId = "words" | "outcomes" | "scored" | "brief";

/** One beat of the job's proof trail. Each beat is true only when real,
 * non-sample records back it. */
export interface ProofBeat {
  id: ProofBeatId;
  label: string;
  done: boolean;
}

/** The single next move the trail offers, pointing at the panel that owns it. */
export interface ProofNextMove {
  beat: "words" | "outcomes" | "scored" | "brief";
  label: string;
  panel: "capture" | "jobmap" | "landscape" | "brief";
}

/**
 * The computed proof trail for a job: four beats, the current (first incomplete)
 * beat, a count line, and one next move. Returns `null` when there is no job
 * to attribute progress to, so an empty canvas keeps its single invitation.
 */
export interface ProofTrail {
  jobId: string;
  jobName: string;
  sample: boolean;
  beats: ProofBeat[];
  current: ProofBeat | null;
  countLine: string;
  nextMove: ProofNextMove | null;
}

/** The short beat names, in the order the trail renders them. */
const BEAT_LABELS: Record<"words" | "outcomes" | "scored" | "brief", string> = {
  words: "Customer words",
  outcomes: "Outcomes",
  scored: "Scored",
  brief: "Brief",
};

/** The action that advances each beat, and the panel that opens it. */
const NEXT_MOVES: Record<
  "words" | "outcomes" | "scored" | "brief",
  { label: string; panel: "capture" | "jobmap" | "landscape" | "brief" }
> = {
  words: { label: "Link customer words to an outcome", panel: "capture" },
  outcomes: { label: "Define an outcome for this job", panel: "jobmap" },
  scored: { label: "Score an outcome", panel: "landscape" },
  brief: { label: "Open the decision brief", panel: "brief" },
};

export function proofTrail(input: {
  canvas: CanvasData | null;
  brief: StudioBrief | null;
}): ProofTrail | null {
  const { canvas, brief } = input;
  if (!canvas || canvas.jobs.length === 0) {
    return null;
  }

  const job = canvas.jobs[0];
  const jobId = job.id;
  const jobName = (job.name ?? "").trim() || "Untitled job";
  const sample = isSimulatedCanvas(canvas);

  const jobOutcomes = canvas.outcomes.filter((outcome) => outcome.job_id === jobId);
  const jobOutcomeIds = new Set(
    jobOutcomes.map((outcome) => outcome.id ?? "").filter((id): id is string => id.length > 0),
  );
  const jobEvidence = (canvas.evidence ?? []).filter(
    (record) => record.outcome_id != null && jobOutcomeIds.has(record.outcome_id),
  );

  const briefResult = buildDecisionBrief({ canvas, brief, theses: [], presets: [] });
  const briefDone = briefResult.opportunities.length > 0;

  const beats: ProofBeat[] = sample
    ? (["words", "outcomes", "scored", "brief"] as const).map((id) => ({
        id,
        label: BEAT_LABELS[id],
        done: false,
      }))
    : [
        {
          id: "words",
          label: BEAT_LABELS.words,
          done: jobEvidence.length > 0,
        },
        {
          id: "outcomes",
          label: BEAT_LABELS.outcomes,
          done: jobOutcomes.length > 0,
        },
        {
          id: "scored",
          label: BEAT_LABELS.scored,
          done: jobOutcomes.some((outcome) => hasScore(outcome.opportunity_score)),
        },
        { id: "brief", label: BEAT_LABELS.brief, done: briefDone },
      ];

  const doneCount = beats.filter((beat) => beat.done).length;
  const current = beats.find((beat) => !beat.done) ?? null;

  const countLine = `${doneCount} of 4 beats have records`;

  const nextMove = current
    ? {
        beat: current.id,
        label: scoredNextMoveLabel(current.id, jobOutcomes),
        panel: NEXT_MOVES[current.id].panel,
      }
    : null;

  return {
    jobId,
    jobName,
    sample,
    beats,
    current,
    countLine,
    nextMove,
  };
}

function scoredNextMoveLabel(
  beat: "words" | "outcomes" | "scored" | "brief",
  jobOutcomes: CanvasData["outcomes"],
): string {
  if (beat !== "scored") {
    return NEXT_MOVES[beat].label;
  }
  const unscored = jobOutcomes.filter((outcome) => !hasScore(outcome.opportunity_score)).length;
  if (unscored === 1) {
    return "1 outcome has no score yet — open Where to focus";
  }
  return `${unscored} outcomes have no score yet — open Where to focus`;
}
