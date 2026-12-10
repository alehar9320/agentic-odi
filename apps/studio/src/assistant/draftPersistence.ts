/**
 * Local per-conversation draft persistence for the composer (#draft-restore).
 *
 * Keeps at most 20 recent unsent drafts in `localStorage`, caps draft text at
 * 20,000 characters, expires stale entries after 7 days, and tolerates missing
 * or corrupt storage without ever throwing.
 */

export const STUDIO_DRAFTS_KEY = "studio.composerDrafts.v1";
export const MAX_SAVED_DRAFTS = 20;
export const MAX_DRAFT_CHARS = 20_000;
export const DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface SavedDraft {
  text: string;
  savedAt: string;
}

type StoredDraftRecord = Record<string, SavedDraft>;

export function draftSlotKey(conversationId: string | null | undefined): string {
  return conversationId?.trim() || "new";
}

function readAllDrafts(now: number): StoredDraftRecord {
  try {
    const raw = window.localStorage.getItem(STUDIO_DRAFTS_KEY);
    if (!raw) {
      return {};
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const out: StoredDraftRecord = {};
    for (const [slot, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry !== "object") {
        continue;
      }
      const { text, savedAt } = entry as Partial<SavedDraft>;
      if (typeof text !== "string" || typeof savedAt !== "string") {
        continue;
      }
      if (text.trim() === "") {
        continue;
      }
      const ts = new Date(savedAt).getTime();
      if (Number.isNaN(ts) || now - ts > DRAFT_TTL_MS) {
        continue;
      }
      out[slot] = { text: text.slice(0, MAX_DRAFT_CHARS), savedAt };
    }
    return out;
  } catch {
    return {};
  }
}

function writeAllDrafts(drafts: StoredDraftRecord): void {
  try {
    const entries = Object.entries(drafts);
    if (entries.length === 0) {
      window.localStorage.removeItem(STUDIO_DRAFTS_KEY);
      return;
    }
    entries.sort(
      (a, b) => new Date(b[1].savedAt).getTime() - new Date(a[1].savedAt).getTime(),
    );
    const trimmed = Object.fromEntries(entries.slice(0, MAX_SAVED_DRAFTS));
    window.localStorage.setItem(STUDIO_DRAFTS_KEY, JSON.stringify(trimmed));
  } catch {
    /* storage unavailable or quota exceeded */
  }
}

export function readSavedDraft(
  conversationId: string | null | undefined,
  now: number = Date.now(),
): SavedDraft | null {
  const drafts = readAllDrafts(now);
  return drafts[draftSlotKey(conversationId)] ?? null;
}

export function writeSavedDraft(
  conversationId: string | null | undefined,
  text: string,
  now: number = Date.now(),
): void {
  const slot = draftSlotKey(conversationId);
  const drafts = readAllDrafts(now);
  if (text.trim() === "") {
    delete drafts[slot];
    writeAllDrafts(drafts);
    return;
  }
  drafts[slot] = {
    text: text.slice(0, MAX_DRAFT_CHARS),
    savedAt: new Date(now).toISOString(),
  };
  writeAllDrafts(drafts);
}

export function clearSavedDraft(
  conversationId: string | null | undefined,
  now: number = Date.now(),
): void {
  const slot = draftSlotKey(conversationId);
  try {
    const raw = window.localStorage.getItem(STUDIO_DRAFTS_KEY);
    if (!raw) {
      return;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return;
    }
    if (!(slot in parsed)) {
      return;
    }
  } catch {
    return;
  }
  const drafts = readAllDrafts(now);
  delete drafts[slot];
  writeAllDrafts(drafts);
}
