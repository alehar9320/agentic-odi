import { useEffect, useId, useMemo, useState, type RefObject } from "react";

import { isCommandDraft, type StudioCommand, STUDIO_COMMANDS } from "../../lib/commands";
import { buildPaletteItems } from "../../lib/palette";
import { addPaletteRecent, readPaletteRecents } from "../../lib/paletteRecents";
import { registerComposer } from "../../lib/composerFocus";
import { useStudio } from "../../state/StudioContext";
import { ArrowUpIcon, StopIcon } from "../icons";
import { CommandPalette, ComposerHint, ConnectorChips } from "./composerParts";
import type { PaletteItem } from "../../lib/palette";

/**
 * A controlled composer for conversations the runtime does not own.
 *
 * The setup wizard answers local questions before there is a thread, so it keeps
 * its own text state. The thread's composer is `ThreadComposer`, which is bound
 * to the assistant-ui runtime; the palette, chips, and hint are shared.
 */
interface ComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: (text?: string) => void;
  onCommand: (command: StudioCommand) => void;
  streaming: boolean;
  onStop: () => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  autoFocus?: boolean;
  /** Overrides the default placeholder, e.g. while setting up context. */
  placeholder?: string;
}

const MAX_HEIGHT = 220;

export function Composer({
  value,
  onChange,
  onSubmit,
  onCommand,
  streaming,
  onStop,
  inputRef,
  autoFocus = false,
  placeholder,
}: ComposerProps) {
  const { llmHealth } = useStudio();
  // Two composers can be mounted at once (the thread's and the setup wizard's).
  const inputId = useId();
  const paletteId = useId();
  const [highlight, setHighlight] = useState(0);
  // Remember which draft was dismissed, so typing again re-opens the palette
  // without an effect that writes state on every keystroke.
  const [dismissedFor, setDismissedFor] = useState<string | null>(null);

  const offline = llmHealth.healthy === false;
  const [recents, setRecents] = useState(() => readPaletteRecents());
  const paletteItems = useMemo(() => {
    if (!isCommandDraft(value)) {
      return [];
    }
    const query = value.trim().replace(/^\//, "").toLowerCase();
    return buildPaletteItems(query, recents);
  }, [value, recents]);
  const paletteOpen = isCommandDraft(value) && dismissedFor !== value;

  // Grow with the draft, then scroll once it gets tall.
  useEffect(() => {
    const element = inputRef.current;
    if (!element) {
      return;
    }
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, MAX_HEIGHT)}px`;
  }, [value, inputRef]);

  useEffect(() => {
    if (!autoFocus) {
      return;
    }
    inputRef.current?.focus();
  }, [autoFocus, inputRef]);

  // The shell owns ⌘/Ctrl+K and `/`; this is how it reaches this textarea.
  useEffect(
    () =>
      registerComposer({
        focus: () => inputRef.current?.focus(),
        startCommand: () => {
          onChange("/");
          setHighlight(0);
          setDismissedFor("");
          inputRef.current?.focus();
        },
      }),
    [inputRef, onChange],
  );

  const canSend = value.trim().length > 0 && !streaming;
  const activeIndex = Math.min(highlight, Math.max(paletteItems.length - 1, 0));
  const activeItem = paletteItems[activeIndex];
  
  // Compute the grouped ID for the active item to match CommandPalette's ID scheme
  const activeOptionId = (() => {
    if (!paletteOpen || !paletteItems.length || !activeItem) {
      return undefined;
    }
    // Group items by group to match CommandPalette's grouping
    const groups = new Map<string, PaletteItem[]>();
    for (const item of paletteItems) {
      const groupItems = groups.get(item.group) ?? [];
      groupItems.push(item);
      groups.set(item.group, groupItems);
    }
    const sortedGroups = Array.from(groups.entries()).sort(([a], [b]) => {
      const aRank = ["Recents", "Start", "Explore", "Act", "Studio"].indexOf(a);
      const bRank = ["Recents", "Start", "Explore", "Act", "Studio"].indexOf(b);
      return (aRank === -1 ? 99 : aRank) - (bRank === -1 ? 99 : bRank);
    });
    // Find the group and index within group for the active item
    for (const [groupName, groupItems] of sortedGroups) {
      const indexInGroup = groupItems.findIndex((item) => item.id === activeItem.id);
      if (indexInGroup >= 0) {
        return `${paletteId}-option-${groupName}-${indexInGroup}`;
      }
    }
    return `${paletteId}-option-${activeIndex}`;
  })();

  function choose(item: PaletteItem) {
    if (item.destination.kind === "panel") {
      addPaletteRecent(item.destination.panel);
      setRecents(readPaletteRecents());
    }
    onChange("");
    setHighlight(0);
    setDismissedFor("");
    // Convert PaletteItem to StudioCommand for onCommand callback
    const command = STUDIO_COMMANDS.find((c) => c.id === item.id);
    if (command) {
      onCommand(command);
    } else {
      // Panel destination not in STUDIO_COMMANDS - construct minimal command
      const panelCommand = {
        id: item.id as StudioCommand["id"],
        name: `/${item.id}`,
        label: item.title,
        description: "Open panel",
        category: "Explore",
      } as StudioCommand;
      onCommand(panelCommand);
    }
    inputRef.current?.focus();
  }

  function onTextareaKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (paletteOpen) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (!paletteItems.length) {
          return;
        }
        const delta = event.key === "ArrowDown" ? 1 : -1;
        setHighlight((index) => (index + delta + paletteItems.length) % paletteItems.length);
        return;
      }
      if ((event.key === "Enter" || event.key === "Tab") && activeItem) {
        event.preventDefault();
        choose(activeItem);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setDismissedFor(value);
        return;
      }
    }

    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (canSend) {
        onSubmit();
      }
    }
  }

  return (
    <div className="composer">
      <CommandPalette
        id={paletteId}
        open={paletteOpen}
        items={paletteItems}
        activeIndex={activeIndex}
        onHover={setHighlight}
        onChoose={choose}
      />
      <ConnectorChips />
      <form
        className="composer__shell"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSend) {
            onSubmit();
          }
        }}
      >
        <label className="sr-only" htmlFor={inputId}>
          Message the studio
        </label>
        <textarea
          id={inputId}
          ref={inputRef}
          className="composer__input"
          rows={1}
          value={value}
          placeholder={
            placeholder ??
            (offline
              ? "Model offline — type / for commands, or capture what you know…"
              : "Start with what's on your mind…")
          }
          aria-haspopup="listbox"
          aria-controls={paletteOpen ? paletteId : undefined}
          aria-activedescendant={activeOptionId}
          aria-autocomplete="list"
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={onTextareaKeyDown}
        />
        <div className="composer__actions">
          {streaming ? (
            <button
              type="button"
              className="composer__send composer__send--stop"
              aria-label="Stop generating"
              onClick={onStop}
            >
              <StopIcon size={16} />
            </button>
          ) : (
            <button
              type="submit"
              className="composer__send"
              aria-label="Send message"
              disabled={!canSend}
            >
              <ArrowUpIcon size={18} />
            </button>
          )}
        </div>
      </form>
      <ComposerHint />
    </div>
  );
}
