import { useSyncExternalStore } from "react";

import { browserLlmRouter, type RouterSnapshot } from "../bff/chat/localRouter";

const subscribe = (onStoreChange: () => void) => browserLlmRouter.subscribe(onStoreChange);
const getSnapshot = () => browserLlmRouter.getSnapshot();

export function useLocalLlmRouter(): RouterSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
