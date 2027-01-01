import { apiUrl } from "../bridge/desktopBridge";
import { newId, nowIso } from "./id";
import type { CanvasData, ChangelogData, Evidence, Job, Observation, Outcome, Step } from "../types";
import type { LocalStore, OutboxEntity, OutboxKind, OutboxRecord } from "./store/types";
import { authHeaders } from "../api/studioApi";
import { assertWorkspaceSnapshotShape, type WorkspaceSnapshot } from "./store/types";
import { openLocalStore } from "./store/openStore";
import { replayCaptures, type CaptureSend } from "./capture";
import { LocalDataService } from "./data/localDataService";
import { ReceiptService } from "./data/receiptService";
import { LocalSignalService } from "./data/localSignalService";
import { LocalAlternativesService } from "./data/localAlternativesService";
import { LocalMemoryService } from "./memory/localMemoryService";
import { ChatOrchestrator } from "./chat/orchestrator";
import { CapabilityRegistry, capabilityRegistry } from "./capabilities/registry";
import { BffError } from "./errors";
import { storageFacts } from "./storageFacts";
import { hasSyncTarget } from "../api/dataPort";

/** One queued write, as the caller describes it before the store assigns an id. */
interface QueuedWriteInput {
  id?: string;
  kind: OutboxKind;
  entity: OutboxEntity;
  local_id: string | null;
  payload: unknown;
}

export class StudioBff {
  readonly store: LocalStore;
  readonly data: LocalDataService;
  readonly receipts: ReceiptService;
  readonly signals: LocalSignalService;
  readonly alternatives: LocalAlternativesService;
  readonly memory: LocalMemoryService;
  readonly chat: ChatOrchestrator;
  readonly capabilities: CapabilityRegistry;

  constructor(store: LocalStore) {
    this.store = store;
    this.data = new LocalDataService(store);
    this.receipts = new ReceiptService(store);
    this.signals = new LocalSignalService(store);
    this.alternatives = new LocalAlternativesService(store);
    this.memory = new LocalMemoryService(store);
    this.chat = new ChatOrchestrator(store, this.data, this.memory);
    this.capabilities = capabilityRegistry;
    // The registry's local rows must describe the store that actually opened,
    // not the one hoped for: a memory fallback is session-only (#519).
    capabilityRegistry.setLocalEngine(store.durable ? "indexeddb" : "memory");
  }

  /** True while a full origin has paused every local write. */
  get storageFull(): boolean {
    return this.store.storageFull;
  }

  /** Called when `storageFull` flips, so a caller can stop offering writes. */
  subscribeStorageFull(listener: () => void): () => void {
    return this.store.subscribeStorageFull(listener);
  }

  async init(): Promise<void> {
    // Forces the store to open eagerly so later calls are not awaiting open.
    await this.store.nextSeq().catch(() => undefined);
    await this.receipts.recoverOnBoot().catch(() => undefined);
  }

  async fetchCanvas(): Promise<CanvasData> {
    return this.data.fetchCanvas();
  }

  /** The queued writes still waiting for the sidecar, oldest first. */
  async listOutbox(): Promise<OutboxRecord[]> {
    return this.store.listOutbox();
  }

  /** Storage facts for the local store. */
  async storageFacts(): Promise<Awaited<ReturnType<typeof storageFacts>>> {
    return storageFacts(this.store);
  }

  private buildOutboxRecord(
    input: QueuedWriteInput,
    dependsOn: string[] = [],
  ): OutboxRecord {
    return {
      id: input.id || newId(),
      kind: input.kind,
      entity: input.entity,
      local_id: input.local_id,
      server_id: null,
      payload: input.payload,
      depends_on: dependsOn,
      state: "pending",
      attempts: 0,
      last_error: null,
      created_at: nowIso(),
      acknowledged_at: null,
    };
  }

  private async pruneDeletedFromOutbox(entity: OutboxEntity, localId: string): Promise<void> {
    const records = await this.store.listOutbox();
    for (const record of records) {
      const directMatch = record.entity === entity && record.local_id === localId;
      const payload = (record.payload ?? {}) as { job_id?: unknown; step_id?: unknown };
      const childOfJob =
        entity === "job" &&
        (record.entity === "step" || record.entity === "outcome" || record.entity === "evidence") &&
        payload.job_id === localId;
      const childOfStep =
        entity === "step" &&
        (record.entity === "outcome" || record.entity === "evidence") &&
        payload.step_id === localId;
      if (directMatch || childOfJob || childOfStep) {
        await this.store.deleteOutbox(record.id);
      }
    }
  }

