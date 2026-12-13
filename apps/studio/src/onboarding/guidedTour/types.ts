export type TourPlacement = "top" | "bottom" | "left" | "right";
export type TourAlign = "start" | "center" | "end";

export interface GuidedTourStep {
  id: string;
  target: string;
  title: string;
  description: string;
  side?: TourPlacement;
  align?: TourAlign;
}

export interface TourAdapterOptions {
  reducedMotion: boolean;
}

export interface TourAdapterCallbacks {
  onComplete: () => void;
  onDismiss: () => void;
}

export interface TourSession {
  destroy: () => void;
  isActive: () => boolean;
}

export interface TourAdapter {
  start: (
    steps: readonly GuidedTourStep[],
    options: TourAdapterOptions,
    callbacks: TourAdapterCallbacks,
  ) => TourSession;
}
