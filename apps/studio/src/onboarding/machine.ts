import { SCENES, type SceneId } from "./content";

/**
 * Pure flow rules for the product tour. No React, no storage, no DOM — the
 * whole sequence can be reasoned about and tested as plain functions.
 *
 * Nothing here opens the tour. Opening is a deliberate action, handled by the
 * provider; these functions only move through the flow once it is open.
 */

/** Bumped when the persisted shape changes; an older record is a first run. */
export const ONBOARDING_VERSION = 2;
export const LAST_SCENE_INDEX = SCENES.length - 1;

export type OnboardingStatus = "open" | "done" | "skipped";

export interface OnboardingState {
  status: OnboardingStatus;
  scene: number;
  version: number;
}

export function createOnboardingState(
  overrides: Partial<OnboardingState> = {},
): OnboardingState {
  return {
    status: "open",
    scene: 0,
    version: ONBOARDING_VERSION,
    ...overrides,
  };
}

export function clampScene(scene: number): number {
  if (!Number.isFinite(scene)) {
    return 0;
  }
  return Math.min(LAST_SCENE_INDEX, Math.max(0, Math.trunc(scene)));
}

export function sceneAt(scene: number): SceneId {
  return SCENES[clampScene(scene)].id;
}

export function isFinished(state: OnboardingState): boolean {
  return state.status === "done" || state.status === "skipped";
}

/** Replay: start from the first scene and forget the previous run. */
export function startTour(state: OnboardingState): OnboardingState {
  return { ...state, status: "open", scene: 0 };
}

/** Moving past the last scene finishes the tour; a finished tour never moves. */
export function advanceTour(state: OnboardingState): OnboardingState {
  if (isFinished(state)) {
    return state;
  }
  if (state.scene >= LAST_SCENE_INDEX) {
    return finishTour(state);
  }
  return { ...state, status: "open", scene: clampScene(state.scene + 1) };
}

/** Skip one scene. On the last scene there is nothing left to skip to. */
export function skipSceneTour(state: OnboardingState): OnboardingState {
  return advanceTour(state);
}

export function retreatTour(state: OnboardingState): OnboardingState {
  if (isFinished(state)) {
    return state;
  }
  return { ...state, status: "open", scene: clampScene(state.scene - 1) };
}

export function finishTour(state: OnboardingState): OnboardingState {
  return { ...state, status: "done", scene: LAST_SCENE_INDEX };
}

export function skipTour(state: OnboardingState): OnboardingState {
  return { ...state, status: "skipped" };
}
