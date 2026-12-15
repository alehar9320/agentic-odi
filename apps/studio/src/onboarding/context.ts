import { createContext, useContext } from "react";

import type { GoalId } from "./content";
import type { OnboardingState } from "./machine";

/**
 * The wizard's public surface. Components outside the onboarding module only
 * ever need `enabled` (to decide whether to show a tour entry) and `openTour`.
 */
export interface OnboardingController {
  enabled: boolean;
  open: boolean;
  state: OnboardingState;
  chooseGoal: (goal: GoalId) => void;
  advance: () => void;
  /** Advance past one step without leaving the tour. */
  skipStep: () => void;
  back: () => void;
  complete: () => void;
  skip: () => void;
  /** Open the tour, resuming stored progress unless it is already finished. */
  openTour: () => void;
  /** Replay from the first step. */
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
