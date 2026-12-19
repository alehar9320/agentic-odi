import type { IntroAnswers } from "./intro";

/**
 * A published problem a person can explore before they have context of their
 * own. Every entry is copied from YC's Requests for Startups page; the batch
 * and source URL travel with it so the screen can name where it came from.
 */
export interface StarterReference {
  id: string;
  title: string;
  summary: string;
  source_label: string;
  source_url: string;
  batch: string;
  /** The five introduction answers this reference pre-fills, in the person's voice. */
  introAnswers: IntroAnswers;
}

const SOURCE_URL = "https://www.ycombinator.com/rfs";
const BATCH = "Winter 2027";
const SOURCE_LABEL = `YC RFS · ${BATCH}`;

const REFERENCES: StarterReference[] = [
  {
    id: "rfs-fifteen-dollar-expert",
    title: "The $15-an-Hour Expert",
    summary: "AI turns an ordinary worker without credentials into a specialist.",
    source_label: SOURCE_LABEL,
    source_url: SOURCE_URL,
    batch: BATCH,
    introAnswers: {
      role: "I'm exploring a product that backs non-credentialed workers with AI in benefits and claims work.",
      customer: "The claims handler without a credential who is judged on work that used to need a specialist.",
      win: "Resolve the complicated case correctly without escalating it to a credentialed expert.",
      friction: "Every hard case stops at a credential, so it waits days for someone else to look at it.",
      evidence: "Nothing yet — this is a starter reference from YC's Requests for Startups, not my own research.",
    },
  },
  {
    id: "rfs-ai-for-city-hall",
    title: "AI for City Hall",
    summary: "Permits, plan reviews and inspections still run on paper and waiting.",
    source_label: SOURCE_LABEL,
    source_url: SOURCE_URL,
    batch: BATCH,
    introAnswers: {
      role: "I'm exploring software that lets a city run permits and inspections with AI.",
      customer: "The city plan reviewer buried in repetitive checks against the code.",
      win: "Clear the permit backlog without hiring reviewers or missing a code violation.",
      friction: "Drawings are checked by hand against zoning rules, and corrections go back and forth for months.",
      evidence: "Nothing yet — this is a starter reference from YC's Requests for Startups, not my own research.",
    },
  },
  {
    id: "rfs-llms-that-write-well",
    title: "LLMs That Write Well",
    summary: "Models got better at code and worse at prose. A writing-first model is open.",
    source_label: SOURCE_LABEL,
    source_url: SOURCE_URL,
    batch: BATCH,
    introAnswers: {
      role: "I'm exploring a model that people actually like talking to.",
      customer: "The writer who rewrites the model's draft because it sounds robotic.",
      win: "Publish a first draft that keeps their voice without a full rewrite.",
      friction: "Every generation flattens style, so the draft costs more to fix than to write.",
      evidence: "Nothing yet — this is a starter reference from YC's Requests for Startups, not my own research.",
    },
  },
  {
    id: "rfs-robots-made-in-america",
    title: "Robots Made in America",
    summary: "Robot models transfer skills; the bottleneck moved to domestic hardware.",
    source_label: SOURCE_LABEL,
    source_url: SOURCE_URL,
    batch: BATCH,
    introAnswers: {
      role: "I'm exploring the domestic supply chain for robots — magnets, motors, gears, sensors.",
      customer: "The robot builder who cannot source a compliant component at any lead time.",
      win: "Ship a robot that meets the domestic-component threshold without redesigning it.",
      friction: "One imported part with a three-year lead time holds the whole build.",
      evidence: "Nothing yet — this is a starter reference from YC's Requests for Startups, not my own research.",
    },
  },
  {
    id: "rfs-plaid-for-benefits",
    title: "Plaid for Government Benefits",
    summary: "Verify income and residency once, then apply to every program.",
    source_label: SOURCE_LABEL,
    source_url: SOURCE_URL,
    batch: BATCH,
    introAnswers: {
      role: "I'm exploring one verification layer that every benefits program can call.",
      customer: "The applicant rejected over a missing document they already sent to another agency.",
      win: "Get approved for the benefit they qualify for without proving the same facts twice.",
      friction: "Each agency keeps its own portal, and none of them share data.",
      evidence: "Nothing yet — this is a starter reference from YC's Requests for Startups, not my own research.",
    },
  },
  {
    id: "rfs-data-center-supply-chain",
    title: "Data Center Supply Chain",
    summary: "The buildout is stalled by transformers, switchgear and electrical steel.",
    source_label: SOURCE_LABEL,
    source_url: SOURCE_URL,
    batch: BATCH,
    introAnswers: {
      role: "I'm exploring a non-obvious bottleneck in the AI data center buildout.",
      customer: "The data center project lead waiting three years for a large power transformer.",
      win: "Energize the campus on schedule instead of holding the shell empty.",
      friction: "Switchgear and cooling equipment are sold out, and one steel plant serves every transformer core.",
      evidence: "Nothing yet — this is a starter reference from YC's Requests for Startups, not my own research.",
    },
  },
];

/** The three shown first, without asking for more. */
export function featuredStarterReferences(): StarterReference[] {
  return REFERENCES.slice(0, 3);
}

/** The rest, revealed behind "show more". */
export function moreStarterReferences(): StarterReference[] {
  return REFERENCES.slice(3);
}

export function allStarterReferences(): StarterReference[] {
  return [...REFERENCES];
}

export function starterReferenceById(id: string): StarterReference | null {
  return REFERENCES.find((reference) => reference.id === id) ?? null;
}