  private async enqueue(input: QueuedWriteInput): Promise<OutboxRecord | null> {
    // A browser-only session has nowhere to sync, so an outbox row would only
    // read as "pending" forever. Skip it and let the caller report the write as
    // saved on this device. Also drop retained outbox records for any deleted
    // entity so earlier creates cannot restore it.
    if (!hasSyncTarget()) {
      if (input.kind === "delete" && input.local_id) {
        await this.pruneDeletedFromOutbox(input.entity, input.local_id);
      }
      return null;
    }
    const record = this.buildOutboxRecord(input);
    await this.store.enqueueOutbox(record);
    return record;
  }

  /**
   * Apply a write to the local store and queue it for the sidecar. The local
   * record comes back so the caller can show it now; the outbox record is what
   * says the sidecar has not seen it yet.
   */
  async createJob(payload: { name: string; description?: string }): Promise<Job> {
    const job = await this.data.createJob(payload);
    await this.enqueue({
      kind: "create",
      entity: "job",
      local_id: job.id,
      payload: { name: job.name, description: job.description },
    });
    return job;
  }

  async updateJob(
    jobId: string,
    payload: { name?: string; description?: string },
  ): Promise<Job> {
    const job = await this.data.updateJob(jobId, payload);
    await this.enqueue({ kind: "update", entity: "job", local_id: jobId, payload });
    return job;
  }

  async deleteJob(jobId: string): Promise<{ deleted: string }> {
    const result = await this.data.deleteJob(jobId);
    await this.enqueue({ kind: "delete", entity: "job", local_id: jobId, payload: {} });
    return result;
  }

  async addStep(input: { job_id: string; name: string; order: number }): Promise<Step> {
    const step = await this.data.addStep(input);
    await this.enqueue({
      kind: "create",
      entity: "step",
      local_id: step.id ?? null,
      payload: { job_id: input.job_id, name: step.name, order: step.order },
    });
    return step;
  }

  async updateStep(
    stepId: string,
    payload: { name?: string; order?: number },
  ): Promise<Step> {
    const step = await this.data.updateStep(stepId, payload);
    await this.enqueue({ kind: "update", entity: "step", local_id: stepId, payload });
    return step;
  }

  async deleteStep(stepId: string): Promise<{ deleted: string }> {
    const result = await this.data.deleteStep(stepId);
    await this.enqueue({ kind: "delete", entity: "step", local_id: stepId, payload: {} });
    return result;
  }

  async addOutcome(input: {
    job_id: string;
    statement: string;
    importance: number | null;
    satisfaction: number | null;
    step_id?: string | null;
    idempotencyKey?: string;
    jobSnapshot?: Job;
    /** The MCP server this capture was made against, so replay can address it. */
    mcp_url?: string;
  }): Promise<Outcome> {
    const outcome = await this.data.addOutcome(input);
    await this.enqueue({
      id: input.idempotencyKey,
      kind: "create",
      entity: "outcome",
      local_id: outcome.id ?? null,
      payload: {
        mcp_url: input.mcp_url ?? "",
        job_id: input.job_id,
        statement: outcome.statement,
        importance: outcome.importance,
        satisfaction: outcome.satisfaction,
        step_id: input.step_id ?? null,
      },
    });
    return outcome;
  }

  async updateOutcome(
    outcomeId: string,
    payload: {
      statement?: string;
      importance?: number | null;
      satisfaction?: number | null;
      note?: string | null;
      importance_n?: number | null;
      satisfaction_n?: number | null;
      score_method?: "estimate" | "survey" | "import";
    },
  ): Promise<Outcome> {
    const outcome = await this.data.updateOutcome(outcomeId, payload);
    await this.enqueue({ kind: "update", entity: "outcome", local_id: outcomeId, payload });
    return outcome;
  }

  async deleteOutcome(outcomeId: string): Promise<{ deleted: string }> {
    const result = await this.data.deleteOutcome(outcomeId);
    await this.enqueue({
      kind: "delete",
      entity: "outcome",
      local_id: outcomeId,
      payload: {},
    });
    return result;
  }

