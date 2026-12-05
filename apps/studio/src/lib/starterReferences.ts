/**
 * Curated starter references from YC Requests for Startups.
 *
 * These are deterministic, versioned, and never change without a commit.
 * The studio can refresh them with a maintainer script (#1390) but they are
 * not fetched at runtime.
 */

import type { IntroAnswers, IntroQuotes } from "./intro";

export interface StarterReference {
  id: string;
  title: string;
  problem: string;
  sourceLabel: string;
  sourceUrl: string;
  batch: string;
  /** Pre-filled introduction answers for this reference. */
  introAnswers: IntroAnswers;
  /** The full sentences the person would have said (kept as quotes). */
  introQuotes: IntroQuotes;
}

/**
 * The three featured starter references shown by default.
 * Chosen for breadth across YC RFS topics and recognizability.
 */
export function featuredStarterReferences(): StarterReference[] {
  return [
    {
      id: "yc-rfs-ai-agent-observability",
      title: "AI agent observability",
      problem:
        "Teams shipping LLM agents have no shared way to see what the agent did, why it chose that tool, or whether the outcome was correct.",
      sourceLabel: "YC RFS · Winter 2027",
      sourceUrl: "https://www.ycombinator.com/rfs/ai-agent-observability",
      batch: "Winter 2027",
      introAnswers: {
        role:
          "I'm the PM for an AI agent observability platform; the team is six engineers and a designer.",
        customer:
          "The platform engineer on call at 2am when the agent loops or picks the wrong tool.",
        win:
          "Ship an agent that resolves incidents autonomously without waking the team.",
        friction:
          "Today we log raw LLM calls but can't reconstruct the agent's reasoning or link it to the incident it was trying to resolve.",
        evidence:
          "Twelve onboarding calls with platform teams; three angry incidents where the agent made it worse; a spreadsheet of tool-calling patterns.",
      },
      introQuotes: {
        role:
          "I'm the PM for an AI agent observability platform; the team is six engineers and a designer.",
        customer:
          "The platform engineer on call at 2am when the agent loops or picks the wrong tool.",
        win:
          "Ship an agent that resolves incidents autonomously without waking the team.",
        friction:
          "Today we log raw LLM calls but can't reconstruct the agent's reasoning or link it to the incident it was trying to resolve.",
        evidence:
          "Twelve onboarding calls with platform teams; three angry incidents where the agent made it worse; a spreadsheet of tool-calling patterns.",
      },
    },
    {
      id: "yc-rfs-infra-cost-attribution",
      title: "Infrastructure cost attribution",
      problem:
        "Engineering teams can't answer 'which feature costs what' because cloud bills are attributed to accounts, not product decisions.",
      sourceLabel: "YC RFS · Winter 2027",
      sourceUrl: "https://www.ycombinator.com/rfs/infra-cost-attribution",
      batch: "Winter 2027",
      introAnswers: {
        role:
          "I'm the PM for a cloud cost attribution tool; the team is four engineers and a data analyst.",
        customer:
          "The engineering lead who gets asked 'why did the bill double?' and has no per-feature breakdown.",
        win:
          "Give every team a real-time, per-feature cost view so they can optimize before finance asks.",
        friction:
          "Cloud provider tags are inconsistent, shared services (databases, Kafka) are split by heuristics, and the data lives in five different places.",
        evidence:
          "Eight interviews with infra leads; two finance reviews where engineering couldn't explain 40% of spend; a manual spreadsheet the team updates monthly.",
      },
      introQuotes: {
        role:
          "I'm the PM for a cloud cost attribution tool; the team is four engineers and a data analyst.",
        customer:
          "The engineering lead who gets asked 'why did the bill double?' and has no per-feature breakdown.",
        win:
          "Give every team a real-time, per-feature cost view so they can optimize before finance asks.",
        friction:
          "Cloud provider tags are inconsistent, shared services (databases, Kafka) are split by heuristics, and the data lives in five different places.",
        evidence:
          "Eight interviews with infra leads; two finance reviews where engineering couldn't explain 40% of spend; a manual spreadsheet the team updates monthly.",
      },
    },
    {
      id: "yc-rfs-developer-portal-adoption",
      title: "Internal developer portal adoption",
      problem:
        "Platform teams build internal developer portals but service owners don't adopt them because the portal doesn't fit their daily workflow.",
      sourceLabel: "YC RFS · Winter 2027",
      sourceUrl: "https://www.ycombinator.com/rfs/developer-portal-adoption",
      batch: "Winter 2027",
      introAnswers: {
        role:
          "I'm the PM for an internal developer portal; the team is five engineers and a UX researcher.",
        customer:
          "The service owner who needs to spin up a new microservice, set up CI/CD, and configure observability — all before lunch.",
        win:
          "Make the portal the obvious first step for every new service, so adoption is default, not a pitch.",
        friction:
          "The portal is a separate tab; service owners use Terraform, GitHub Actions, and Datadash directly and don't see the portal's value until something breaks.",
        evidence:
          "Ten conversations with service owners; three failed portal rollouts at previous companies; a dashboard showing 12% adoption after six months.",
      },
      introQuotes: {
        role:
          "I'm the PM for an internal developer portal; the team is five engineers and a UX researcher.",
        customer:
          "The service owner who needs to spin up a new microservice, set up CI/CD, and configure observability — all before lunch.",
        win:
          "Make the portal the obvious first step for every new service, so adoption is default, not a pitch.",
        friction:
          "The portal is a separate tab; service owners use Terraform, GitHub Actions, and Datadash directly and don't see the portal's value until something breaks.",
        evidence:
          "Ten conversations with service owners; three failed portal rollouts at previous companies; a dashboard showing 12% adoption after six months.",
      },
    },
  ];
}

