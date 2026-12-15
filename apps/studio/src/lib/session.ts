/**
 * The studio's last focused subject, kept in the browser so a refresh or a
 * closed tab reopens on the same job, step, or outcome. The schema mirrors the
 * three ODI entities a session can sit on; evidence has no slot, so focusing
 * evidence does not overwrite the stored context.
 */
export interface StudioSession {
  schema_version: number;
  job_id: string | null;
  step_id: string | null;
  outcome_id: string | null;
}

export const SESSION_SCHEMA_VERSION = 1;
export const SESSION_KEY = "studio.session";
export const CONVERSATION_KEY = "studio.session.conversation";

function sessionStorage(): Storage | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function asId(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

export function loadSession(): StudioSession | null {
  const storage = sessionStorage();
  if (!storage) {
    return null;
  }
  let raw: string | null;
  try {
    raw = storage.getItem(SESSION_KEY);
  } catch {
    return null;
  }
  if (!raw) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  if (record.schema_version !== SESSION_SCHEMA_VERSION) {
    clearSession();
    return null;
  }
  return {
    schema_version: SESSION_SCHEMA_VERSION,
    job_id: asId(record.job_id),
    step_id: asId(record.step_id),
    outcome_id: asId(record.outcome_id),
  };
}

export function saveSession(session: StudioSession): void {
  const storage = sessionStorage();
  if (!storage) {
    return;
  }
  try {
    storage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // Storage denied or full: the session is a convenience, not state.
  }
}

/** The last active thread is a hint; the sidecar's preference is authoritative. */
export function loadConversationId(): string | null {
  const storage = sessionStorage();
  if (!storage) {
    return null;
  }
  try {
    return asId(storage.getItem(CONVERSATION_KEY));
  } catch {
    // A denied browser store can still use the IndexedDB BFF preference.
    return null;
  }
}

export function saveConversationId(conversationId: string | null): void {
  const storage = sessionStorage();
  if (!storage) {
    return;
  }
  try {
    if (asId(conversationId)) {
      storage.setItem(CONVERSATION_KEY, conversationId as string);
    } else {
      storage.removeItem(CONVERSATION_KEY);
    }
  } catch {
    // The server or IndexedDB preference remains available when storage is denied.
  }
}

export function clearSession(): void {
  const storage = sessionStorage();
  if (!storage) {
    return;
  }
  try {
    storage.removeItem(SESSION_KEY);
    storage.removeItem(CONVERSATION_KEY);
  } catch {
    // Storage denied or full: nothing to clear.
  }
}
