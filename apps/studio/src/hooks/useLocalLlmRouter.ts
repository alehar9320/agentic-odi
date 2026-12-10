import { useEffect, useSyncExternalStore } from "react";

import { browserLlmRouter, type RouterSnapshot } from "../bff/chat/localRouter";

const subscribe = (onStoreChange: () => void) => browserLlmRouter.subscribe(onStoreChange);
const getSnapshot = () => browserLlmRouter.getSnapshot();

export function useLocalLlmRouter(): RouterSnapshot {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    void browserLlmRouter.probeIdle();
  }, []);

  return snapshot;
}
