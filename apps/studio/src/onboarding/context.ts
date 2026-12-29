import { createContext, useContext } from "react";

import type { OnboardingState } from "./machine";

/**
 * The wizard's public surface. Components outside the onboarding module only
 * ever need `enabled` (to decide whether to show a tour entry) and `openTour`.
 */
export interface OnboardingController {
  enabled: boolean;
  open: boolean;
  state: OnboardingState;
  advance: () => void;
  /** Advance past one scene without leaving the tour. */
  skipScene: () => void;
  back: () => void;
  complete: () => void;
  skip: () => void;
  /** Open the tour, resuming stored progress unless it is already finished. */
  openTour: () => void;
  /** Replay from the first scene. */
  restart: () => void;
}

export const OnboardingContext = createContext<OnboardingController | null>(null);

export function useOnboarding(): OnboardingController {
  const value = useContext(OnboardingContext);
  if (!value) {
    throw new Error("useOnboarding must be used within an OnboardingProvider");
  }
  return value;
}

export function useOptionalOnboarding(): OnboardingController | null {
  return useContext(OnboardingContext);
}
