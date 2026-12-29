import { useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";

import { isCommandDraft, type StudioCommand, STUDIO_COMMANDS } from "../../lib/commands";
import { buildPaletteItems, paletteOptionId } from "../../lib/palette";
import { addPaletteRecent, readPaletteRecents } from "../../lib/paletteRecents";
import { registerComposer } from "../../lib/composerFocus";
import { useStudio } from "../../state/StudioContext";
import { ArrowUpIcon, StopIcon } from "../icons";
import { CommandPalette, ComposerHint, ConnectorChips } from "./composerParts";
import { deriveComposerState } from "./composerState";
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
  // The draft the Commands shortcut replaced with `/`, so cancelling the palette
  // puts it back instead of eating what the person typed.
  const seededDraftRef = useRef<string | null>(null);

  const offline = llmHealth.healthy === false;
  const [recents, setRecents] = useState(() => readPaletteRecents());
  const paletteItems = useMemo(() => {
    if (!isCommandDraft(value)) {
      return [];
    }
    const query = value.trim().replace(/^\//, "").toLowerCase();
    return buildPaletteItems(query, recents);
  }, [value, recents]);
  // Clearing the draft clears the dismissal, so retyping the same command
  // reopens the palette instead of staying closed for that exact text.
  const [prevValue, setPrevValue] = useState(value);
  if (value !== prevValue) {
    setPrevValue(value);
    if (value === "") {
      setDismissedFor(null);
    }
  }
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
          // An unsent draft is remembered, not thrown away: `/` seeds the palette
          // and Escape restores the text (#1182).
          seededDraftRef.current = value === "" ? null : value;
          onChange("/");
          setHighlight(0);
          setDismissedFor("");
          inputRef.current?.focus();
        },
      }),
    [inputRef, onChange, value],
  );

  const canSend = value.trim().length > 0 && !streaming;
  const activeIndex = Math.min(highlight, Math.max(paletteItems.length - 1, 0));
  const activeItem = paletteItems[activeIndex];
  
  // The id must match the option `CommandPalette` renders (lib/palette option ids).
  const activeOptionId = paletteOpen && activeItem
    ? paletteOptionId(paletteId, paletteItems, activeIndex)
    : undefined;

  function choose(item: PaletteItem) {
    if (item.destination.kind === "panel") {
      addPaletteRecent(item.destination.panel);
      setRecents(readPaletteRecents());
    }
    seededDraftRef.current = null;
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
        const draft = seededDraftRef.current;
        if (draft !== null && value === "/") {
          seededDraftRef.current = null;
          onChange(draft);
          return;
        }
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
        onClose={() => {
          setDismissedFor(value);
          inputRef.current?.focus();
        }}
      />
      <ConnectorChips />
      <form
        className="composer__shell"
        data-streaming={streaming ? "true" : undefined}
        data-state={deriveComposerState({
          isRunning: streaming,
          isDictating: false,
          hasPendingApproval: false,
          hasAssistantOutput: streaming,
          isOffline: offline,
        })}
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
              : "Ask anything, or paste notes from a customer…")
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
