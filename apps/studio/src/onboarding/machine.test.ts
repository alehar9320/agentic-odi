import { describe, expect, it } from "vitest";

import { SCENES } from "./content";
import {
  LAST_SCENE_INDEX,
  ONBOARDING_VERSION,
  advanceTour,
  clampScene,
  createOnboardingState,
  finishTour,
  isFinished,
  retreatTour,
  sceneAt,
  skipSceneTour,
  skipTour,
  startTour,
} from "./machine";

describe("createOnboardingState", () => {
  it("starts open on the first scene at the current version", () => {
    const state = createOnboardingState();
    expect(state).toEqual({ status: "open", scene: 0, version: ONBOARDING_VERSION });
  });

  it("takes overrides", () => {
    expect(createOnboardingState({ scene: 2 }).scene).toBe(2);
  });
});

describe("clampScene", () => {
  it("keeps a scene inside the tour", () => {
    expect(clampScene(-4)).toBe(0);
    expect(clampScene(0)).toBe(0);
    expect(clampScene(LAST_SCENE_INDEX)).toBe(LAST_SCENE_INDEX);
    expect(clampScene(LAST_SCENE_INDEX + 3)).toBe(LAST_SCENE_INDEX);
  });

  it("treats a non-number as the first scene and truncates a fraction", () => {
    expect(clampScene(Number.NaN)).toBe(0);
    expect(clampScene(Number.POSITIVE_INFINITY)).toBe(0);
    expect(clampScene(1.9)).toBe(1);
  });
});

describe("sceneAt", () => {
  it("names the scene a number points at, clamped", () => {
    expect(sceneAt(0)).toBe("hear");
    expect(sceneAt(1)).toBe("score");
    expect(sceneAt(2)).toBe("place");
    expect(sceneAt(99)).toBe(SCENES[LAST_SCENE_INDEX].id);
  });
});

describe("moving through the tour", () => {
  it("advances one scene at a time", () => {
    const once = advanceTour(createOnboardingState());
    expect(once).toMatchObject({ status: "open", scene: 1 });
    expect(advanceTour(once)).toMatchObject({ status: "open", scene: 2 });
  });

  it("finishes when advanced past the last scene", () => {
    const last = createOnboardingState({ scene: LAST_SCENE_INDEX });
    expect(advanceTour(last)).toMatchObject({ status: "done", scene: LAST_SCENE_INDEX });
  });

  it("skips a scene exactly like advancing", () => {
    const state = createOnboardingState({ scene: 1 });
    expect(skipSceneTour(state)).toEqual(advanceTour(state));
  });

  it("retreats and never goes before the first scene", () => {
    expect(retreatTour(createOnboardingState({ scene: 2 })).scene).toBe(1);
    expect(retreatTour(createOnboardingState({ scene: 0 })).scene).toBe(0);
  });

  it("starts over from the first scene", () => {
    const state = finishTour(createOnboardingState({ scene: 1 }));
    expect(startTour(state)).toMatchObject({ status: "open", scene: 0 });
  });
});

describe("a finished tour", () => {
  it("treats both terminal statuses as finished", () => {
    expect(isFinished(finishTour(createOnboardingState()))).toBe(true);
    expect(isFinished(skipTour(createOnboardingState()))).toBe(true);
    expect(isFinished(createOnboardingState())).toBe(false);
  });

  it("never moves again", () => {
    const skipped = skipTour(createOnboardingState({ scene: 1 }));
    expect(advanceTour(skipped)).toBe(skipped);
    expect(skipSceneTour(skipped)).toBe(skipped);
    expect(retreatTour(skipped)).toBe(skipped);
  });

  it("keeps 'skipped' terminal even from the last scene", () => {
    const skipped = skipTour(createOnboardingState({ scene: LAST_SCENE_INDEX }));
    expect(skipped.status).toBe("skipped");
    expect(advanceTour(skipped).status).toBe("skipped");
  });
});