  async addEvidence(input: {
    source_name?: string;
    source_kind?: string;
    item_type?: string;
    name: string;
    content: string;
    url?: string;
    job_id?: string;
    step_id?: string;
    outcome_id?: string;
  }): Promise<Evidence> {
    const record = await this.data.addEvidence(input);
    await this.enqueue({
      kind: "create",
      entity: "evidence",
      local_id: record.id ?? null,
      payload: {
        source_name: input.source_name,
        source_kind: input.source_kind,
        item_type: input.item_type,
        name: record.name,
        content: record.content,
        url: input.url,
        job_id: input.job_id ?? null,
        step_id: input.step_id ?? null,
        outcome_id: input.outcome_id ?? null,
      },
    });
    return record;
  }

  async deleteEvidence(evidenceId: string): Promise<{ deleted: string }> {
    const result = await this.data.deleteEvidence(evidenceId);
    await this.enqueue({
      kind: "delete",
      entity: "evidence",
      local_id: evidenceId,
      payload: {},
    });
    return result;
  }

  async promoteEvidence(
    evidenceId: string,
    payload: {
      target: "job" | "outcome";
      job_id?: string;
      statement?: string;
      name?: string;
      importance?: number;
      satisfaction?: number;
      force?: boolean;
    },
  ): Promise<{ ok: boolean; result: Job | Outcome }> {
    return this.data.promoteEvidence(evidenceId, payload, async (tx, change) => {
      // A browser-only session has nowhere to sync, so skip outbox rows here
      // too just like enqueue() does.
      if (!hasSyncTarget()) {
        return;
      }
      if (change.target === "job") {
        await tx.enqueueOutbox(
          this.buildOutboxRecord({
            kind: "create",
            entity: "job",
            local_id: change.job.id,
            payload: { name: change.job.name, description: change.job.description },
          }),
        );
        return;
      }
      const dependsOn: string[] = [];
      if (change.created) {
        const outcomeRecord = this.buildOutboxRecord({
          kind: "create",
          entity: "outcome",
          local_id: change.outcome.id ?? null,
          payload: {
            job_id: change.outcome.job_id,
            statement: change.outcome.statement,
            importance: change.outcome.importance,
            satisfaction: change.outcome.satisfaction,
            step_id: change.step_id,
          },
        });
        await tx.enqueueOutbox(outcomeRecord);
        dependsOn.push(outcomeRecord.id);
      }
      if (change.evidence_linked) {
        await tx.enqueueOutbox(
          this.buildOutboxRecord(
            {
              kind: "update",
              entity: "evidence",
              local_id: change.evidence_id,
              payload: { outcome_id: change.outcome.id },
            },
            dependsOn,
          ),
        );
      }
    });
  }

  /**
   * Queue a capture made while the sidecar is unreachable, so it survives the
   * dead network and syncs once when it returns. The record is written to the
   * local store and enqueued here; the idempotency key is minted at capture
   * time inside the data service.
   */
  async queueCapture(input: {
    job_id: string;
    statement: string;
    importance: number | null;
    satisfaction: number | null;
    step_id?: string | null;
    idempotencyKey?: string;
    jobSnapshot?: Job;
    /** The MCP server this capture was made against, so replay can address it. */
    mcp_url?: string;
  }): Promise<Outcome> {
    return this.data.queueCapture(input);
  }

  /** The captures still waiting to sync, oldest first. */
  async listQueuedCaptures(): Promise<Outcome[]> {
    return this.data.listQueuedCaptures();
  }

  /** How many captures are waiting, which is what the badge shows. */
  async countQueuedCaptures(): Promise<number> {
    return this.data.countQueuedCaptures();
  }

  /** Mark a capture the sidecar refused, so it is surfaced, not retried forever. */
  async failQueuedCapture(id: string, message: string): Promise<void> {
    return this.data.failQueuedCapture(id, message);
  }

  /** The captures the sidecar refused, kept so the UI can surface them. */
  async listFailedCaptures(): Promise<Outcome[]> {
    return this.data.listFailedCaptures();
  }

  /** Drop a queued capture the person no longer wants. */
  async discardQueuedCapture(id: string): Promise<void> {
    return this.data.discardQueuedCapture(id);
  }

  /**
   * Replay the queued captures through `send`, at most once across the tabs
   * that share the outbox. `send` is the transport, so the BFF never speaks
   * HTTP itself and the caller keeps the `Idempotency-Key`.
   */
  async replayCaptures(send: CaptureSend): Promise<number> {
    return replayCaptures({ store: this.store, send });
  }

  /**
   * The changelog comes from the sidecar's release data. Without it there is
   * nothing honest to show, so return an empty list rather than inventing notes.
   */
  async fetchChangelog(): Promise<ChangelogData> {
    return { releases: [] };
  }

