import { expect, type APIRequestContext } from "@playwright/test";

import { E2E_TOKEN } from "../../playwright.config";

/**
 * Deterministic screen fixtures for the visual harness.
 *
 * Each fixture seeds the sidecar repository through the API so the Studio
 * paints a known canvas. The seeds are written by hand — no model, no
 * randomness — so every run renders the same pixels.
 *
 * The fixtures are exported as plain functions rather than Playwright
 * fixtures because the spec needs to seed *before* the page opens: the
 * canvas is read from the saved copy on boot, and a page that opens first
 * would paint the empty prototype instead.
 */

const AUTH_HEADERS = { Authorization: `Bearer ${E2E_TOKEN}` };

export interface SeedJob {
  name: string;
  description?: string;
  steps?: SeedStep[];
  outcomes?: SeedOutcome[];
  evidence?: SeedEvidence[];
  segments?: SeedSegment[];
}

export interface SeedSegment {
  name: string;
  criterion: string;
  outcome_indices: number[]; // Indices into the outcomes array
}

export interface SeedStep {
  name: string;
  order: number;
  allow_empty_job_map?: boolean;
}

export interface SeedOutcome {
  statement: string;
  importance: number;
  satisfaction: number;
}

export interface SeedEvidence {
  name: string;
  source_name: string;
  source_kind: string;
  content: string;
  url?: string;
  item_type?: "catalog" | "resource" | "tool_result" | "manual" | "note";
}

/**
 * Seed the repository with a single job, its steps, its outcomes, and the
 * evidence records that back them. Returns the job id.
 */
export async function seedCanvas(
  request: APIRequestContext,
  job: SeedJob,
): Promise<string> {
  const created = await request.post("/api/jobs", {
    data: { name: job.name, description: job.description ?? "", mcp_url: "" },
    headers: AUTH_HEADERS,
  });
  expect(created.ok()).toBeTruthy();
  const body = (await created.json()) as { id?: string; result?: { id: string } };
  const jobId = body.id ?? body.result?.id;
  expect(jobId).toBeTruthy();

  for (const step of job.steps ?? []) {
    const stepRes = await request.post("/api/steps", {
      data: {
        mcp_url: "",
        job_id: jobId,
        name: step.name,
        order: step.order,
        allow_empty_job_map: step.allow_empty_job_map ?? false,
      },
      headers: AUTH_HEADERS,
    });
    expect(stepRes.ok()).toBeTruthy();
  }

  const outcomeIds: string[] = [];
  for (const outcome of job.outcomes ?? []) {
    const outcomeRes = await request.post("/api/outcomes", {
      data: { mcp_url: "", job_id: jobId, ...outcome },
      headers: AUTH_HEADERS,
    });
    if (!outcomeRes.ok()) {
      const errorBody = await outcomeRes.json();
      console.error("Outcome creation failed:", JSON.stringify(errorBody, null, 2));
    }
    expect(outcomeRes.ok()).toBeTruthy();
    const outcomeBody = await outcomeRes.json();
    outcomeIds.push(outcomeBody.id);
  }

  // Create segments if specified
  for (const segment of job.segments ?? []) {
    const segmentOutcomeIds = segment.outcome_indices.map((i) => outcomeIds[i]);
    if (segmentOutcomeIds.length === 0) continue;
    const segmentRes = await request.post("/api/segments", {
      data: {
        mcp_url: "",
        job_id: jobId,
        name: segment.name,
        criterion: segment.criterion,
        outcome_ids: segmentOutcomeIds,
        origin: "manual",
      },
      headers: AUTH_HEADERS,
    });
    if (!segmentRes.ok()) {
      const errorBody = await segmentRes.json();
      console.error("Segment creation failed:", JSON.stringify(errorBody, null, 2));
    }
    expect(segmentRes.ok()).toBeTruthy();
  }

  for (const record of job.evidence ?? []) {
    const evidenceRes = await request.post("/api/evidence", {
      data: {
        mcp_url: "",
        source_name: record.source_name,
        source_kind: record.source_kind,
        name: record.name,
        content: record.content,
        url: record.url ?? null,
        item_type: record.item_type ?? "manual",
        job_id: jobId,
      },
      headers: AUTH_HEADERS,
    });
    if (!evidenceRes.ok()) {
      const errorBody = await evidenceRes.json();
      console.error("Evidence creation failed:", JSON.stringify(errorBody, null, 2));
    }
    expect(evidenceRes.ok()).toBeTruthy();
  }

  return jobId as string;
}

/** A canvas with one underserved outcome and the evidence that backs it. */
export const RECORD_JOB: SeedJob = {
  name: "Deploy a service safely",
  description: "Platform engineers",
  steps: [{ name: "Write the runbook", order: 1, allow_empty_job_map: true }],
  outcomes: [
    {
      statement: "Minimize the time to deploy a service when releasing a hotfix",
      importance: 9.2,
      satisfaction: 3.1,
    },
  ],
  evidence: [
    {
      name: "On-call incident report",
      source_name: "Incident log",
      source_kind: "manual",
      content:
        "Three deploys in the last month rolled back because the config was copied by hand.",
      url: "https://example.invalid/incidents/2026-03",
      item_type: "tool_result",
    },
  ],
};

/** A canvas with two jobs, so the rail and the landscape both have rows. */
export const MULTI_JOB: SeedJob = {
  name: "Deploy a service safely",
  description: "Platform engineers",
  steps: [{ name: "Write the runbook", order: 1, allow_empty_job_map: true }],
  outcomes: [
    {
      statement: "Minimize the time to deploy a service when releasing a hotfix",
      importance: 9.2,
      satisfaction: 3.1,
    },
    {
      statement: "Minimize the number of manual config edits when deploying",
      importance: 8.5,
      satisfaction: 2.8,
    },
    {
      statement: "Minimize the time to rollback a failed deploy when it fails",
      importance: 9.0,
      satisfaction: 4.2,
    },
    {
      statement: "Minimize the number of config diffs to review before deploying",
      importance: 7.8,
      satisfaction: 3.5,
    },
    {
      statement: "Minimize the time for on-call to approve a deploy when paged",
      importance: 8.0,
      satisfaction: 2.5,
    },
  ],
  segments: [
    {
      name: "Platform engineers",
      criterion: "Minimize deployment time and manual work",
      outcome_indices: [0, 1],
    },
    {
      name: "On-call engineers",
      criterion: "Minimize rollback time and approval friction",
      outcome_indices: [2, 4],
    },
  ],
  evidence: [
    {
      name: "On-call incident report",
      source_name: "Incident log",
      source_kind: "manual",
      content:
        "Three deploys in the last month rolled back because the config was copied by hand.",
      url: "https://example.invalid/incidents/2026-03",
      item_type: "tool_result",
    },
    {
      name: "Deploy config audit",
      source_name: "Internal audit",
      source_kind: "manual",
      content:
        "Manual config edits were found in 12 of 15 production deploys last quarter.",
      url: "https://example.invalid/audits/2026-q2",
      item_type: "resource",
    },
  ],
};