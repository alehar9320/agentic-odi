import type { Signal, SignalKind, SignalSeverity, SignalSubjectKind } from "../../types";
import { isUnderserved } from "../../lib/odi";
import { notFound } from "../errors";
import { newId, nowIso } from "../id";
import type { LocalStore, StoredSignal } from "../store/types";

/**
 * Did the opportunity score enter or leave the underserved bucket?
 *
 * Mirrors `_opportunity_crossing` in
 * `packages/core/src/agentic_odi_core/services.py`: the line is
 * `isUnderserved`'s, not a second threshold. Entering is urgent (a real unserved
 * opportunity just surfaced); leaving is a notice.
 */
export function opportunityCrossing(
  before: number | null | undefined,
  after: number | null | undefined,
): { direction: "up" | "down"; severity: SignalSeverity } | null {
  const was = isUnderserved(before);
  const now = isUnderserved(after);
  if (!was && now) {
    return { direction: "up", severity: "urgent" };
  }
  if (was && !now) {
    return { direction: "down", severity: "notice" };
  }
  return null;
}

/** The titles the sidecar writes, so the same change reads the same in both. */
export function outcomeScoredTitle(statement: string): string {
  return `Outcome re-scored: "${statement.slice(0, 60)}"`;
}

export function opportunityCrossedTitle(
  before: number | null | undefined,
  after: number | null | undefined,
  direction: "up" | "down",
  statement: string,
): string {
  return `Opportunity score ${before} -> ${after} (${direction}): "${statement.slice(0, 60)}"`;
}

export function jobAddedTitle(name: string): string {
  return `Job added: "${name}"`;
}

export function evidenceIngestedTitle(sourceName: string | undefined, name: string | undefined): string {
  // The sidecar's evidence always carries a source name; the local wire shape
  // types it as optional, so the fallback is defensive only.
  return `Evidence from "${sourceName ?? ""}": ${(name ?? "").slice(0, 60)}`;
}

export interface RecordSignalInput {
  kind: SignalKind;
  title: string;
  subjectKind?: SignalSubjectKind | null;
  subjectId?: string | null;
  severity?: SignalSeverity;
  detail?: string | null;
  discriminator?: string;
  /** Identity of the accepted write that produced this signal. */
  sourceEventId?: string | number;
}

/**
 * The signal inbox when there is no sidecar (#1290).
 *
 * The sidecar hashes `kind|subject_kind|subject_id|discriminator` with sha256 to
 * dedupe; the browser keeps that same fact list as a plain string so dedupe is
 * synchronous. The local inbox never crosses into the shared store, so the two
 * fingerprints are never compared.
 */
export class LocalSignalService {
  constructor(private readonly store: LocalStore) {}

  private fingerprint(input: RecordSignalInput): string {
    const fact = [
      input.kind,
      input.subjectKind ?? "",
      input.subjectId ?? "",
      input.discriminator ?? "",
    ];
    if (input.sourceEventId !== undefined) {
      fact.push(String(input.sourceEventId));
    }
    return fact.join("|");
  }

  async record(input: RecordSignalInput): Promise<Signal> {
    const fingerprint = this.fingerprint(input);
    const existing = (await this.store.listSignals({ includeDismissed: true })).find(
      (signal) => signal.fingerprint === fingerprint,
    );
    if (existing) {
      return stripSignal(existing);
    }
    const stored: StoredSignal = {
      id: newId(),
      kind: input.kind,
      title: input.title.slice(0, 120),
      detail: input.detail ?? null,
      subject_kind: input.subjectKind ?? null,
      subject_id: input.subjectId ?? null,
      severity: input.severity ?? "info",
      created_at: nowIso(),
      read_at: null,
      dismissed_at: null,
      // The daily attention budget is a sidecar policy; the local inbox records
      // every fact and surfaces it.
      suppressed: false,
      fingerprint,
      seq: await this.store.nextSeq(),
    };
    await this.store.putSignal(stored);
    return stripSignal(stored);
  }

  async list(
    options: {
      unreadOnly?: boolean;
      limit?: number;
      subjectKind?: string;
      subjectIds?: string[];
      includeDismissed?: boolean;
    } = {},
  ): Promise<Signal[]> {
    const rows = await this.store.listSignals({
      unreadOnly: options.unreadOnly,
      includeDismissed: options.includeDismissed,
    });
    const bySubject =
      options.subjectIds === undefined
        ? rows
        : rows.filter(
            (signal) =>
              signal.subject_id != null && options.subjectIds?.includes(signal.subject_id),
          );
    const byKind =
      options.subjectKind === undefined
        ? bySubject
        : bySubject.filter((signal) => signal.subject_kind === options.subjectKind);
    const limited = options.limit === undefined ? byKind : byKind.slice(0, options.limit);
    return limited.map(stripSignal);
  }

  async unreadCount(): Promise<number> {
    const unread = await this.store.listSignals({ unreadOnly: true });
    return unread.length;
  }

  async markRead(id: string): Promise<Signal> {
    return this.close(id, "read_at");
  }

  async dismiss(id: string): Promise<Signal> {
    return this.close(id, "dismissed_at");
  }

  private async close(id: string, field: "read_at" | "dismissed_at"): Promise<Signal> {
    const updated = await this.store.stampSignal(id, field, nowIso());
    if (!updated) {
      throw notFound("Signal", id);
    }
    return stripSignal(updated);
  }
}

function stripSignal(signal: StoredSignal): Signal {
  const copy: Signal & { seq?: number } = { ...signal };
  delete copy.seq;
  return copy;
}
