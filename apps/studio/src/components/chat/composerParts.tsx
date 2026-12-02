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
import { useAuiState } from "@assistant-ui/react";

import { isCommandDraft, STUDIO_COMMANDS } from "../../lib/commands";
import type { PaletteItem } from "../../lib/palette";
import { useReducedMotion } from "../../lib/useReducedMotion";
import { useStudio } from "../../state/StudioContext";
import { detectPlatform, shortcutLabels } from "../../updater/platform";
import { BoltIcon, CaptureIcon, CompassIcon, SparkIcon } from "../icons";

const PILL_ICONS: ReactNode[] = [
  <SparkIcon size={15} key="spark" />,
  <BoltIcon size={15} key="bolt" />,
  <CaptureIcon size={15} key="capture" />,
];

interface QuickPill {
  id: string;
  label: string;
  icon: ReactNode;
  run: () => void;
  preview?: string;
}

/**
 * The runtime's suggestions, pinned to the composer so they stay reachable
 * once the thread starts. What is offered here and what the thread knows are
 * the same store, so they cannot drift apart.
 */
export function SuggestionPills() {
  const { canvas, llmHealth, openPanel, sendMessage } = useStudio();
  const suggestions = useAuiState((state) => state.thread.suggestions);

  const jobs = canvas?.jobs.length ?? 0;

  const landscape =
    jobs > 0 && llmHealth.healthy === false
      ? {
          id: "capture",
          label: "Add what you heard",
          icon: <CaptureIcon size={15} />,
          run: () => openPanel("capture"),
        }
      : {
          id: "landscape",
          label: "Where to focus",
          icon: <CompassIcon size={15} />,
          run: () => openPanel("landscape"),
        };

  const cards: QuickPill[] = suggestions.map((suggestion, index) => ({
    id: `suggestion-${index}`,
    label: suggestion.title ?? suggestion.prompt,
    icon: PILL_ICONS[index % PILL_ICONS.length],
    run: () => void sendMessage(suggestion.prompt),
    preview: (suggestion as { artifact?: string }).artifact,
  }));

  return (
    <>
      <ul className="composer__starters" role="list" aria-label="Suggested next steps">
        {cards.map((card) => (
          <li key={card.id}>
            <button type="button" className="suggestion suggestion--card" onClick={card.run}>
              {card.icon}
              <div className="suggestion__copy">
                <div className="suggestion__title">{card.label}</div>
                {card.preview && (
                  <div className="suggestion__description">
                    <span className="suggestion__produces" aria-hidden="true">
                      Produces
                    </span>
                    <span className="sr-only">Example:</span> {card.preview}
                  </div>
                )}
              </div>
            </button>
          </li>
        ))}
      </ul>
      <button type="button" className="composer__starter--link" aria-label={landscape.label} onClick={landscape.run}>
        {landscape.icon} {landscape.label}
      </button>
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
  const label = item.title;
  const command = STUDIO_COMMANDS.find((c) => c.id === item.id);
  const description = isRecents ? "Recent destination" : command?.description ?? "";
  const commandName = isRecents ? item.id : command?.name ?? item.id;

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
}: {
  /** Unique per composer: two composers can be mounted at once. */
  id: string;
  open: boolean;
  items: PaletteItem[];
  activeIndex: number;
  onHover: (index: number) => void;
  onChoose: (item: PaletteItem) => void;
}) {
  if (!open) {
    return null;
  }

  // Group items by group
  const groups = new Map<string, PaletteItem[]>();
  for (const item of items) {
    const groupItems = groups.get(item.group) ?? [];
    groupItems.push(item);
    groups.set(item.group, groupItems);
  }

  // Sort groups by GROUP_ORDER
  const sortedGroups = Array.from(groups.entries()).sort(([a], [b]) => {
    const aRank = ["Recents", "Start", "Explore", "Act", "Studio"].indexOf(a);
    const bRank = ["Recents", "Start", "Explore", "Act", "Studio"].indexOf(b);
    return (aRank === -1 ? 99 : aRank) - (bRank === -1 ? 99 : bRank);
  });

  return (
    <div className="palette" role="listbox" id={id} aria-label="Commands">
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
  );
}

export function ConnectorChips() {
  const {
    connectorSuggestions,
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
        return (
          <button
            key={id}
            type="button"
            className="composer__suggestion"
            aria-label={`Added ${label}, dismiss`}
            onClick={() => {
              dismissConnectorSuggestion(id);
              void refreshConnectors();
            }}
          >
            <span>Added {label}</span>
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

export function ComposerHint({ trailing }: { trailing?: ReactNode } = {}) {
  const { settings, llmHealth, brief } = useStudio();
  const offline = llmHealth.healthy === false;
  // The keycaps are the machine's, not ours: macOS prints ⌘ and ↵ where the
  // other desktops spell them out.
  const keys = shortcutLabels(detectPlatform());

  return (
    <div className="composer__hint">
      <span>
        <kbd>{keys.focus}</kbd> to focus · <kbd>{keys.send}</kbd> to send · <kbd>/</kbd> for
        commands
        {brief ? ` · ${brief.product_name || "your job"}` : ""}
      </span>
      <span className="composer__hint-end">
        {offline ? <span className="composer__status is-offline">Local guidance</span> : null}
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
