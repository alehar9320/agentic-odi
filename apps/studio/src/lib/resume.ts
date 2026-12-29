import type { CanvasData, Evidence, Job, Outcome, Step } from "../types";
import { isStarterRecordId } from "../onboarding/sampleCleanup";
import { JOB_STAGES } from "../domain/jobStages";
import { hasScore } from "./odi";
import type { StudioSession } from "./session";

/**
 * The returning-session "continue" save point.
 *
 * A person who comes back after a break still has work on the board, but the
 * hero leads with the first-run anchor. This module answers one question: is
 * there a place this person was, and what is the next honest step from there?
 *
 * The rules are pure so they can be reasoned about without React; the only
 * browser touch is the dismissal set, which fails soft like the onboarding
 * storage it mirrors.
 */

export type ResumeKind = "outcome" | "job" | "thread";
export type ResumePanel = "landscape" | "jobmap" | null;

export interface ResumeTarget {
  kind: ResumeKind;
  id: string;
  title: string;
  /** The label for the one primary action; never invents a record. */
  actionLabel: string;
  ownerPanel: ResumePanel;
  nextLine: string;
}

export interface ResumeInput {
  session: StudioSession | null;
  conversationId: string | null;
  canvas: CanvasData | null;
}

const DISMISSED_KEY = "studio.resume.dismissed";
const MAX_STORED_TARGETS = 5;

function cleanText(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) {
    return null;
  }
  return trimmed.replace(/\s+/g, " ");
}

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five"] as const;

