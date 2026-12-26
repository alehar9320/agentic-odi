import { newId } from "../bff/id";
import { DEDUPE_WINDOW_MS, MAX_NOTICES, type NoticeSeverity, type StoredNotice } from "../bff/store/types";

export interface ActivityState {
  notices: StoredNotice[];
}

/**
 * Record a notice in the activity history.
 *
 * - Caps at MAX_NOTICES (200) entries, newest first.
 * - Dedupes the same (severity, title, detail) raised within DEDUPE_WINDOW_MS (60s).
 * - Never throws; failures are swallowed by the caller.
 */
export function recordNotice(
  state: ActivityState,
  notice: Omit<StoredNotice, "id" | "dismissed" | "at">,
  now = Date.now(),
): ActivityState {
  const isoNow = new Date(now).toISOString();

  // Check for duplicate within the dedupe window
  const isDuplicate = state.notices.some((existing) => {
    if (
      existing.severity === notice.severity &&
      existing.title === notice.title &&
      existing.detail === notice.detail
    ) {
      const existingTime = new Date(existing.at).getTime();
      return now - existingTime < DEDUPE_WINDOW_MS;
    }
    return false;
  });

  if (isDuplicate) {
    return state;
  }

  const newNotice: StoredNotice = {
    ...notice,
    id: newId(),
    at: isoNow,
    dismissed: false,
  };

  // Prepend new notice and cap
  const notices = [newNotice, ...state.notices].slice(0, MAX_NOTICES);
  return { notices };
}

/** The store methods `appendNotice` needs, so callers can pass the BFF directly. */
export interface NoticeStore {
  listNotices(): Promise<StoredNotice[]>;
  putNotice(notice: StoredNotice): Promise<void>;
  deleteNotice(id: string): Promise<void>;
}

/**
 * Append a notice to the persisted history, after the same cap and dedupe
 * rules as `recordNotice`. A duplicate writes nothing; otherwise the new
 * entry is written and any entries evicted by the cap are deleted so the
 * stored history stays bounded at MAX_NOTICES.
 */
export async function appendNotice(
  store: NoticeStore,
  notice: Omit<StoredNotice, "id" | "dismissed" | "at">,
  now = Date.now(),
): Promise<void> {
  const current = await store.listNotices();
  const next = recordNotice({ notices: current }, notice, now);
  const added = next.notices.find((entry) => !current.some((known) => known.id === entry.id));
  if (!added) return;
  await store.putNotice(added);
  const kept = new Set(next.notices.map((entry) => entry.id));
  for (const entry of current) {
    if (!kept.has(entry.id)) {
      await store.deleteNotice(entry.id);
    }
  }
}

/**
 * Mark a notice as dismissed.
 */
export function dismissNotice(state: ActivityState, id: string): ActivityState {
  const notices = state.notices.map((notice) =>
    notice.id === id ? { ...notice, dismissed: true } : notice,
  );
  return { notices };
}

/**
 * Permanently remove a dismissed notice from history.
 */
export function deleteNotice(state: ActivityState, id: string): ActivityState {
  const notices = state.notices.filter((notice) => notice.id !== id);
  return { notices };
}

/**
 * Get notices grouped by day for display.
 */
export function groupNoticesByDay(notices: StoredNotice[]): { label: string; items: StoredNotice[] }[] {
  const groups = new Map<string, StoredNotice[]>();

  for (const notice of notices) {
    const date = new Date(notice.at);
    const label = date.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
    if (!groups.has(label)) {
      groups.set(label, []);
    }
    groups.get(label)!.push(notice);
  }

  return [...groups.entries()].map(([label, items]) => ({ label, items }));
}

/**
 * Get the display label for a severity.
 */
export function severityLabel(severity: NoticeSeverity): string {
  return severity.charAt(0).toUpperCase() + severity.slice(1);
}