/**
 * Three more alternative references shown when the user expands the list.
 */
export function moreStarterReferences(): StarterReference[] {
  return [
    {
      id: "yc-rfs-legacy-migration",
      title: "Legacy migration orchestration",
      problem:
        "Migrating off a legacy monolith takes years because no one knows which downstream systems depend on which data models.",
      sourceLabel: "YC RFS · Winter 2027",
      sourceUrl: "https://www.ycombinator.com/rfs/legacy-migration",
      batch: "Winter 2027",
      introAnswers: {
        role:
          "I'm the PM for a legacy migration orchestration tool; the team is seven engineers.",
        customer:
          "The architect who has to decommission the payments monolith but doesn't know which 47 services still call its private API.",
        win:
          "Cut the migration timeline in half by knowing exactly what depends on what before you start.",
        friction:
          "Dependency graphs are built by hand from code search, logs, and tribal knowledge; they're wrong the day they're finished.",
        evidence:
          "Five migration postmortems; a spreadsheet of 200+ service dependencies maintained by hand; two incidents where a 'safe' change broke a hidden consumer.",
      },
      introQuotes: {
        role:
          "I'm the PM for a legacy migration orchestration tool; the team is seven engineers.",
        customer:
          "The architect who has to decommission the payments monolith but doesn't know which 47 services still call its private API.",
        win:
          "Cut the migration timeline in half by knowing exactly what depends on what before you start.",
        friction:
          "Dependency graphs are built by hand from code search, logs, and tribal knowledge; they're wrong the day they're finished.",
        evidence:
          "Five migration postmortems; a spreadsheet of 200+ service dependencies maintained by hand; two incidents where a 'safe' change broke a hidden consumer.",
      },
    },
    {
      id: "yc-rfs-security-review-automation",
      title: "Security review automation",
      problem:
        "Every PR that touches auth, secrets, or data flow waits days for a manual security review that often finds nothing.",
      sourceLabel: "YC RFS · Winter 2027",
      sourceUrl: "https://www.ycombinator.com/rfs/security-review-automation",
      batch: "Winter 2027",
      introAnswers: {
        role:
          "I'm the PM for a security review automation platform; the team is four engineers and a security researcher.",
        customer:
          "The engineer whose PR adding a new webhook endpoint has been waiting for security review for three days.",
        win:
          "Automate 80% of security reviews so engineers only wait for genuine risks.",
        friction:
          "Security reviews are manual checklists applied by a two-person team; the same patterns (new secret, new external call) are reviewed every time.",
        evidence:
          "Six months of review queue data showing 73% of reviews pass with no findings; interviews with ten engineers who route around the process; a security team of two serving 80 engineers.",
      },
      introQuotes: {
        role:
          "I'm the PM for a security review automation platform; the team is four engineers and a security researcher.",
        customer:
          "The engineer whose PR adding a new webhook endpoint has been waiting for security review for three days.",
        win:
          "Automate 80% of security reviews so engineers only wait for genuine risks.",
        friction:
          "Security reviews are manual checklists applied by a two-person team; the same patterns (new secret, new external call) are reviewed every time.",
        evidence:
          "Six months of review queue data showing 73% of reviews pass with no findings; interviews with ten engineers who route around the process; a security team of two serving 80 engineers.",
      },
    },
    {
      id: "yc-rfs-release-confidence",
      title: "Release confidence scoring",
      problem:
        "Teams ship to production hoping nothing breaks because staging doesn't reflect real traffic patterns and canary metrics are noisy.",
      sourceLabel: "YC RFS · Winter 2027",
      sourceUrl: "https://www.ycombinator.com/rfs/release-confidence",
      batch: "Winter 2027",
      introAnswers: {
        role:
          "I'm the PM for a release confidence scoring tool; the team is five engineers and a data scientist.",
        customer:
          "The release engineer who hits 'promote to prod' on Friday afternoon and hopes the pager doesn't go off.",
        win:
          "Know before you promote whether this release will cause an incident, based on what changed and how similar changes behaved.",
        friction:
          "Staging traffic is synthetic; canary metrics have high variance; the team relies on 'it worked in staging' and luck.",
        evidence:
          "Four post-incident reviews where staging passed but prod failed; a histogram of canary metric variance; interviews with six release engineers who 'just watch the graphs'.",
      },
      introQuotes: {
        role:
          "I'm the PM for a release confidence scoring tool; the team is five engineers and a data scientist.",
        customer:
          "The release engineer who hits 'promote to prod' on Friday afternoon and hopes the pager doesn't go off.",
        win:
          "Know before you promote whether this release will cause an incident, based on what changed and how similar changes behaved.",
        friction:
          "Staging traffic is synthetic; canary metrics have high variance; the team relies on 'it worked in staging' and luck.",
        evidence:
          "Four post-incident reviews where staging passed but prod failed; a histogram of canary metric variance; interviews with six release engineers who 'just watch the graphs'.",
      },
    },
  ];
}

/**
 * All six references combined, in display order.
 */
export function allStarterReferences(): StarterReference[] {
  return [...featuredStarterReferences(), ...moreStarterReferences()];
}

/**
 * Look up a reference by its stable ID.
 */
export function starterReferenceById(id: string): StarterReference | undefined {
  return allStarterReferences().find((ref) => ref.id === id);
}