function countWord(count: number): string {
  const word = NUMBER_WORDS[count] ?? String(count);
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${countWord(count)} ${count === 1 ? one : many}`;
}

function verb(count: number, is: string, are: string): string {
  return count === 1 ? is : are;
}

function hasWords(evidence: Evidence): boolean {
  return Boolean(evidence.content?.trim() || evidence.name?.trim());
}

function ownRecords<T extends { id?: string }>(
  items: readonly T[] | undefined,
): Array<T & { id: string }> {
  return (items ?? [])
    .filter((item): item is T & { id: string } => Boolean(item.id))
    .filter((item) => !isStarterRecordId(item.id));
}

function isJobMapComplete(jobId: string, steps: readonly Step[]): boolean {
  const stages = new Set(
    steps
      .filter((step) => step.job_id === jobId && step.stage != null)
      .map((step) => step.stage as string),
  );
  return JOB_STAGES.every((stage) => stages.has(stage.id));
}

/**
 * The one sentence that says what is next. Counts come from the records that
 * exist; a missing score is never a zero, and an empty board never claims a
 * map is finished.
 */
function nextLineFor(
  outcomes: readonly Outcome[],
  evidence: readonly Evidence[],
  jobMapComplete: boolean,
): string {
  if (outcomes.length === 0) {
    return "This job has no outcomes yet. Start with one.";
  }
  if (jobMapComplete) {
    return "All eight phases are mapped — the brief is next.";
  }

  const scored = outcomes.filter((outcome) =>
    hasScore(outcome.opportunity_score),
  );
  const unscored = outcomes.filter(
    (outcome) => !hasScore(outcome.opportunity_score),
  );
  const withWords = new Set(
    evidence
      .filter(hasWords)
      .map((item) => item.outcome_id)
      .filter((id): id is string => Boolean(id)),
  );
  const scoredWithoutWords = scored.filter(
    (outcome) => !outcome.id || !withWords.has(outcome.id),
  );

  if (unscored.length > 0) {
    return `${plural(unscored.length, "outcome")} ${verb(unscored.length, "is", "are")} saved but not scored yet.`;
  }
  if (scoredWithoutWords.length > 0) {
    return `${plural(scoredWithoutWords.length, "outcome")} ${verb(scoredWithoutWords.length, "has", "have")} a score and no customer words behind it.`;
  }
  if (scored.length > 0) {
    return `${plural(scored.length, "outcome")} scored. Nothing is waiting.`;
  }
  return "Nothing is waiting.";
}

function describeOutcome(
  outcome: Outcome & { id: string },
  job: Job | null,
  outcomes: readonly Outcome[],
  evidence: readonly Evidence[],
  steps: readonly Step[],
): ResumeTarget {
  const scope = job
    ? outcomes.filter((item) => item.job_id === job.id)
    : [outcome];
  const scopeEvidence = evidence.filter((item) =>
    scope.some((candidate) => candidate.id && candidate.id === item.outcome_id),
  );
  const title =
    cleanText(outcome.statement) ?? cleanText(job?.name) ?? "Untitled outcome";
  const jobName = cleanText(job?.name);
  return {
    kind: "outcome",
    id: outcome.id,
    title,
    actionLabel: `Continue — ${jobName ?? title}`,
    ownerPanel: "landscape",
    nextLine: nextLineFor(
      scope,
      scopeEvidence,
      job ? isJobMapComplete(job.id, steps) : false,
    ),
  };
}

function describeJob(
  job: Job,
  outcomes: readonly Outcome[],
  evidence: readonly Evidence[],
  steps: readonly Step[],
): ResumeTarget {
  const jobOutcomes = outcomes.filter((item) => item.job_id === job.id);
  const jobEvidence = evidence.filter((item) =>
    jobOutcomes.some(
      (candidate) => candidate.id && candidate.id === item.outcome_id,
    ),
  );
  const title = cleanText(job.name) ?? "Untitled job";
  return {
    kind: "job",
    id: job.id as string,
    title,
    actionLabel: `Continue — ${title}`,
    ownerPanel: "jobmap",
    nextLine: nextLineFor(
      jobOutcomes,
      jobEvidence,
      isJobMapComplete(job.id, steps),
    ),
  };
}

function threadTarget(conversationId: string): ResumeTarget {
  return {
    kind: "thread",
    id: conversationId,
    title: "Your last conversation",
    actionLabel: "Continue conversation",
    ownerPanel: null,
    nextLine: "Continue the conversation where you left it.",
  };
}

/**
 * Resolve the one saved place worth resuming, or null when there is nothing
 * honest to offer. A sample-only canvas, an empty canvas, and a deleted saved
 * subject with no fallback job all resolve to null.
 */
export function resolveResumeTarget(input: ResumeInput): ResumeTarget | null {
  const canvas = input.canvas;
  if (!canvas) {
    return null;
  }

  const jobs = ownRecords(canvas.jobs);
  const outcomes = ownRecords(canvas.outcomes);
  const evidence = ownRecords(canvas.evidence);
  if (jobs.length === 0 && outcomes.length === 0) {
    return null;
  }

  const savedOutcome = outcomes.find(
    (item) => item.id === input.session?.outcome_id,
  );
  if (savedOutcome) {
    const job = jobs.find((item) => item.id === savedOutcome.job_id) ?? null;
    return describeOutcome(
      savedOutcome,
      job,
      outcomes,
      evidence,
      canvas.steps ?? [],
    );
  }

  const savedJob = jobs.find((item) => item.id === input.session?.job_id);
  if (savedJob) {
    return describeJob(savedJob, outcomes, evidence, canvas.steps ?? []);
  }

  if (input.conversationId) {
    return threadTarget(input.conversationId);
  }
  return null;
}

export function readDismissedTargets(
  storage: Pick<Storage, "getItem"> | null = typeof window === "undefined"
    ? null
    : window.localStorage,
): string[] {
  if (!storage) {
    return [];
  }
  try {
    const raw = storage.getItem(DISMISSED_KEY);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return [
      ...new Set(
        parsed.filter(
          (value): value is string => typeof value === "string" && value !== "",
        ),
      ),
    ].slice(0, MAX_STORED_TARGETS);
  } catch {
    return [];
  }
}

export function writeDismissedTarget(
  id: string,
  storage: Pick<Storage, "getItem" | "setItem"> | null = typeof window ===
  "undefined"
    ? null
    : window.localStorage,
): void {
  if (!storage) {
    return;
  }
  try {
    const next = [...new Set([id, ...readDismissedTargets(storage)])].slice(
      0,
      MAX_STORED_TARGETS,
    );
    storage.setItem(DISMISSED_KEY, JSON.stringify(next));
  } catch {
    // Storage denied or full: the card is dismissed for this session only.
  }
}

export function isResumeDismissed(
  id: string,
  storage: Pick<Storage, "getItem"> | null = typeof window === "undefined"
    ? null
    : window.localStorage,
): boolean {
  return readDismissedTargets(storage).includes(id);
}
