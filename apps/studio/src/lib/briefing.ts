/**
 * Remember which run's briefing the reader has already dismissed.
 *
 * The mark lives in localStorage rather than the sidecar database because it is
 * per-browser reading state, not a record: the briefing is a fact the store
 * keeps, and dismissing it only means "I have read this one". Dismissal is per
 * `run_id`, so a later run's briefing is shown even if an earlier one was
 * dismissed.
 */

const KEY = "agentic-odi.briefing.dismissed";

/** Only the last few runs matter; nobody scrolls back further than this. */
const MAX_REMEMBERED = 50;

function storage(): Storage | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readDismissedBriefings(): string[] {
  const store = storage();
  if (!store) {
    return [];
  }
  try {
    const raw = store.getItem(KEY);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter((value): value is string => typeof value === "string");
  } catch {
    return [];
  }
}

export function isBriefingDismissed(runId: string): boolean {
  return readDismissedBriefings().includes(runId);
}

/** Mark `runId`'s briefing dismissed and return the merged list. */
export function dismissBriefing(runId: string): string[] {
  const merged = [...new Set([...readDismissedBriefings(), runId])];
  const next = merged.slice(-MAX_REMEMBERED);
  try {
    storage()?.setItem(KEY, JSON.stringify(next));
  } catch {
    /* storage unavailable: the card still hides for this session */
  }
  return next;
}
