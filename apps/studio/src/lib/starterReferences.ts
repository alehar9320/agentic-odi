/**
 * Starter references: familiar problems a first-run user can borrow.
 *
 * Each entry names one Y Combinator Request for Startups and the problem space
 * it describes, backed by the committed snapshot refreshed via
 * `scripts/fetch_yc_rfs.py` (never fetched at runtime). Each entry also carries
 * pre-filled `introAnswers` so a first-run user can inspect or start quickly,
 * without ever fabricating customer quotes.
 */

import snapshot from "../data/yc-rfs.snapshot.json";
import { MAX_VALUE_LENGTH, type IntroAnswers } from "./intro";

export interface StarterReferenceSource {
  label: string;
  url: string;
  batch: string;
  author: string;
}

export interface StarterReference {
  id: string;
  slug: string;
  title: string;
  /** One line: the problem, in the words a PM would use. */
  tagline: string;
  featured: boolean;
  source: StarterReferenceSource;
  introAnswers: IntroAnswers;
}

interface SnapshotItem {
  slug: string;
  title: string;
  author: string;
  description: string;
}

interface Snapshot {
  source_url: string;
  batch: string;
  fetched_at: string;
  items: SnapshotItem[];
}

const RFS = snapshot as Snapshot;
const SOURCE_LABEL = "YC Requests for Startups";

function entry(slug: string): SnapshotItem {
  const item = RFS.items.find((candidate) => candidate.slug === slug);
  if (!item) {
    throw new Error(`starter reference ${slug} is missing from the YC RFS snapshot`);
  }
  return item;
}

function reference(
  id: string,
  slug: string,
  tagline: string,
  featured: boolean,
  introAnswers: IntroAnswers,
): StarterReference {
  const item = entry(slug);
  for (const [field, value] of Object.entries(introAnswers)) {
    if (!value || value.length > MAX_VALUE_LENGTH) {
      throw new Error(`${slug} intro answer ${field} must be 1-${MAX_VALUE_LENGTH} characters`);
    }
  }
  return {
    id,
    slug,
    title: item.title,
    tagline,
    featured,
    source: {
      label: SOURCE_LABEL,
      url: RFS.source_url,
      batch: RFS.batch,
      author: item.author,
    },
    introAnswers,
  };
}

export const STARTER_REFERENCES: StarterReference[] = [
  reference(
    "REF-yc-rfs-hourly-expert",
    "the-15-an-hour-expert",
    "Turn an ordinary worker into an expert with AI.",
    true,
    {
      role: "I'm building a service that pairs non-credentialed workers with AI to do specialist work.",
      customer: "The newly hired rep who has the people skills but not the credential.",
      win: "Take on work that used to require a specialist, at a fraction of the cost.",
      friction: "Credentials are the bottleneck: hiring is slow and the work backs up in benefits, taxes, and claims.",
      evidence: "A handful of customer conversations and one pilot team already doing expert work without credentials.",
    },
  ),
  reference(
    "REF-yc-rfs-plaid-for-benefits",
    "plaid-for-government-benefits",
    "Verify once and apply everywhere for public benefits.",
    true,
    {
      role: "I'm building the data layer that lets benefit programs verify income and residency once.",
      customer: "The applicant re-proving the same facts at every agency, and the caseworker checking them by hand.",
      win: "Get approved faster without re-submitting the same documents program after program.",
      friction: "Every agency has its own portal, none share data, and fraudsters forge the documents anyway.",
      evidence: "Interviews with two agencies and a prototype that pulls verified records from the source.",
    },
  ),
  reference(
    "REF-yc-rfs-ai-for-city-hall",
    "ai-for-city-hall",
    "Let AI run permits, inspections, and 311 for local government.",
    true,
    {
      role: "I'm building AI that helps city staff process permits and inspections.",
      customer: "The city plan reviewer buried in drawing checks and correction letters.",
      win: "Approve permits in weeks instead of months so projects actually get built.",
      friction: "Every city still checks drawings against code by hand across 19,000 separate governments.",
      evidence: "Notes from five city hall interviews and a review of one permitting backlog.",
    },
  ),
  reference(
    "REF-yc-rfs-llms-that-write-well",
    "llms-that-write-well",
    "Build a model people actually like talking to.",
    false,
    {
      role: "I'm building a writing-first model that keeps a human voice.",
      customer: "The writer or marketer who can hear that every model sounds robotic.",
      win: "Produce prose that reads like a person wrote it, not like a reward-optimized model.",
      friction: "Coding and agentic reward signals flatten voice, and the major labs optimize for code.",
      evidence: "A side-by-side evaluation of current models against 2024 writing samples.",
    },
  ),
  reference(
    "REF-yc-rfs-air-gapped-economy",
    "ai-for-the-air-gapped-economy",
    "Bring frontier AI inside the walls of regulated industries.",
    false,
    {
      role: "I'm building on-prem AI deployment for organizations that cannot use an API.",
      customer: "The security lead at a bank, hospital, or defense contractor holding data behind a wall.",
      win: "Run frontier-quality models inside their own building with no internet connection.",
      friction: "The customer loves the product but procurement stalls on security accreditation and deployment.",
      evidence: "Two on-prem pilots and a security questionnaire from a regulated buyer.",
    },
  ),
  reference(
    "REF-yc-rfs-own-your-intelligence",
    "own-your-intelligence",
    "Help companies own and improve the models they rely on.",
    false,
    {
      role: "I'm building tooling that helps companies own specialized models trained on their own data.",
      customer: "The engineering lead in a regulated company worried about renting frontier intelligence.",
      win: "Own a model that encodes how their business works and improves as the business learns.",
      friction: "There is a wide gap between downloading an open model and turning workflows into evals and training data.",
      evidence: "A working eval pipeline and one company willing to improve an open model on its own data.",
    },
  ),
];

export function featuredStarterReferences(): StarterReference[] {
  return STARTER_REFERENCES.filter((item) => item.featured);
}

export function moreStarterReferences(): StarterReference[] {
  return STARTER_REFERENCES.filter((item) => !item.featured);
}

export function starterReferenceById(id: string | null | undefined): StarterReference | null {
  if (!id) {
    return null;
  }
  return STARTER_REFERENCES.find((item) => item.id === id) ?? null;
}
