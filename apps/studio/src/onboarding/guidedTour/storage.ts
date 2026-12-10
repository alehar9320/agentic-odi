export const GUIDED_TOUR_STORAGE_KEY = "studio.guidedTour.v1";

export type GuidedTourStatus = "completed" | "dismissed";

export function readGuidedTourStatus(): GuidedTourStatus | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(GUIDED_TOUR_STORAGE_KEY);
    return raw === "completed" || raw === "dismissed" ? raw : null;
  } catch {
    return null;
  }
}

export function writeGuidedTourStatus(status: GuidedTourStatus): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(GUIDED_TOUR_STORAGE_KEY, status);
  } catch {
    // Ignore storage quota / private-mode failures.
  }
}
