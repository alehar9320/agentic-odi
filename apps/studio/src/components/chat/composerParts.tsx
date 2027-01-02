/**
 * Chrome shared by both composers.
 *
 * The thread composer is bound to the assistant-ui runtime (attachments, stop,
 * queueing); the setup wizard's composer is a controlled textarea because its
 * turns are local until the context is saved. The command palette, the
 * connector chips, and the hint row are the same in both, so they live here.
 * The focus chip is the exception: it speaks for the canvas, so only the
 * thread composer mounts it.
 */

import { useEffect, useRef, type ReactNode } from "react";
import { ThreadPrimitive, useAuiState } from "@assistant-ui/react";

import { isCommandDraft, STUDIO_COMMANDS } from "../../lib/commands";
import { groupPaletteItems, type PaletteItem } from "../../lib/palette";
import { shortcutHint } from "../../lib/shortcuts";
import { useReducedMotion } from "../../lib/useReducedMotion";
import { useStudio } from "../../state/StudioContext";
import { LocalIntelligenceStatus } from "./LocalIntelligenceStatus";
import { detectPlatform, shortcutLabels } from "../../updater/platform";
import { BoltIcon, CaptureIcon, CloseIcon, CompassIcon, SparkIcon } from "../icons";

const PILL_ICONS: ReactNode[] = [
  <SparkIcon size={15} key="spark" />,
  <BoltIcon size={15} key="bolt" />,
  <CaptureIcon size={15} key="capture" />,
];

/**
 * The runtime's suggestions, pinned to the composer so they stay reachable
 * once the thread starts. What is offered here and what the thread knows are
 * the same store, so they cannot drift apart.
 *
 * Each starter is a card with one action: the button itself. The artifact line
 * is the outcome the person can expect, kept visible so the row sells evidence
 * rather than labels. The panel opener sits beneath the grid as a text link so
 * it cannot be mistaken for a fourth starter.
 */
export function SuggestionPills() {
  const { messages, openPanel } = useStudio();
  const suggestions = useAuiState((state) => state.thread.suggestions);

  if (messages.length > 0 || suggestions.length === 0) {
    return null;
  }

  return (
    <>
      <ul
        className="composer__starters"
        role="list"
        aria-label="Suggested next steps"
        data-tour="starters"
      >
        {suggestions.map((suggestion, index) => {
          const preview = (suggestion as { artifact?: string }).artifact;
          return (
            <li key={`suggestion-${index}`}>
              <ThreadPrimitive.Suggestion
                className="suggestion suggestion--card"
                prompt={suggestion.prompt}
                send
                aria-describedby={
                  preview ? `suggestion-desc-${index}` : undefined
                }
              >
                {PILL_ICONS[index % PILL_ICONS.length]}
                <span className="suggestion__copy">
                  <span className="suggestion__title">
                    {suggestion.title ?? suggestion.prompt}
                  </span>
                  {preview && (
                    <span
                      className="suggestion__description"
                      id={`suggestion-desc-${index}`}
                    >
                      Example: {preview}
                    </span>
                  )}
                </span>
              </ThreadPrimitive.Suggestion>
            </li>
          );
        })}
      </ul>
      <div className="composer__starters-aside">
        <button
          type="button"
          className="composer__starter--link"
          onClick={() => openPanel("landscape")}
        >
          <CompassIcon size={14} />
          Review the opportunity landscape
        </button>
      </div>
    </>
  );
}

/**
 * One row of the palette. It keeps itself visible: the highlighted command is
 * scrolled to with `block: "nearest"`, so the list moves as little as it can
 * and never hides the row the person is on.
 */
function PaletteOption({
  id,
  active,
  item,
  onHover,
  onChoose,
}: {
  id: string;
  active: boolean;
  item: PaletteItem;
  onHover: () => void;
  onChoose: () => void;
}) {
  const ref = useRef<HTMLButtonElement | null>(null);
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    if (!active) {
      return;
    }
    const element = ref.current;
    if (!element || typeof element.scrollIntoView !== "function") {
      return;
    }
    element.scrollIntoView({
      block: "nearest",
      behavior: reducedMotion ? "auto" : "smooth",
    });
  }, [active, reducedMotion]);

  const isRecents = item.group === "Recents";
  const isThread = item.destination.kind === "thread";
  const label = item.title;
  const command = isThread ? undefined : STUDIO_COMMANDS.find((c) => c.id === item.id);
  const description = !item.enabled && item.disabledReason
    ? item.disabledReason
    : item.description ??
      (isRecents
        ? "Recent destination"
        : command?.description ?? "");
  const commandName = isThread ? "thread" : isRecents ? item.id : command?.name ?? item.id;

  return (
    <button
      ref={ref}
      type="button"
      role="option"
      id={id}
      aria-selected={active}
      aria-disabled={!item.enabled}
      className={`palette__item${active ? " is-active" : ""}${!item.enabled ? " is-disabled" : ""}`}
      onMouseEnter={onHover}
      onClick={onChoose}
      disabled={!item.enabled}
    >
      <code className="palette__name">{commandName}</code>
      <span className="palette__text">
        <span className="palette__label">{label}</span>
        <span className="palette__description">{description}</span>
      </span>
    </button>
  );
}

