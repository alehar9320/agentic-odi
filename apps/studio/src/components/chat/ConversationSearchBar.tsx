import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { searchMessages, stepMatchIndex } from "../../assistant/conversationSearch";
import { useReducedMotion } from "../../lib/useReducedMotion";
import { useStudio } from "../../state/StudioContext";
import { ConversationSearch } from "../../vendor/components/assistant/conversation-search";

function escapeSelectorAttr(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, "\\$&");
}

function scrollToHit(messageId: string | undefined, reducedMotion: boolean) {
  if (!messageId) {
    return;
  }
  const selector = `[data-message-id="${escapeSelectorAttr(messageId)}"]`;
  const target = document.querySelector<HTMLElement>(selector);
  target?.scrollIntoView?.({
    behavior: reducedMotion ? "auto" : "smooth",
    block: "center",
  });
}

/** Studio container wiring `ConversationSearch` to the active transcript messages. */
export function ConversationSearchBar({
  onClose,
  focusRequest = 0,
}: {
  onClose: () => void;
  focusRequest?: number;
}) {
  const { messages } = useStudio();
  const reducedMotion = useReducedMotion();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (focusRequest > 0) {
      containerRef.current?.querySelector<HTMLInputElement>("input")?.focus();
    }
  }, [focusRequest]);

  const hits = useMemo(() => searchMessages(messages, query), [messages, query]);
  const clampedIndex = hits.length === 0 ? -1 : Math.min(Math.max(activeIndex, 0), hits.length - 1);

  const handleQueryChange = useCallback(
    (nextQuery: string) => {
      setQuery(nextQuery);
      setActiveIndex(0);
      const nextHits = searchMessages(messages, nextQuery);
      if (nextHits.length > 0) {
        scrollToHit(nextHits[0].messageId, reducedMotion);
      }
    },
    [messages, reducedMotion],
  );

  const handleStep = useCallback(
    (delta: number) => {
      if (hits.length === 0) {
        return;
      }
      const nextIndex = stepMatchIndex(clampedIndex, delta, hits.length);
      setActiveIndex(nextIndex);
      scrollToHit(hits[nextIndex]?.messageId, reducedMotion);
    },
    [clampedIndex, hits, reducedMotion],
  );

  return (
    <div className="mainstage__search" ref={containerRef}>
      <ConversationSearch
        autoFocus
        query={query}
        hits={hits}
        activeIndex={clampedIndex}
        onQueryChange={handleQueryChange}
        onStep={handleStep}
        onClose={onClose}
      />
    </div>
  );
}