  /** Serialize the whole local workspace (canvas, memory, conversations) to JSON. */
  async exportWorkspace(): Promise<string> {
    const snapshot = await this.store.snapshot();
    return JSON.stringify({ ...snapshot, exported_at: nowIso() }, null, 2);
  }

  /** Replace the whole local workspace with an imported JSON snapshot. */
  async importWorkspace(json: string): Promise<void> {
    let snapshot: WorkspaceSnapshot;
    try {
      snapshot = JSON.parse(json) as WorkspaceSnapshot;
    } catch {
      throw new BffError(
        "validation",
        "The workspace file is not valid JSON.",
        { suggestion: "Export the workspace again and try importing the file unchanged." },
      );
    }
    if (!snapshot || snapshot.version !== 1) {
      throw new BffError(
        "validation",
        `Unsupported workspace version ${snapshot?.version}.`,
        { suggestion: "Export the workspace again and try importing the file unchanged." },
      );
    }
    try {
      assertWorkspaceSnapshotShape(snapshot);
    } catch (err) {
      throw new BffError(
        "validation",
        `The workspace file is not a valid version 1 workspace snapshot: ${
          err instanceof Error
            ? err.message.replace(/^workspace snapshot: /, "")
            : String(err)
        }`,
        { suggestion: "Export the workspace again and try importing the file unchanged." },
      );
    }
    await this.store.restore(snapshot);
  }

  /**
   * One-time import from a reachable sidecar. Only imports when the local store
   * is empty, so an existing local workspace is never overwritten. Returns true
   * when data was imported, false when the local store already had data.
   */
  async importFromSidecar(mcpUrl: string): Promise<boolean> {
    const existing = await this.store.listJobs();
    if (existing.length > 0) {
      return false;
    }

    const canvas = (await fetch(
      apiUrl(`/api/canvas?mcp_url=${encodeURIComponent(mcpUrl)}`),
      { headers: authHeaders() },
    ).then((response) => response.json())) as CanvasData;

    const observationPage = (await fetch(
      apiUrl("/api/memory/observations"),
      { headers: authHeaders() },
    ).then((response) => response.json())) as {
      observations: Observation[];
    };

    const jobIdMap = new Map<string, string>();
    for (const job of canvas.jobs ?? []) {
      const id = job.id;
      const name = job.name;
      if (!id || !name) {
        continue;
      }
      const local = await this.data.createJob({
        name,
        description: job.description ?? "",
      });
      jobIdMap.set(id, local.id);
    }

    const steps = (canvas.steps ?? []).slice().sort(
      (left, right) => (left.order ?? 0) - (right.order ?? 0),
    );
    for (const step of steps) {
      const stepJobId = step.job_id;
      if (!stepJobId) {
        continue;
      }
      const localJobId = jobIdMap.get(stepJobId);
      if (!localJobId) {
        continue;
      }
      await this.data.addStep({
        job_id: localJobId,
        name: step.name ?? "",
        order: step.order ?? 0,
      });
    }

    for (const outcome of canvas.outcomes ?? []) {
      const outcomeJobId = outcome.job_id;
      if (!outcomeJobId) {
        continue;
      }
      const localJobId = jobIdMap.get(outcomeJobId);
      if (!localJobId) {
        continue;
      }
      await this.data.addOutcome({
        job_id: localJobId,
        statement: outcome.statement ?? "",
        importance: outcome.importance ?? 5,
        satisfaction: outcome.satisfaction ?? 5,
      });
    }

    for (const observation of observationPage.observations ?? []) {
      await this.memory.addObservation({
        kind: observation.kind ?? observation.category ?? "other",
        text: observation.text,
        data: observation.data ?? {},
        confidence: observation.confidence ?? 0.5,
        confirmed: observation.status === "confirmed",
        subject_type: observation.subject_type ?? null,
        subject_id: observation.subject_id ?? null,
      });
    }

    return true;
  }
}

let studioBffPromise: Promise<StudioBff> | null = null;

export async function getStudioBff(): Promise<StudioBff> {
  if (!studioBffPromise) {
    studioBffPromise = (async () => {
      const store = await openLocalStore();
      const bff = new StudioBff(store);
      await bff.init();
      return bff;
    })();
  }
  return studioBffPromise;
}

export async function resetStudioBffForTests(): Promise<void> {
  const current = studioBffPromise;
  studioBffPromise = null;
  if (current) {
    try {
      (await current).store.close();
    } catch {
      /* ignore */
    }
  }
}
