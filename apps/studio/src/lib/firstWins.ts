/**
 * First wins: a tiny, local layer that acknowledges the first time a person
 * captures customer words, scores an outcome, completes a job map, or saves a
 * decision brief. Each line fires once per browser, in the polite status
 * surface. No score, no badge wall, no persistence beyond this browser.
 *
 * Storage is versioned and defensive: a malformed or outdated record behaves
 * exactly like a first run, never like a crash. If storage is denied, a first
 * shows once per session and never errors.
 */

export const FIRST_WINS_STORAGE_KEY = "studio.firsts";
export const FIRST_WINS_VERSION = 1;

export type FirstWinId =
  | "firstCustomerWords"
  | "firstScoredOutcome"
  | "firstCompleteMap"
  | "firstBriefSaved";

export const FIRST_WIN_COPY: Record<FirstWinId, string> = {
  firstCustomerWords: "First customer words captured. Every score starts here.",
  firstScoredOutcome: "First outcome scored. The loop is started.",
  firstCompleteMap: "All eight phases mapped. The job map is complete.",
  firstBriefSaved: "First decision brief saved. That is one the team can read.",
};

export type FirstWinsStorage = Pick<Storage, "getItem" | "setItem">;

export type FirstWinsSeen = Record<FirstWinId, boolean>;

function browserStorage(): FirstWinsStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function emptySeen(): FirstWinsSeen {
  return {
    firstCustomerWords: false,
    firstScoredOutcome: false,
    firstCompleteMap: false,
    firstBriefSaved: false,
  };
}

function parseSeen(raw: string | null): FirstWinsSeen {
  const base = emptySeen();
  if (!raw) return base;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return base;
  }
  if (typeof parsed !== "object" || parsed === null) return base;
  const candidate = parsed as Record<string, unknown>;
  if (candidate.version !== FIRST_WINS_VERSION) return base;
  const seen = candidate.seen;
  if (typeof seen !== "object" || seen === null) return base;
  const s = seen as Record<string, unknown>;
  for (const key of Object.keys(base) as FirstWinId[]) {
    if (s[key] === true) base[key] = true;
  }
  return base;
}

export function loadSeen(storage: FirstWinsStorage | null = browserStorage()): FirstWinsSeen {
  if (!storage) return emptySeen();
  try {
    return parseSeen(storage.getItem(FIRST_WINS_STORAGE_KEY));
  } catch {
    return emptySeen();
  }
}

export function saveSeen(
  seen: FirstWinsSeen,
  storage: FirstWinsStorage | null = browserStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(
      FIRST_WINS_STORAGE_KEY,
      JSON.stringify({ version: FIRST_WINS_VERSION, seen }),
    );
  } catch {
    // storage denied: line shows once per session, never errors
  }
}

/**
 * Returns the copy for a first win the first time it is acknowledged, or null
 * if it has already been seen. Mutates and persists the seen set.
 */
export function acknowledgeFirst(
  id: FirstWinId,
  storage: FirstWinsStorage | null = browserStorage(),
): string | null {
  const seen = loadSeen(storage);
  if (seen[id]) return null;
  seen[id] = true;
  saveSeen(seen, storage);
  return FIRST_WIN_COPY[id];
}