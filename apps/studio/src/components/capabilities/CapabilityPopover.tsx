import { useEffect, useRef, useState } from "react";

import {
  capabilityCatalogue,
  type Capability,
  type CapabilityId,
} from "../../bff/capabilities/registry";
import { dialogOpen } from "../../lib/composerFocus";
import { focusableWithin } from "../../lib/useFocusTrap";
import { useStudio } from "../../state/StudioContext";
import { SignalIcon } from "../icons";

export type CapabilityState = "works" | "needs-model" | "needs-service" | "unknown";

export interface CapabilityRow {
  id: CapabilityId;
  label: string;
  description: string;
  state: CapabilityState;
  /** The one word this surface says for the state. */
  word: string;
  /** Why the state is what it is: a probe's own reason, else the description. */
  reason: string;
}

const WORD_FOR_STATE: Record<CapabilityState, string> = {
  works: "Works here",
  "needs-model": "Needs a model",
  "needs-service": "Needs the local service",
  unknown: "Unknown — not checked yet",
};

/**
 * What each capability needs when a probe says it is unavailable. The three
 * `none` capabilities are local and always present; if one is somehow absent we
 * say Unknown rather than name a requirement the registry does not model.
 */
const REQUIREMENT: Record<CapabilityId, "none" | "model" | "service"> = {
  "local-data": "none",
  "local-memory": "none",
  "deterministic-assistant": "none",
  "browser-model": "model",
  "endpoint-model": "model",
  "sidecar-llm": "service",
  "sidecar-connectors": "service",
  "sidecar-mcp": "service",
  "sidecar-import": "service",
};

function stateFor(id: CapabilityId, probed: Capability | undefined): CapabilityState {
  // A capability no probe has reached, or whose probe threw, is unknown, never
  // working and never a missing requirement.
  if (!probed || probed.failed) return "unknown";
  if (probed.status === "available") return "works";
  // A probe can answer "unknown" itself — configured, but not proven (#515).
  // That is not a failed probe, so it may not be turned into a requirement.
  if (probed.status === "unknown") return "unknown";
  const requirement = REQUIREMENT[id];
  if (requirement === "model") return "needs-model";
  if (requirement === "service") return "needs-service";
  return "unknown";
}

/** One row per capability the registry models, in registry order. */
export function describeCapabilities(capabilities: Capability[]): CapabilityRow[] {
  return capabilityCatalogue.map((entry) => {
    const probed = capabilities.find((capability) => capability.id === entry.id);
    const state = stateFor(entry.id, probed);
    return {
      ...entry,
      state,
      word: WORD_FOR_STATE[state],
      reason: probed?.reason ?? entry.description,
    };
  });
}

/**
 * One quiet control that answers "what works here". It reads the capability
 * registry — the single source of capability truth — and says each capability's
 * state in words, so the answer is not scattered across banners. It carries no
 * badge and no red dot: the state lives in the label text alone.
 */
export function CapabilityPopover() {
  const { capabilities, openSetup, refreshCapabilities } = useStudio();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const rows = describeCapabilities(capabilities ?? []);
  const probeFailed = (capabilities ?? []).some((capability) => capability.failed === true);
  const needsService = rows.some((row) => row.state === "needs-service");

  useEffect(() => {
    if (!open) {
      return;
    }
    const dialog = dialogRef.current;
    if (dialog) {
      const firstControl = focusableWithin(dialog)[0];
      (firstControl ?? dialog).focus();
    }
    function onPointerDown(event: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        // A real modal above this popover owns its own Escape.
        if (dialogOpen()) {
          return;
        }
        // Stop Escape in capture phase so the shell's window listener cannot
        // also stop a streaming reply or move focus to the composer.
        event.stopPropagation();
        event.stopImmediatePropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  return (
    <div className="bar__menu" ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className="icon-button"
        aria-label="What works here"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="What works here"
        onClick={() => setOpen((value) => !value)}
      >
        <SignalIcon size={17} />
      </button>
      {open && (
        <div
          ref={dialogRef}
          className="bar__menu-list capability-popover"
          role="dialog"
          aria-label="What works here"
          tabIndex={-1}
        >
          <p className="capability-popover__title">What works here</p>
          <ul className="capability-popover__list">
            {rows.map((row) => (
              <li key={row.id} className="capability-popover__row">
                <span className="capability-popover__label">{row.label}</span>
                <span className="capability-popover__word">{row.word}</span>
                <span className="capability-popover__reason">{row.reason}</span>
              </li>
            ))}
          </ul>
          {probeFailed ? (
            <button
              type="button"
              className="capability-popover__action"
              onClick={() => void refreshCapabilities()}
            >
              Retry
            </button>
          ) : needsService ? (
            <button
              type="button"
              className="capability-popover__action"
              onClick={() => {
                setOpen(false);
                openSetup();
              }}
            >
              Start the local service
            </button>
          ) : null}
        </div>
      )}
    </div>
  );
}
