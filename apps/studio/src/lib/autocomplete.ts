import type { CanvasData } from "../types";
import { isUnderserved } from "./odi";

export type JourneyStage =
  | "no_job"
  | "no_outcomes"
  | "unscored_outcomes"
  | "needs_evidence"
  | "underserved_ready"
  | "explore";

export type SuggestionSource = "journey" | "odi" | "entity";

export interface JourneyState {
  jobCount: number;
  outcomeCount: number;
  scoredOutcomeCount: number;
  underservedCount: number;
  evidenceCount: number;
  jobNames: string[];
  outcomeStatements: string[];
}

export interface AutocompleteSuggestion {
  fullText: string;
  suffix: string;
  stage: JourneyStage;
  source: SuggestionSource;
}

const STAGE_HINTS: Record<JourneyStage, string> = {
  no_job: "Help me name the job my customers are trying to get done.",
  no_outcomes: "Help me draft desired outcomes for my job in ODI form.",
  unscored_outcomes: "Help me rate the importance and satisfaction of my outcomes.",
  needs_evidence: "I heard something from a customer. Help me capture it as evidence.",
  underserved_ready: "Pressure-test a bet on my most underserved outcome.",
  explore: "Show me where the market is most underserved.",
};

const ODI_OPENERS = [
  "Minimize the time it takes to ",
  "Minimize the likelihood of ",
  "Increase the ability to ",
] as const;

const MAX_ENTITIES = 20;
const MAX_ENTITY_CHARS = 80;

export function buildJourneyState(canvas: CanvasData | null): JourneyState | null {
  if (!canvas) {
    return null;
  }
  const scored = canvas.outcomes.filter((o) => o.opportunity_score != null);
  const underserved = scored.filter((o) => isUnderserved(o.opportunity_score));
  return {
    jobCount: canvas.jobs.length,
    outcomeCount: canvas.outcomes.length,
    scoredOutcomeCount: scored.length,
    underservedCount: underserved.length,
    evidenceCount: canvas.evidence?.length ?? 0,
    jobNames: canvas.jobs
      .map((j) => j.name ?? j.id)
      .filter((name): name is string => Boolean(name)),
    outcomeStatements: canvas.outcomes
      .map((o) => o.statement)
      .filter((stmt): stmt is string => Boolean(stmt)),
  };
}

export function detectJourneyStage(state: JourneyState): JourneyStage {
  if (state.jobCount === 0) {
    return "no_job";
  }
  if (state.outcomeCount === 0) {
    return "no_outcomes";
  }
  if (state.scoredOutcomeCount < state.outcomeCount) {
    return "unscored_outcomes";
  }
  if (state.evidenceCount === 0) {
    return "needs_evidence";
  }
  if (state.underservedCount > 0) {
    return "underserved_ready";
  }
  return "explore";
}

function candidatesFor(
  state: JourneyState,
  stage: JourneyStage,
): Array<[string, SuggestionSource]> {
  const items: Array<[string, SuggestionSource]> = [[STAGE_HINTS[stage], "journey"]];
  if (state.jobCount > 0) {
    for (const opener of ODI_OPENERS) {
      items.push([opener, "odi"]);
    }
  }
  for (const rawJob of state.jobNames.slice(0, MAX_ENTITIES)) {
    const job = rawJob.trim().slice(0, MAX_ENTITY_CHARS);
    if (job) {
      items.push([`Draft desired outcomes for ${job}`, "entity"]);
      items.push([`Map the job steps for ${job}`, "entity"]);
    }
  }
  for (const rawOutcome of state.outcomeStatements.slice(0, MAX_ENTITIES)) {
    const outcome = rawOutcome.trim().slice(0, MAX_ENTITY_CHARS);
    if (outcome) {
      items.push([`Capture customer evidence for: ${outcome}`, "entity"]);
    }
  }
  return items;
}

export function suggestCompletion(
  draft: string,
  state: JourneyState | null,
): AutocompleteSuggestion | null {
  if (!state) {
    return null;
  }
  if (draft.includes("\n") || draft.startsWith("/")) {
    return null;
  }

  const stage = detectJourneyStage(state);
  if (draft === "") {
    const hint = STAGE_HINTS[stage];
    return {
      fullText: hint,
      suffix: hint,
      stage,
      source: "journey",
    };
  }

  if (draft.length < 2) {
    return null;
  }

  const lowered = draft.toLowerCase();
  for (const [candidate, source] of candidatesFor(state, stage)) {
    if (candidate.length > draft.length && candidate.toLowerCase().startsWith(lowered)) {
      const suffix = candidate.slice(draft.length);
      return {
        fullText: draft + suffix,
        suffix,
        stage,
        source,
      };
    }
  }
  return null;
}
