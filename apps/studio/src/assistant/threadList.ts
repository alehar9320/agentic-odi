/**
 * A Studio conversation list as assistant-ui thread-list data.
 *
 * Pure: no store, no sidecar, no rendering. Keeps the store's newest-first
 * order and names an untitled thread.
 */

import type { ConversationSummary } from "../types";
import type { ExternalStoreThreadData } from "@assistant-ui/react";

/** A blank title reads as "New conversation". */
const UNTITLED = "New conversation";

export function toThreadData(
  conversations: ConversationSummary[] | undefined,
): ExternalStoreThreadData<"regular">[] {
  // A store that has not loaded a list yet has no threads, not an error: the
  // runtime is mounted before the first fetch answers, and tests mount it with
  // a partial store.
  return (conversations ?? []).map((conversation) => ({
    id: conversation.id,
    title: conversation.title.trim() || UNTITLED,
    status: "regular",
  }));
}
