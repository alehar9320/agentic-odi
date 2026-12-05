/**
 * Starter references: familiar problems from Y Combinator's Requests for
 * Startups, shaped for the Studio's first-run interview.
 *
 * The committed snapshot (`src/data/yc-rfs.snapshot.json`) owns the RFS text;
 * this module only curates which entries to offer and how they map onto the
 * five introduction answers. Nothing here fetches at runtime — a maintainer
 * refreshes the snapshot with `scripts/fetch_yc_rfs.py`.
 *
 * The curated answers are illustrative starting copy, never recorded evidence:
 * a surface that shows them must present them as an example to edit (see
 * #1391), and must not imply the person already ran those interviews.
 */

import snapshot from "../data/yc-rfs.snapshot.json";

import type { IntroAnswers } from "./intro";

export interface StarterReferenceSource {
  /** Short provenance tag, e.g. "YC RFS". */
  label: string;
  /** Absolute source link, anchored at the entry on the RFS page. */
  url: string;
  /** The RFS batch the entry belongs to, e.g. "Winter 2027". */
  batch: string;
  /** The RFS author, as published. */
  author: string;
}

export interface StarterReference {
  /** Deterministic record id. Starter data is always prefixed `REF-`. */
  id: string;
  /** The entry's slug in the snapshot, also its anchor on the RFS page. */
  slug: string;
  title: string;
  /** One line on the problem, so a card is readable without the RFS text. */
  tagline: string;
  /** The three shown first; the rest sit behind "show more". */
  featured: boolean;
  source: StarterReferenceSource;
  /**
   * Illustrative answers that pre-fill the first-run interview. They are example
   * copy to edit, not evidence anyone recorded, so a surface that shows them has
   * to say so; the introduction stores a real answer only once the person edits
   * and accepts one.
   */
  introAnswers: IntroAnswers;
}

interface Curation {
  slug: string;
  tagline: string;
  featured: boolean;
  introAnswers: IntroAnswers;
}

const CURATED: Curation[] = [
  {
    slug: "the-15-an-hour-expert",
    tagline: "AI that turns an ordinary worker into a specialist.",
    featured: true,
    introAnswers: {
      role: "I'm building an AI copilot that lets people without a credential do specialist work.",
      customer: "The benefits and insurance-claims advisor who learned the work on the job, not in a graduate program.",
      win: "Answer a client question that used to need a licensed specialist, in one sitting.",
      friction: "Every answer needs a citation the advisor can defend, and today they redo the same research for each client.",
      evidence: "Twelve call transcripts and a spreadsheet of the questions the team escalated last quarter.",
    },
  },
  {
    slug: "plaid-for-government-benefits",
    tagline: "One verification layer for every government benefit program.",
    featured: true,
    introAnswers: {
      role: "I'm building a verification layer that pulls income, tax, and residency records straight from the source.",
      customer: "The caseworker at a state benefits agency who re-checks the same pay stub by hand at every renewal.",
      win: "Approve the right people in days instead of weeks without letting a forged document through.",
      friction: "Each agency runs its own portal and none share data, so applicants prove the same facts again and again.",
      evidence: "Nine intake interviews with caseworkers and a queue export showing rework on rejected applications.",
    },
  },
  {
    slug: "ai-for-city-hall",
    tagline: "AI that reviews permits and zoning so a house is not delayed for months.",
    featured: true,
    introAnswers: {
      role: "I'm building AI that reviews building permits and zoning applications for city planning departments.",
      customer: "The city plan reviewer who checks drawings against the code, one application at a time.",
      win: "Clear the permit backlog so a house is approved in weeks rather than months.",
      friction: "Reviewers send corrections back and forth by email, and each round costs the applicant another month.",
      evidence: "Eight ride-alongs with reviewers and a sample of forty permit files with their correction letters.",
    },
  },
  {
    slug: "llms-that-write-well",
    tagline: "A writing model that keeps a person's voice instead of flattening it.",
    featured: false,
    introAnswers: {
      role: "I'm building a writing model that keeps a person's voice instead of flattening it into the average.",
      customer: "The marketing lead who publishes weekly and rewrites every draft the model returns.",
      win: "Publish a draft that sounds like the author on the first pass.",
      friction: "Current models sand off style, so the writer spends more time editing than writing.",
      evidence: "Twenty before-and-after drafts and a survey of writers rating the model's output.",
    },
  },
  {
    slug: "ai-for-the-air-gapped-economy",
    tagline: "Frontier AI that runs entirely inside a customer's own building.",
    featured: false,
    introAnswers: {
      role: "I'm building an on-premise deployment of frontier models for customers who cannot send data to an API.",
      customer: "The platform engineer at a defense contractor or hospital who runs everything behind a wall.",
      win: "Bring the same AI capability inside the building without a single byte leaving it.",
      friction: "Every model upgrade is a manual install, and the security review restarts from scratch each time.",
      evidence: "Six discovery calls with IT leads and an architecture diagram of one air-gapped cluster.",
    },
  },
  {
    slug: "own-your-intelligence",
    tagline: "Turn a company's workflows into a model it owns and improves.",
    featured: false,
    introAnswers: {
      role: "I'm building tooling that turns a company's workflows and failures into a model it owns.",
      customer: "The engineering lead at a regulated company that cannot keep renting its intelligence from a lab.",
      win: "Own a specialized model that improves with each production failure instead of waiting on a vendor.",
      friction: "There is a gap between downloading an open model and owning one that actually improves the business.",
      evidence: "Five interviews with ML leads and a list of the evals they wish they had.",
    },
  },
];

function entryFor(slug: string): { title: string; author: string } {
  const item = snapshot.items.find((candidate) => candidate.slug === slug);
  if (!item) {
    throw new Error(
      `Starter reference "${slug}" is missing from yc-rfs.snapshot.json; run scripts/fetch_yc_rfs.py`,
    );
  }
  return item;
}

export const STARTER_REFERENCES: StarterReference[] = CURATED.map((curation) => {
  const item = entryFor(curation.slug);
  return {
    id: `REF-${curation.slug}`,
    slug: curation.slug,
    title: item.title,
    tagline: curation.tagline,
    featured: curation.featured,
    source: {
      label: "YC RFS",
      url: `${snapshot.source_url}#${curation.slug}`,
      batch: snapshot.batch,
      author: item.author,
    },
    introAnswers: curation.introAnswers,
  };
});

export function featuredStarterReferences(): StarterReference[] {
  return STARTER_REFERENCES.filter((reference) => reference.featured);
}

export function moreStarterReferences(): StarterReference[] {
  return STARTER_REFERENCES.filter((reference) => !reference.featured);
}

/** Resolve by record id (`REF-<slug>`) or by the bare slug. */
export function starterReferenceById(id: string): StarterReference | undefined {
  return STARTER_REFERENCES.find(
    (reference) => reference.id === id || reference.slug === id,
  );
}