export function CommandPalette({
  id,
  open,
  items,
  activeIndex,
  onHover,
  onChoose,
  onClose,
}: {
  /** Unique per composer: two composers can be mounted at once. */
  id: string;
  open: boolean;
  items: PaletteItem[];
  activeIndex: number;
  onHover: (index: number) => void;
  onChoose: (item: PaletteItem) => void;
  onClose?: () => void;
}) {
  if (!open) {
    return null;
  }

  // Group items by group, in the shared order the active-option id also uses.
  const sortedGroups = groupPaletteItems(items);

  return (
    // The mobile head (title + close button) sits outside the listbox: a
    // listbox may only own options, and the close button hoisted into it was
    // an axe `aria-required-children` violation.
    <div className="palette">
      {onClose ? (
        <div className="palette__mobile-head">
          <span className="palette__mobile-handle" aria-hidden="true" />
          <div className="palette__mobile-bar">
            <span className="palette__mobile-title">Commands</span>
            <button
              type="button"
              className="icon-button palette__close"
              aria-label="Close commands"
              onClick={onClose}
            >
              <CloseIcon size={16} />
            </button>
          </div>
        </div>
      ) : null}
      <div role="listbox" id={id} aria-label="Commands">
        {items.length ? (
          sortedGroups.map(([groupName, groupItems]) => (
            <div key={groupName} className="palette__group">
              <p className="palette__group-label">{groupName}</p>
              {groupItems.map((item, index) => (
                <PaletteOption
                  key={`${groupName}-${item.id}`}
                  id={`${id}-option-${groupName}-${index}`}
                  active={items.indexOf(item) === activeIndex}
                  item={item}
                  onHover={() => onHover(items.indexOf(item))}
                  onChoose={() => onChoose(item)}
                />
              ))}
            </div>
          ))
        ) : (
          <p className="palette__empty">
            No command matches. Type <code>/help</code> for the full list.
          </p>
        )}
      </div>
    </div>
  );
}

export function ConnectorChips() {
  const {
    connectorSuggestions,
    connectors,
    presets,
    dismissConnectorSuggestion,
    refreshConnectors,
  } = useStudio();

  if (connectorSuggestions.length === 0) {
    return null;
  }

  return (
    <div className="composer__suggestions" aria-label="Connector suggestions">
      {connectorSuggestions.map((id) => {
        const label = presets.find((preset) => preset.id === id)?.label ?? id;
        // A connection the store already holds is a state; one that was just
        // added is still a proposal (#698 D33).
        const persisted = (connectors ?? []).some(
          (connector) =>
            connector.name === id || connector.name.toLowerCase() === label.toLowerCase(),
        );
        return (
          <button
            key={id}
            type="button"
            className="composer__suggestion"
            aria-label={`Hide ${label}`}
            onClick={() => {
              dismissConnectorSuggestion(id);
              void refreshConnectors();
            }}
          >
            <span>{persisted ? `Connected to ${label}` : `Added ${label}`}</span>
            <span aria-hidden>✕</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * What the agent was told about the screen, so the person can see it, check it,
 * and take it back.
 *
 * Renders only when the canvas can name the selection: a chip for a record this
 * snapshot cannot read would be claiming something the store never said.
 */
export function ContextChip() {
  const { focusedSubject, focusedSubjectLabel, clearFocus, revealFocusedSubject } = useStudio();

  if (!focusedSubject || !focusedSubjectLabel) {
    return null;
  }

  return (
    <div className="composer__focus" role="status">
      <button
        type="button"
        className="composer__focus-chip"
        aria-label={`Looking at: ${focusedSubjectLabel}`}
        onClick={revealFocusedSubject}
      >
        <span>Looking at: {focusedSubjectLabel}</span>
      </button>
      <button
        type="button"
        className="quiet-action"
        aria-label="Stop telling the agent what you are looking at"
        onClick={clearFocus}
      >
        <span aria-hidden>✕</span>
      </button>
    </div>
  );
}

export function ComposerHint({
  trailing,
  minimal = false,
}: {
  trailing?: ReactNode;
  minimal?: boolean;
} = {}) {
  const { settings, llmHealth, brief } = useStudio();
  const offline = llmHealth.healthy === false;
  // The keycaps are the machine's, not ours: macOS prints ⌘ and ↵ where the
  // other desktops spell them out.
  const keys = shortcutLabels(detectPlatform());

  if (minimal && !offline) {
    return null;
  }

  if (minimal && offline) {
    return (
      <div className="composer__hint composer__hint--minimal">
        <LocalIntelligenceStatus />
      </div>
    );
  }

  return (
    <div className="composer__hint">
      <span>
        <kbd>{shortcutHint("escape")}</kbd> to focus · <kbd>{keys.send}</kbd> to send · <kbd>/</kbd> or{" "}
        <kbd>{keys.focus}</kbd> for commands
        {brief ? ` · ${brief.product_name || "your job"}` : ""}
      </span>
      <span className="composer__hint-end">
        {offline ? <LocalIntelligenceStatus /> : null}
        {trailing ??
          (offline ? null : <span className="composer__status">{settings.model_name}</span>)}
      </span>
    </div>
  );
}

/** Whether a draft should open the command palette. */
export function paletteOpenFor(value: string): boolean {
  return isCommandDraft(value);
}
