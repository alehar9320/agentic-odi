import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";

import { Dialog } from "@/components/ui/dialog";
import { STUDIO_COMMANDS, type StudioCommand } from "../../lib/commands";
import {
  PALETTE_COMMAND_IDS,
  buildPaletteItems,
  paletteOptionId,
  threadPaletteItems,
  type PaletteItem,
} from "../../lib/palette";
import { addPaletteRecent, readPaletteRecents } from "../../lib/paletteRecents";
import { hasCommandRunner, runStudioCommand } from "../../lib/composerFocus";
import { currentPath, routeToPath } from "../../lib/routes";
import { useStudio } from "../../state/StudioContext";
import { CommandPalette } from "../chat/composerParts";

/**
 * Shown on every command destination when no stage can run commands.
 */
const COMMAND_UNAVAILABLE_REASON =
  "Open a conversation first — Esc closes Settings to return to the thread.";

/**
 * One palette for the whole room.
 *
 * It opens from any view, filters the same index the composers use, and sends
 * the chosen panel to the drawer. Command destinations run through the stage
 * that owns the canvas; when that stage is not mounted (Customize, setup) they
 * stay visible with a reason instead of running against a hidden store.
 */
export function GlobalCommandPalette({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          onClose();
        }
      }}
      title="Command palette"
    >
      <PaletteBody onClose={onClose} />
    </Dialog>
  );
}

/**
 * The overlay's state lives here, so the dialog's unmount-on-close already
 * resets the query, the highlight, and the recents for the next open.
 */
function PaletteBody({ onClose }: { onClose: () => void }) {
  const {
    openPanel,
    closeCustomize,
    closeStageView,
    conversations = [],
    conversationId,
    openConversation,
    navigateTo,
    closeSetup,
    pushToast,
  } = useStudio();
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const [recents, setRecents] = useState(() => readPaletteRecents());
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const inputId = `${listId}-input`;
  const statusId = `${listId}-status`;

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, []);

  const commandsAvailable = hasCommandRunner();
  const disabledReasons = useMemo(() => {
    if (!commandsAvailable) {
      const reasons = new Map<string, string>();
      for (const id of PALETTE_COMMAND_IDS) {
        reasons.set(id, COMMAND_UNAVAILABLE_REASON);
      }
      return reasons;
    }
    return new Map<string, string>();
  }, [commandsAvailable]);
  const items = useMemo(
    () => [
      ...threadPaletteItems(query, conversations, conversationId),
      ...buildPaletteItems(query, recents, disabledReasons),
    ],
    [query, conversations, conversationId, recents, disabledReasons],
  );
  // Filtering can shrink the list under the highlight; clamp at read instead of
  // writing state from an effect.
  const activeIndex = Math.min(highlight, Math.max(items.length - 1, 0));
  const activeItem = items[activeIndex];
  const activeOptionId = paletteOptionId(listId, items, activeIndex);

  function choose(item: PaletteItem) {
    if (!item.enabled) {
      return;
    }
    if (item.destination.kind === "thread") {
      closeCustomize();
      closeSetup?.();
      closeStageView();
      // Choosing the thread already on the mainstage means "stay here":
      // reopening it would stop its reply and reload the saved turns.
      if (item.destination.conversationId === conversationId) {
        const threadRoute = { name: "thread" as const, threadId: item.destination.conversationId };
        if (currentPath() !== routeToPath(threadRoute)) {
          navigateTo?.(threadRoute);
        }
      } else if (openConversation) {
        void openConversation(item.destination.conversationId).catch(() =>
          pushToast?.("error", "I couldn't open that conversation."),
        );
      }
      onClose();
      return;
    }
    if (item.destination.kind === "panel") {
      addPaletteRecent(item.destination.panel);
      setRecents(readPaletteRecents());
      closeCustomize();
      openPanel(item.destination.panel);
    } else if (item.destination.kind === "conversation") {
      closeCustomize();
      closeSetup?.();
      closeStageView();
      if (item.destination.id === conversationId) {
        const threadRoute = { name: "thread" as const, threadId: item.destination.id };
        if (currentPath() !== routeToPath(threadRoute)) {
          navigateTo?.(threadRoute);
        }
      } else if (openConversation) {
        void openConversation(item.destination.id).catch(() =>
          pushToast?.("error", "I couldn't open that conversation."),
        );
      }
    } else {
      const command: StudioCommand | undefined = STUDIO_COMMANDS.find(
        (entry) => entry.id === item.id,
      );
      if (!command) {
        return;
      }
      closeCustomize();
      runStudioCommand(command);
    }
    onClose();
  }

  function onInputKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    // An input method owns the keys while it composes: Enter accepts a
    // candidate and Escape cancels it, instead of running a row or closing.
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!items.length) {
        return;
      }
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setHighlight((index) => (index + delta + items.length) % items.length);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (activeItem) {
        choose(activeItem);
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
  }

  const countLabel =
    items.length === 1 ? "1 result available" : `${items.length} results available`;

  return (
    <div className="command-palette">
      <label className="sr-only" htmlFor={inputId}>
        Search commands, views, and conversations
      </label>
      <input
        ref={inputRef}
        id={inputId}
        className="command-palette__input"
        type="text"
        role="combobox"
        aria-expanded
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={activeOptionId}
        aria-describedby={statusId}
        placeholder="Search commands, views, and conversations"
        autoComplete="off"
        spellCheck={false}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setHighlight(0);
        }}
        onKeyDown={onInputKeyDown}
      />
      <p id={statusId} className="sr-only" role="status" aria-live="polite">
        {countLabel}
      </p>
      <CommandPalette
        id={listId}
        open
        items={items}
        activeIndex={activeIndex}
        onHover={setHighlight}
        onChoose={choose}
      />
    </div>
  );
}
