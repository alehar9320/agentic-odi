import type {
  Alternative,
  AlternativeLink,
  ExistingSolution,
  OutcomeAlternative,
  OutcomeAlternativeLink,
} from "../../types";
import { LocalAnonymousSession, type AuthSession } from "../auth/session";
import { notFound, validation } from "../errors";
import { newId, nowIso } from "../id";
import type {
  LocalStore,
  OwnedRecord,
  StoredAlternative,
  StoredAlternativeLink,
} from "../store/types";

export const ALTERNATIVE_SOURCE_KINDS = ["manual", "interview", "import", "customer"] as const;

export const ALTERNATIVE_KINDS = [
  "product",
  "service",
  "workaround",
  "manual",
  "nothing",
] as const;

function stripAlternative(record: StoredAlternative): Alternative {
  return {
    id: record.id,
    job_id: record.job_id,
    name: record.name,
    kind: record.kind,
    notes: record.notes,
    source_kind: record.source_kind,
  };
}

function stripLink(record: StoredAlternativeLink): AlternativeLink {
  return {
    outcome_id: record.outcome_id,
    alternative_id: record.alternative_id,
    adequacy: record.adequacy,
    usage_n: record.usage_n,
    note: record.note,
  };
}

/**
 * "What do customers use today?" without the sidecar (#1289).
 *
 * The inventory is customer-supplied, never inferred from a score. The three
 * solution states follow the same rule as `services._solution_state`: only a
 * linked alternative whose kind is not `nothing` records a solution.
 */
export class LocalAlternativesService {
  constructor(
    private readonly store: LocalStore,
    private readonly session: AuthSession = new LocalAnonymousSession(),
  ) {}

  private async owned(): Promise<OwnedRecord> {
    const [workspace_id, actor] = await Promise.all([
      this.session.workspaceId(),
      this.session.actor(),
    ]);
    return { workspace_id, created_by: actor.id, updated_by: actor.id };
  }

  async list(jobId?: string): Promise<Alternative[]> {
    return (await this.store.listAlternatives(jobId)).map(stripAlternative);
  }

  async add(input: {
    job_id: string;
    name: string;
    kind: string;
    notes?: string;
    source_kind?: string;
  }): Promise<Alternative> {
    const job = await this.store.getJob(input.job_id);
    if (!job) {
      throw notFound("Job", input.job_id);
    }
    const name = input.name.trim();
    if (!name) {
      throw validation("Alternative name is required.", "name");
    }
    if (!(ALTERNATIVE_KINDS as readonly string[]).includes(input.kind)) {
      throw validation(
        `kind ${input.kind} is not one of ${ALTERNATIVE_KINDS.join(", ")}`,
        "kind",
      );
    }
    const sourceKind = input.source_kind ?? "manual";
    if (!(ALTERNATIVE_SOURCE_KINDS as readonly string[]).includes(sourceKind)) {
      throw validation(
        `source_kind ${sourceKind} is not one of ${ALTERNATIVE_SOURCE_KINDS.join(", ")}`,
        "source_kind",
      );
    }
    const now = nowIso();
    const record: StoredAlternative = {
      ...(await this.owned()),
      id: newId(),
      job_id: input.job_id,
      name,
      kind: input.kind as StoredAlternative["kind"],
      notes: input.notes?.trim() || null,
      source_kind: sourceKind,
      seq: await this.store.nextSeq(),
      created_at: now,
      updated_at: now,
    };
    await this.store.putAlternative(record);
    return stripAlternative(record);
  }

  async remove(alternativeId: string): Promise<void> {
    if (!(await this.store.getAlternative(alternativeId))) {
      throw notFound("Alternative", alternativeId);
    }
    await this.store.deleteAlternative(alternativeId);
  }

  async link(
    outcomeId: string,
    input: {
      alternative_id: string;
      adequacy: number;
      usage_n?: number | null;
      note?: string;
    },
  ): Promise<AlternativeLink> {
    const outcome = await this.store.getOutcome(outcomeId);
    if (!outcome) {
      throw notFound("Outcome", outcomeId);
    }
    const alternative = await this.store.getAlternative(input.alternative_id);
    if (!alternative) {
      throw notFound("Alternative", input.alternative_id);
    }
    if (outcome.job_id !== alternative.job_id) {
      throw validation(
        "an alternative link must join an outcome and an alternative in the same job",
        "alternative_id",
      );
    }
    if (!Number.isFinite(input.adequacy) || input.adequacy < 1 || input.adequacy > 10) {
      throw validation("adequacy must be between 1 and 10.", "adequacy");
    }
    if (input.usage_n != null && (!Number.isInteger(input.usage_n) || input.usage_n < 1)) {
      throw validation("usage_n must be a positive integer when recorded.", "usage_n");
    }
    const now = nowIso();
    const record: StoredAlternativeLink = {
      ...(await this.owned()),
      outcome_id: outcomeId,
      alternative_id: input.alternative_id,
      adequacy: input.adequacy,
      usage_n: input.usage_n ?? null,
      note: input.note?.trim() || null,
      seq: await this.store.nextSeq(),
      created_at: now,
      updated_at: now,
    };
    await this.store.putAlternativeLink(record);
    return stripLink(record);
  }

  async unlink(outcomeId: string, alternativeId: string): Promise<void> {
    const removed = await this.store.deleteAlternativeLink(outcomeId, alternativeId);
    if (!removed) {
      throw validation(
        `no link between outcome ${outcomeId} and alternative ${alternativeId}`,
        "alternative_id",
      );
    }
  }

  async outcomeAlternatives(outcomeId: string): Promise<OutcomeAlternative[]> {
    const outcome = await this.store.getOutcome(outcomeId);
    if (!outcome) {
      throw notFound("Outcome", outcomeId);
    }
    const links = await this.store.listAlternativeLinks(outcomeId);
    const result: OutcomeAlternative[] = [];
    for (const link of links) {
      const alternative = await this.store.getAlternative(link.alternative_id);
      if (alternative) {
        result.push({ alternative: stripAlternative(alternative), link: stripLink(link) });
      }
    }
    return result;
  }

  async existingSolution(outcomeId: string): Promise<ExistingSolution> {
    const pairs = await this.outcomeAlternatives(outcomeId);
    if (pairs.length === 0) {
      return "no_link_at_all";
    }
    return pairs.some((pair) => pair.alternative.kind !== "nothing")
      ? "yes"
      : "no_linked_nothing";
  }

  async links(jobId: string): Promise<OutcomeAlternativeLink[]> {
    const outcomes = await this.store.listOutcomes(jobId);
    const outcomeIds = new Set(outcomes.map((outcome) => outcome.id));
    const links = await this.store.listAlternativeLinks();
    const result: OutcomeAlternativeLink[] = [];
    for (const link of links) {
      if (!outcomeIds.has(link.outcome_id)) {
        continue;
      }
      const alternative = await this.store.getAlternative(link.alternative_id);
      if (alternative) {
        result.push({
          outcome_id: link.outcome_id,
          alternative: stripAlternative(alternative),
          link: stripLink(link),
        });
      }
    }
    return result;
  }
}
