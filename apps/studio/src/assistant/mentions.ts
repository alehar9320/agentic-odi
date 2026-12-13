/**
 * Canvas record mentions for the composer `@` popover (#426).
 *
 * Pure adapter over the active canvas snapshot: builds mention candidates for
 * jobs, steps, outcomes, and evidence, ranks matches by exact id, then prefix,
 * then the order the canvas lists them (newest first within each kind — the
 * records carry no shared timestamp, so kinds keep a fixed order between them),
 * caps at 50 items, and serializes/parses `@<id>` tokens without ever inventing
 * records on the client.
 */

import { useMemo } from "react";
import {
  unstable_useMentionAdapter,
  type DirectiveFormatter,
  type DirectiveSegment,
  type TriggerAdapter,
} from "@assistant-ui/react";

import type { CanvasData } from "../types";

export const MAX_MENTION_ITEMS = 50;

export type MentionKind = "job" | "step" | "outcome" | "evidence";

export interface MentionCandidate {
  id: string;
  kind: MentionKind;
  label: string;
  hint?: string;
}

const KIND_HINT: Record<MentionKind, string> = {
  job: "Job",
  step: "Step",
  outcome: "Outcome",
  evidence: "Evidence",
};

const MENTION_TOKEN_RE = /(^|\s)@([A-Za-z0-9][A-Za-z0-9_-]*)/g;

/** Serializes picked mentions as `@<id>` and parses word-boundary `@<id>` tokens. */
export const MENTION_DIRECTIVE_FORMATTER: DirectiveFormatter = {
  serialize(item) {
    return `@${item.id}`;
  },
  parse(text) {
    const segments: DirectiveSegment[] = [];
    let lastIndex = 0;
    for (const match of text.matchAll(MENTION_TOKEN_RE)) {
      const fullIndex = match.index ?? 0;
      const leading = match[1] ?? "";
      const id = match[2] ?? "";
      const tokenStart = fullIndex + leading.length;
      if (tokenStart > lastIndex) {
        segments.push({ kind: "text", text: text.slice(lastIndex, tokenStart) });
      }
      segments.push({
        kind: "mention",
        type: "record",
        id,
        label: `@${id}`,
      });
      lastIndex = tokenStart + 1 + id.length;
    }
    if (lastIndex < text.length || segments.length === 0) {
      segments.push({ kind: "text", text: text.slice(lastIndex) });
    }
    return segments;
  },
};

function allMentionCandidates(canvas: CanvasData | null | undefined): MentionCandidate[] {
  if (!canvas) {
    return [];
  }
  const jobs = canvas.jobs ?? [];
  const steps = canvas.steps ?? [];
  const outcomes = canvas.outcomes ?? [];
  const evidence = canvas.evidence ?? [];

  const jobNames = new Map<string, string>();
  for (const job of jobs) {
    if (job.id && job.name) {
      jobNames.set(job.id, job.name);
    }
  }

  const out: MentionCandidate[] = [];
  // Reverse each collection so the most recently appended records win ties.
  for (const job of [...jobs].reverse()) {
    if (!job.id) continue;
    out.push({
      id: job.id,
      kind: "job",
      label: job.name?.trim() || job.id,
      hint: job.description?.trim() || KIND_HINT.job,
    });
  }
  for (const step of [...steps].reverse()) {
    if (!step.id) continue;
    const jobLabel = step.job_id ? jobNames.get(step.job_id) : undefined;
    out.push({
      id: step.id,
      kind: "step",
      label: step.name?.trim() || step.id,
      hint: jobLabel ? `Step · ${jobLabel}` : KIND_HINT.step,
    });
  }
  for (const outcome of [...outcomes].reverse()) {
    if (!outcome.id) continue;
    const score =
      typeof outcome.opportunity_score === "number"
        ? `Outcome · Opp ${outcome.opportunity_score.toFixed(1)}`
        : KIND_HINT.outcome;
    out.push({
      id: outcome.id,
      kind: "outcome",
      label: outcome.statement?.trim() || outcome.id,
      hint: score,
    });
  }
  for (const ev of [...evidence].reverse()) {
    if (!ev.id) continue;
    out.push({
      id: ev.id,
      kind: "evidence",
      label: ev.name?.trim() || ev.source_name?.trim() || ev.id,
      hint: ev.source_name ? `Evidence · ${ev.source_name}` : KIND_HINT.evidence,
    });
  }
  return out;
}

function matchRank(item: MentionCandidate, lowerQuery: string): number {
  const idLower = item.id.toLowerCase();
  const labelLower = item.label.toLowerCase();
  if (idLower === lowerQuery) return 0;
  if (idLower.startsWith(lowerQuery) || labelLower.startsWith(lowerQuery)) return 1;
  return 2;
}

/** Filters, ranks (exact id, starts-with, canvas order), and caps mentions at 50. */
export function toMentionItems(
  canvas: CanvasData | null | undefined,
  query = "",
): MentionCandidate[] {
  const pool = allMentionCandidates(canvas);
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) {
    return pool.slice(0, MAX_MENTION_ITEMS);
  }
  const matched = pool
    .map((item, recency) => ({ item, recency }))
    .filter(({ item }) => {
      const hay = `${item.id} ${item.label} ${item.hint ?? ""}`.toLowerCase();
      return hay.includes(trimmed);
    });
  matched.sort((a, b) => {
    const rankDiff = matchRank(a.item, trimmed) - matchRank(b.item, trimmed);
    return rankDiff !== 0 ? rankDiff : a.recency - b.recency;
  });
  return matched.slice(0, MAX_MENTION_ITEMS).map(({ item }) => item);
}

/** Builds a `TriggerPopover` adapter + `@<id>` directive config over `canvas`. */
export function useCanvasMentionAdapter(canvas: CanvasData | null | undefined) {
  const items = useMemo(
    () =>
      allMentionCandidates(canvas).map((item) => ({
        id: item.id,
        type: item.kind,
        label: item.label,
        ...(item.hint ? { description: item.hint } : {}),
        metadata: { icon: item.kind },
      })),
    [canvas],
  );

  const base = unstable_useMentionAdapter({
    items,
    includeModelContextTools: false,
    formatter: MENTION_DIRECTIVE_FORMATTER,
  });

  const adapter: TriggerAdapter = useMemo(
    () => ({
      categories: base.adapter.categories,
      categoryItems: base.adapter.categoryItems,
      search: (query) =>
        toMentionItems(canvas, query).map((item) => ({
          id: item.id,
          type: item.kind,
          label: item.label,
          ...(item.hint ? { description: item.hint } : {}),
          metadata: { icon: item.kind },
        })),
    }),
    [base.adapter, canvas],
  );

  return {
    adapter,
    directive: base.directive,
  };
}
