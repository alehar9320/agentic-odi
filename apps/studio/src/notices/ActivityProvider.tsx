/* eslint-disable react-refresh/only-export-components -- context module intentionally exports the hook alongside the provider */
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

import { getStudioBff } from "../bff";
import {
  EMPTY_NOTICES,
  dismissNotice,
  markAllRead,
  mergeNotices,
  recordNotice,
  unreadCount,
} from "./recorder";
import type { Notice, NoticeInput } from "./types";

export interface ActivityApi {
  /** The recorded notices, newest first. */
  notices: Notice[];
  unread: number;
  /** Record a statement. The same statement raised twice in a minute is one. */
  record: (input: Omit<NoticeInput, "at"> & { at?: number }) => void;
  /** Remove one row, permanently. */
  dismiss: (id: string) => void;
  /** Clear the unread count without removing rows. */
  markAllRead: () => void;
}

const ActivityContext = createContext<ActivityApi | null>(null);

/** The channel a second tab listens on, so two tabs do not drift apart. */
const NOTICES_CHANNEL = "agentic-odi:notices";

/**
 * The recorder behind the activity centre (#406).
 *
 * It holds the notice list, writes every change to the browser store so the
 * history outlives a reload, and never lets a persistence failure block the
 * studio: if the store is unreachable the list still works in memory.
 */
export function ActivityProvider({ children }: { children: ReactNode }) {
  const [notices, setNotices] = useState<Notice[]>(EMPTY_NOTICES);
  const [hydrated, setHydrated] = useState(false);
  const channel = useRef<BroadcastChannel | null>(null);

  // Read the history once, on mount, and merge it with anything a banner
  // recorded while that read was in flight. Hydration is tracked separately
  // from the list's contents: an empty store is a finished read, not a
  // not-yet-started one.
  useEffect(() => {
    let mounted = true;
    getStudioBff()
      .then((bff) => bff.store.listNotices())
      .then((stored) => {
        if (mounted) {
          setNotices((current) => mergeNotices(current, stored));
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (mounted) {
          setHydrated(true);
        }
      });
    return () => {
      mounted = false;
    };
  }, []);

  // Another tab changed the history. Read it again instead of keeping a stale
  // copy: a dismissal there must not come back here, and a notice raised there
  // must not be invisible here.
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") {
      return;
    }
    const listening = new BroadcastChannel(NOTICES_CHANNEL);
    channel.current = listening;
    const reload = () => {
      void getStudioBff()
        .then((bff) => bff.store.listNotices())
        .then((stored) => setNotices(stored))
        .catch(() => undefined);
    };
    listening.addEventListener("message", reload);
    return () => {
      listening.removeEventListener("message", reload);
      listening.close();
      channel.current = null;
    };
  }, []);

  // Persist after every change, once the initial read has settled so an empty
  // mount does not write before the history is read back. `putNotices` upserts
  // by id, so this write cannot remove a row another tab owns.
  useEffect(() => {
    if (!hydrated) {
      return;
    }
    void getStudioBff()
      .then((bff) => bff.store.putNotices(notices))
      .catch(() => undefined);
  }, [hydrated, notices]);

  const announce = useCallback(() => {
    channel.current?.postMessage("changed");
  }, []);

  const record = useCallback(
    (input: Omit<NoticeInput, "at"> & { at?: number }) => {
      setNotices((current) =>
        recordNotice(current, { ...input, at: input.at ?? Date.now() }),
      );
      announce();
    },
    [announce],
  );

  const dismiss = useCallback(
    (id: string) => {
      setNotices((current) => dismissNotice(current, id));
      // A dismissal is a delete, not a shorter list: writing the list would let
      // a tab that still remembers the row put it back.
      void getStudioBff()
        .then((bff) => bff.store.deleteNotice(id))
        .catch(() => undefined);
      announce();
    },
    [announce],
  );

  const readAll = useCallback(() => {
    setNotices((current) => markAllRead(current));
    announce();
  }, [announce]);

  const value = useMemo<ActivityApi>(
    () => ({ notices, unread: unreadCount(notices), record, dismiss, markAllRead: readAll }),
    [notices, record, dismiss, readAll],
  );

  return <ActivityContext.Provider value={value}>{children}</ActivityContext.Provider>;
}

export function useActivity(): ActivityApi {
  const context = useContext(ActivityContext);
  if (!context) {
    throw new Error("useActivity must be used within an ActivityProvider");
  }
  return context;
}

/** For presentational components that accept an explicit api as a prop. */
export function useActivityOptional(): ActivityApi | null {
  return useContext(ActivityContext);
}
