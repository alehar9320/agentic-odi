import { useAui, useAuiState } from "@assistant-ui/react";
import { useEffect, useRef, useState } from "react";

import {
  clearSavedDraft,
  draftSlotKey,
  readSavedDraft,
  writeSavedDraft,
  type SavedDraft,
} from "../../assistant/draftPersistence";
import { formatRelativeTime } from "../../lib/relativeTime";
import { useStudio } from "../../state/StudioContext";
import { DraftRestore } from "../../vendor/components/assistant/draft-restore";

const DRAFT_SAVE_DEBOUNCE_MS = 250;

/** Offers recovery for an unsent draft in the active conversation without mounting an effect setState. */
export function DraftRestoreBanner() {
  const { conversationId } = useStudio();
  const aui = useAui();
  const text = useAuiState((state) => state.composer.text);
  const slot = draftSlotKey(conversationId);

  const [prevSlot, setPrevSlot] = useState(slot);
  const [pendingDraft, setPendingDraft] = useState<SavedDraft | null>(() =>
    readSavedDraft(conversationId),
  );
  if (slot !== prevSlot) {
    setPrevSlot(slot);
    setPendingDraft(readSavedDraft(conversationId));
  }

  const hadTextRef = useRef<{ slot: string; active: boolean }>({ slot, active: false });

  useEffect(() => {
    if (hadTextRef.current.slot !== slot) {
      hadTextRef.current = { slot, active: false };
    }
    if (text.trim() !== "") {
      hadTextRef.current.active = true;
      const timer = window.setTimeout(() => {
        writeSavedDraft(conversationId, text);
      }, DRAFT_SAVE_DEBOUNCE_MS);
      return () => window.clearTimeout(timer);
    }
    if (hadTextRef.current.active) {
      hadTextRef.current.active = false;
      clearSavedDraft(conversationId);
    }
    return undefined;
  }, [conversationId, slot, text]);

  if (!pendingDraft || text !== "") {
    return null;
  }

  return (
    <DraftRestore
      draft={pendingDraft.text}
      savedAt={
        <time dateTime={pendingDraft.savedAt}>
          {formatRelativeTime(pendingDraft.savedAt)}
        </time>
      }
      onRestore={() => {
        aui.composer.setText(pendingDraft.text);
        setPendingDraft(null);
      }}
      onDiscard={() => {
        clearSavedDraft(conversationId);
        setPendingDraft(null);
      }}
    />
  );
}
