import { driver, type DriveStep } from "driver.js";
import "driver.js/dist/driver.css";

import "./guidedTour.css";
import type {
  GuidedTourStep,
  TourAdapter,
  TourAdapterCallbacks,
  TourAdapterOptions,
  TourSession,
} from "./types";

const NOOP_SESSION: TourSession = {
  destroy: () => {},
  isActive: () => false,
};

export function createDriverJsAdapter(): TourAdapter {
  return {
    start(
      steps: readonly GuidedTourStep[],
      options: TourAdapterOptions,
      callbacks: TourAdapterCallbacks,
    ): TourSession {
      if (typeof document === "undefined") {
        return NOOP_SESSION;
      }

      const activeSteps: DriveStep[] = [];
      for (const step of steps) {
        const element = document.querySelector(step.target);
        if (!element) {
          continue;
        }
        activeSteps.push({
          element,
          popover: {
            title: step.title,
            description: step.description,
            side: step.side,
            align: step.align,
          },
        });
      }

      if (activeSteps.length === 0) {
        return NOOP_SESSION;
      }

      let settled = false;
      let completed = false;

      const instance = driver({
        steps: activeSteps,
        popoverClass: "studio-tour-popover",
        overlayOpacity: 0.45,
        stagePadding: 8,
        stageRadius: 14,
        showProgress: true,
        allowClose: true,
        animate: !options.reducedMotion,
        nextBtnText: "Next",
        prevBtnText: "Back",
        doneBtnText: "Done",
        onNextClick: (_el, _step, { state }) => {
          if (state.activeIndex === activeSteps.length - 1) {
            completed = true;
            instance.destroy();
            return;
          }
          instance.moveNext();
        },
        onDestroyed: () => {
          if (settled) {
            return;
          }
          settled = true;
          if (completed) {
            callbacks.onComplete();
          } else {
            callbacks.onDismiss();
          }
        },
      });

      instance.drive();

      return {
        destroy: () => {
          if (!settled) {
            settled = true;
            instance.destroy();
          }
        },
        isActive: () => instance.isActive(),
      };
    },
  };
}
