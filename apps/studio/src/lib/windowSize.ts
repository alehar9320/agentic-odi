export const WINDOW_SIZE_STORAGE_KEY = "studio:window-size";
export const MIN_WINDOW_WIDTH = 900;
export const MIN_WINDOW_HEIGHT = 600;
export const MAX_WINDOW_WIDTH = 7680;
export const MAX_WINDOW_HEIGHT = 4320;
export const WINDOW_RESIZE_DEBOUNCE_MS = 200;

export interface WindowDimensions {
  width: number;
  height: number;
}

export function clampWindowSize(
  size: Partial<WindowDimensions>
): WindowDimensions | null {
  if (
    typeof size.width !== "number" ||
    typeof size.height !== "number" ||
    !Number.isFinite(size.width) ||
    !Number.isFinite(size.height) ||
    size.width <= 0 ||
    size.height <= 0
  ) {
    return null;
  }

  const width = Math.max(
    MIN_WINDOW_WIDTH,
    Math.min(MAX_WINDOW_WIDTH, Math.round(size.width))
  );
  const height = Math.max(
    MIN_WINDOW_HEIGHT,
    Math.min(MAX_WINDOW_HEIGHT, Math.round(size.height))
  );

  return { width, height };
}

export function parseStoredWindowSize(
  raw: string | null
): WindowDimensions | null {
  if (raw === null) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return clampWindowSize(parsed as Partial<WindowDimensions>);
  } catch {
    return null;
  }
}

export function createDebouncedWindowSizeSaver(
  saveFn: () => void,
  delayMs = WINDOW_RESIZE_DEBOUNCE_MS
): {
  schedule: () => void;
  flush: () => void;
  cancel: () => void;
} {
  let timer: ReturnType<typeof setTimeout> | null = null;

  return {
    schedule: () => {
      if (timer !== null) {
        clearTimeout(timer);
      }
      timer = setTimeout(() => {
        timer = null;
        saveFn();
      }, delayMs);
    },
    flush: () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
        saveFn();
      }
    },
    cancel: () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}
