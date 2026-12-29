/**
 * The tour's copy and structure live here so the flow can be rewritten without
 * touching a component. Adding a scene is a data edit.
 *
 * The tour rehearses one labelled sample brief from `../lib/sampleLoop`; it does
 * not describe the product. Every scene does a piece of the work on that sample
 * and never stores it.
 */

export type SceneId = "hear" | "score" | "place";

export interface OnboardingScene {
  id: SceneId;
  label: string;
  title: string;
  lead: string;
}

export const SCENES: OnboardingScene[] = [
  {
    id: "hear",
    label: "Hear it",
    title: "Start with one customer's words.",
    lead:
      "A sample brief, not yours: one quote from one call. Pick the sentence that names " +
      "what the customer is trying to do.",
  },
  {
    id: "score",
    label: "Score it",
    title: "Turn the words into a number.",
    lead:
      "Two numbers make an opportunity score. Move them and watch the score, and the " +
      "verdict beside it, change.",
  },
  {
    id: "place",
    label: "Place it",
    title: "Where it lands.",
    lead:
      "The outcome you scored, on the landscape beside two others. Keep the sample " +
      "to poke at, or start your own job.",
  },
];

/**
 * The three paraphrases scene one offers for the sample quote: one names the
 * job, one is the workaround the customer already uses, and one is a solution.
 * Only the job statement is an outcome, so the other two are refused by name.
 */
export type ParaphraseVerdict = "job" | "workaround" | "solution";

export interface SampleParaphrase {
  id: string;
  text: string;
  verdict: ParaphraseVerdict;
  /** Shown when this paraphrase is picked and it is not the job statement. */
  refusal: string;
}

export const SAMPLE_PARAPHRASES: SampleParaphrase[] = [
  {
    id: "workaround",
    text: "Keep a spreadsheet of config keys by hand.",
    verdict: "workaround",
    refusal:
      "That is the workaround the customer already uses. A workaround names what they " +
      "do instead, not what they are trying to do.",
  },
  {
    id: "job",
    text: "Minimize the time it takes to confirm which config keys are live before a deploy.",
    verdict: "job",
    refusal: "",
  },
  {
    id: "solution",
    text: "Ship a dashboard with a live status column for every config key.",
    verdict: "solution",
    refusal:
      "That is a solution: a thing to build. A solution answers the outcome; it is not " +
      "the outcome.",
  },
];
