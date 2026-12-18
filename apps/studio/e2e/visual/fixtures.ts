import { expect, type APIRequestContext } from "@playwright/test";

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
  outcome_statements: string[];
}

export interface SeedStep {
  name: string;
  order: number;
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
 *
 * Outcomes must be created before steps because the service validates that
 * at least one outcome exists before allowing steps to be added (unless
 * allow_empty_job_map=true). The order here is: job -> outcomes -> steps -> evidence.
 */
export async function seedCanvas(
  request: APIRequestContext,
  job: SeedJob,
): Promise<string> {
  const created = await request.post("/api/jobs", {
    data: { name: job.name, description: job.description ?? "", mcp_url: "" },
  });
  const jobErrorBody = await created.text();
  expect(created.ok(), `POST /api/jobs -> ${created.status()}: ${jobErrorBody}`).toBeTruthy();
  const body = (await created.json()) as { id?: string; result?: { id: string } };
  const jobId = body.id ?? body.result?.id;
  expect(jobId).toBeTruthy();

  // Outcomes first — the service requires at least one outcome before steps
  const outcomeIds: string[] = [];
  for (const outcome of job.outcomes ?? []) {
    const outcomeRes = await request.post("/api/outcomes", {
      data: { mcp_url: "", job_id: jobId, ...outcome },
    });
    const outcomeText = await outcomeRes.text();
    let outcomeBody: { id?: string } = {};
    try {
      outcomeBody = JSON.parse(outcomeText);
    } catch {
      // not JSON; fine for error reporting
    }
    expect(outcomeRes.ok(), `POST /api/outcomes -> ${outcomeRes.status()}: ${outcomeText}`).toBeTruthy();
    if (outcomeBody.id) outcomeIds.push(outcomeBody.id);
  }

  for (const step of job.steps ?? []) {
    const stepRes = await request.post("/api/steps", {
      data: {
        mcp_url: "",
        job_id: jobId,
        name: step.name,
        order: step.order,
        allow_empty_job_map: false,
      },
    });
    const stepErrorBody = await stepRes.text();
    expect(stepRes.ok(), `POST /api/steps -> ${stepRes.status()}: ${stepErrorBody}`).toBeTruthy();
  }

  // Seed segments if any were provided. Segments reference outcomes by id,
  // which we captured while creating them.
  for (const segment of job.segments ?? []) {
    // Match outcome statements to the ids we captured.
    const segmentOutcomeIds = outcomeIds.filter((id, idx) => {
      const stmt = job.outcomes?.[idx]?.statement;
      return stmt ? segment.outcome_statements.includes(stmt) : false;
    });
    if (segmentOutcomeIds.length === 0) continue;
    const segmentRes = await request.post("/api/segments", {
      data: {
        mcp_url: "",
        job_id: jobId,
        name: segment.name,
        criterion: segment.criterion,
        outcome_ids: segmentOutcomeIds,
      },
    });
    const segmentErrorBody = await segmentRes.text();
    expect(segmentRes.ok(), `POST /api/segments -> ${segmentRes.status()}: ${segmentErrorBody}`).toBeTruthy();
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
    });
    const evidenceErrorBody = await evidenceRes.text();
    expect(evidenceRes.ok(), `POST /api/evidence -> ${evidenceRes.status()}: ${evidenceErrorBody}`).toBeTruthy();
  }

  return jobId as string;
}

/** A canvas with one underserved outcome and the evidence that backs it. */
export const RECORD_JOB: SeedJob = {
  name: "Deploy a service safely",
  description: "Platform engineers",
  steps: [{ name: "Write the runbook", order: 1 }],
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
  steps: [{ name: "Write the runbook", order: 1 }],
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

/**
 * A richer canvas for the visual harness — multiple jobs, steps across all 8
 * phases, several outcomes with mixed opportunity scores, and a handful of
 * evidence records. This fixture exercises the Job Map, Segments, and Evidence
 * views with enough data to produce meaningful screenshots.
 */
export const VISUAL_HARNESS_JOB: SeedJob = {
  name: "Deploy a service safely",
  description: "Platform engineers",
  steps: [
    { name: "Define the release criteria", order: 1 },
    { name: "Locate the affected configs", order: 2 },
    { name: "Prepare the rollback plan", order: 3 },
    { name: "Confirm with on-call", order: 4 },
    { name: "Execute the deploy", order: 5 },
    { name: "Monitor error rates", order: 6 },
    { name: "Modify config if needed", order: 7 },
    { name: "Conclude and document", order: 8 },
  ],
  outcomes: [
    {
      statement: "Minimize the time in minutes to deploy a service when releasing a hotfix",
      importance: 9.2,
      satisfaction: 3.1,
    },
    {
      statement: "Minimize the number of rollbacks when config drift occurs",
      importance: 8.8,
      satisfaction: 4.2,
    },
    {
      statement: "Minimize the time in minutes to detect a failed deploy while monitoring",
      importance: 8.5,
      satisfaction: 6.0,
    },
    {
      statement: "Minimize the number of steps to roll back a bad deploy after detection",
      importance: 7.9,
      satisfaction: 7.2,
    },
    {
      statement: "Minimize the percentage of deploys to the wrong environment if config is not verified",
      importance: 9.5,
      satisfaction: 8.8,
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
      name: "Deploy dashboard screenshot",
      source_name: "CI/CD dashboard",
      source_kind: "catalog",
      content:
        "Deploy #4421 failed at 14:23 UTC — config mismatch between staging and prod.",
      url: "https://example.invalid/deploys/4421",
      item_type: "resource",
    },
    {
      name: "Rollback runbook excerpt",
      source_name: "Internal wiki",
      source_kind: "manual",
      content:
        "Step 3: Verify the rollback target matches the last known good commit.",
      url: "https://example.invalid/wiki/rollback",
      item_type: "note",
    },
    {
      name: "Customer support ticket",
      source_name: "Zendesk",
      source_kind: "tool_result",
      content:
        "Customer reports 500 errors after v2.3.1 deploy — traced to missing feature flag.",
      url: "https://example.invalid/tickets/8847",
      item_type: "catalog",
    },
    {
      name: "Post-mortem notes",
      source_name: "Team retrospective",
      source_kind: "manual",
      content:
        "Action item: automate config diff check in CI before deploy stage.",
      item_type: "note",
    },
  ],
  segments: [
    {
      name: "Platform teams shipping hotfixes",
      criterion: "Owns deploy pipelines and rollback plans",
      outcome_statements: [
        "Minimize the time in minutes to deploy a service when releasing a hotfix",
        "Minimize the number of rollbacks when config drift occurs",
      ],
    },
    {
      name: "Reliability engineers reducing failed deploys",
      criterion: "Owns monitoring and incident response",
      outcome_statements: [
        "Minimize the time in minutes to detect a failed deploy while monitoring",
        "Minimize the number of steps to roll back a bad deploy after detection",
      ],
    },
  ],
};