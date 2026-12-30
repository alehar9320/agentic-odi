import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { isFeatureEnabled } from "../../features/flags";
import { useReducedMotion } from "../../lib/useReducedMotion";
import { createDriverJsAdapter } from "./driverAdapter";
import { FIRST_RUN_TOUR_STEPS } from "./steps";
import { writeGuidedTourStatus } from "./storage";
import type { GuidedTourStep, TourAdapter, TourSession } from "./types";

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusableControls(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => element.getClientRects().length > 0,
  );
}

export interface GuidedTourController {
  enabled: boolean;
  active: boolean;
  startGuidedTour: () => void;
  dismissGuidedTour: () => void;
}

const DEFAULT_CONTROLLER: GuidedTourController = {
  enabled: false,
  active: false,
  startGuidedTour: () => {},
  dismissGuidedTour: () => {},
};

const GuidedTourContext = createContext<GuidedTourController>(DEFAULT_CONTROLLER);

export function useGuidedTour(): GuidedTourController {
  return useContext(GuidedTourContext);
}

const defaultAdapter = createDriverJsAdapter();

export interface GuidedTourProviderProps {
  children: ReactNode;
  enabled?: boolean;
  steps?: readonly GuidedTourStep[];
  adapter?: TourAdapter;
}

export function GuidedTourProvider({
  children,
  enabled,
  steps = FIRST_RUN_TOUR_STEPS,
  adapter = defaultAdapter,
}: GuidedTourProviderProps) {
  const featureEnabled = enabled ?? isFeatureEnabled("guidedTour");
  const reducedMotion = useReducedMotion();
  const [active, setActive] = useState(false);
  const sessionRef = useRef<TourSession | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  const destroySession = useCallback(() => {
    sessionRef.current?.destroy();
    sessionRef.current = null;
    setActive(false);
  }, []);

  const restoreOpener = useCallback(() => {
    const opener = openerRef.current;
    openerRef.current = null;
    if (opener && typeof document !== "undefined" && document.contains(opener)) {
      opener.focus();
    }
  }, []);

  const stopSession = useCallback(() => {
    destroySession();
    restoreOpener();
  }, [destroySession, restoreOpener]);

  const launch = useCallback(() => {
    if (!featureEnabled) {
      return;
    }
    const opener =
      typeof document !== "undefined" && document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    destroySession();
    openerRef.current = opener;
    const session = adapter.start(
      steps,
      { reducedMotion },
      {
        onComplete: () => {
          writeGuidedTourStatus("completed");
          sessionRef.current = null;
          setActive(false);
          restoreOpener();
        },
        onDismiss: () => {
          writeGuidedTourStatus("dismissed");
          sessionRef.current = null;
          setActive(false);
          restoreOpener();
        },
      },
    );
    sessionRef.current = session;
    setActive(session.isActive());
  }, [adapter, destroySession, featureEnabled, reducedMotion, restoreOpener, steps]);

  const dismissGuidedTour = useCallback(() => {
    writeGuidedTourStatus("dismissed");
    stopSession();
  }, [stopSession]);

  useEffect(() => {
    if (!active) {
      return;
    }
    const popover = () => document.querySelector<HTMLElement>(".driver-popover");
    const moveFocusIn = () => {
      const element = popover();
      if (!element) {
        return;
      }
      const first = focusableControls(element)[0];
      if (first) {
        first.focus();
        return;
      }
      element.tabIndex = -1;
      element.focus();
    };
    const raf = window.requestAnimationFrame(moveFocusIn);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        dismissGuidedTour();
        return;
      }
      if (event.key !== "Tab") {
        return;
      }
      const element = popover();
      if (!element) {
        return;
      }
      const controls = focusableControls(element);
      if (controls.length === 0) {
        if (!element.contains(document.activeElement)) {
          element.tabIndex = -1;
          element.focus();
        }
        event.preventDefault();
        return;
      }
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (!element.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
        return;
      }
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
        return;
      }
      if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [active, dismissGuidedTour]);

  useEffect(() => stopSession, [stopSession]);

  const value = useMemo<GuidedTourController>(
    () => ({
      enabled: featureEnabled,
      active,
      startGuidedTour: launch,
      dismissGuidedTour,
    }),
    [active, dismissGuidedTour, featureEnabled, launch],
  );

  return <GuidedTourContext.Provider value={value}>{children}</GuidedTourContext.Provider>;
}
