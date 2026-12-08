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
import { readGuidedTourStatus, writeGuidedTourStatus } from "./storage";
import type { GuidedTourStep, TourAdapter, TourSession } from "./types";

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
  autoStart?: boolean;
  blocked?: boolean;
  delayMs?: number;
  steps?: readonly GuidedTourStep[];
  adapter?: TourAdapter;
}

export function GuidedTourProvider({
  children,
  enabled,
  autoStart = false,
  blocked = false,
  delayMs = 450,
  steps = FIRST_RUN_TOUR_STEPS,
  adapter = defaultAdapter,
}: GuidedTourProviderProps) {
  const featureEnabled = enabled ?? isFeatureEnabled("guidedTour");
  const reducedMotion = useReducedMotion();
  const [active, setActive] = useState(false);
  const sessionRef = useRef<TourSession | null>(null);
  const autoStartedRef = useRef(false);

  const stopSession = useCallback(() => {
    sessionRef.current?.destroy();
    sessionRef.current = null;
    setActive(false);
  }, []);

  const launch = useCallback(() => {
    if (!featureEnabled) {
      return;
    }
    stopSession();
    const session = adapter.start(
      steps,
      { reducedMotion },
      {
        onComplete: () => {
          writeGuidedTourStatus("completed");
          sessionRef.current = null;
          setActive(false);
        },
        onDismiss: () => {
          writeGuidedTourStatus("dismissed");
          sessionRef.current = null;
          setActive(false);
        },
      },
    );
    sessionRef.current = session;
    setActive(session.isActive());
  }, [adapter, featureEnabled, reducedMotion, steps, stopSession]);

  const dismissGuidedTour = useCallback(() => {
    writeGuidedTourStatus("dismissed");
    stopSession();
  }, [stopSession]);

  useEffect(() => {
    if (!featureEnabled || !autoStart || blocked || autoStartedRef.current) {
      return;
    }
    if (readGuidedTourStatus() !== null) {
      return;
    }
    const timer = window.setTimeout(() => {
      if (typeof document !== "undefined" && document.querySelector('[role="dialog"]')) {
        return;
      }
      autoStartedRef.current = true;
      launch();
    }, delayMs);

    return () => window.clearTimeout(timer);
  }, [autoStart, blocked, delayMs, featureEnabled, launch]);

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
