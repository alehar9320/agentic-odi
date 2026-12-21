/**
 * Starter references: familiar problems a first-run user can borrow.
 *
 * Each entry names one Y Combinator Request for Startups and the problem space
 * it describes. The catalog is a curated snapshot of the public RFS page; it
 * never calls the network at runtime, and its taglines paraphrase the published
 * topic, never a customer quote.
 */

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
}

const SOURCE = {
  label: "YC Requests for Startups",
  url: "https://www.ycombinator.com/rfs",
  batch: "Winter 2027",
} as const;

export const STARTER_REFERENCES: StarterReference[] = [
  {
    id: "REF-yc-rfs-hourly-expert",
    slug: "the-15-an-hour-expert",
    title: "The $15-an-Hour Expert",
    tagline: "Match retired specialists' judgment to teams that need an hour of it.",
    featured: true,
    source: { ...SOURCE, author: "Brad Flora" },
  },
  {
    id: "REF-yc-rfs-plaid-for-benefits",
    slug: "plaid-for-government-benefits",
    title: "Plaid for Government Benefits",
    tagline: "One verified income picture across the benefit programs people rely on.",
    featured: true,
    source: { ...SOURCE, author: "Gustaf Alströmer" },
  },
  {
    id: "REF-yc-rfs-ai-for-city-hall",
    slug: "ai-for-city-hall",
    title: "AI for City Hall",
    tagline: "Give small-city staff a deputy that reads the paperwork for them.",
    featured: true,
    source: { ...SOURCE, author: "Gustaf Alströmer" },
  },
  {
    id: "REF-yc-rfs-llms-that-write-well",
    slug: "llms-that-write-well",
    title: "LLMs That Write Well",
    tagline: "Writing that sounds like a person, not like a model clearing its throat.",
    featured: false,
    source: { ...SOURCE, author: "Jared Friedman" },
  },
  {
    id: "REF-yc-rfs-air-gapped-economy",
    slug: "ai-for-the-air-gapped-economy",
    title: "AI for the Air-Gapped Economy",
    tagline: "Useful intelligence for the factories and clinics that cannot reach the cloud.",
    featured: false,
    source: { ...SOURCE, author: "Brad Flora" },
  },
  {
    id: "REF-yc-rfs-own-your-intelligence",
    slug: "own-your-intelligence",
    title: "Own Your Intelligence",
    tagline: "A model that keeps a person's context on their own machine.",
    featured: false,
    source: { ...SOURCE, author: "Jon Xu" },
  },
];

export function featuredStarterReferences(): StarterReference[] {
  return STARTER_REFERENCES.filter((reference) => reference.featured);
}

export function moreStarterReferences(): StarterReference[] {
  return STARTER_REFERENCES.filter((reference) => !reference.featured);
}

export function starterReferenceById(id: string | null | undefined): StarterReference | null {
  if (!id) {
    return null;
  }
  return STARTER_REFERENCES.find((reference) => reference.id === id) ?? null;
}
