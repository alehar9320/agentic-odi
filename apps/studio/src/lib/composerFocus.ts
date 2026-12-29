/**
 * One shortcut, one composer.
 *
 * The shell owns the keys that reach the composer from anywhere (⌘/Ctrl+K,
 * `/`, and the Escape that has nowhere else to go). It cannot hold a ref to a
 * textarea it does not render, so the composer that is on stage registers how
 * to take the caret here instead. The listener then exists once per page, not
 * once per composer, and a page with two of them still moves the caret into
 */

import type { StudioCommand } from "./commands";

export interface ComposerHandle {
  /** Put the caret in the composer's textarea. */
  focus: () => void;
  /** Focus the composer with `/` already typed, so the palette is open. */
  startCommand: () => void;
}

let current: ComposerHandle | null = null;
const composerListeners = new Set<() => void>();

function notifyComposerListeners() {
  for (const listener of composerListeners) {
    listener();
  }
}

/**
 * Make `handle` the composer the shortcuts reach. Returns the cleanup that
 * gives the slot back — and only if this handle still holds it, so unmounting
 * an old composer cannot disconnect the one that replaced it.
 */
export function registerComposer(handle: ComposerHandle): () => void {
  current = handle;
  notifyComposerListeners();
  return () => {
    if (current === handle) {
      current = null;
      notifyComposerListeners();
    }
  };
}

export function hasComposer(): boolean {
  return current !== null;
}

export function subscribeComposer(listener: () => void): () => void {
  composerListeners.add(listener);
  return () => {
    composerListeners.delete(listener);
  };
}

export function focusComposer(): boolean {
  if (!current) {
    return false;
  }
  current.focus();
  return true;
}

export function startComposerCommand(): boolean {
  if (!current) {
    return false;
  }
  current.startCommand();
  return true;
}

/**
 * Whether a modal is on screen. A dialog owns the keyboard while it is open,
 * so a shell shortcut must not reach behind it to the page it covers.
 */
export function dialogOpen(): boolean {
  return (
    typeof document !== "undefined" &&
    document.querySelector('[aria-modal="true"]') !== null
  );
}

export type StudioCommandRunner = (command: StudioCommand) => void;

let commandRunner: StudioCommandRunner | null = null;

/**
 * Make `runner` the one the global palette invokes. The runner lives on the
 * stage that owns the canvas, so a view without that stage (Customize, setup)
 * leaves the command destinations disabled instead of running them against a
 * store the person cannot see.
 */
export function registerCommandRunner(runner: StudioCommandRunner): () => void {
  commandRunner = runner;
  return () => {
    if (commandRunner === runner) {
      commandRunner = null;
    }
  };
}

export function hasCommandRunner(): boolean {
  return commandRunner !== null;
}

/** Returns whether a runner was registered and the command ran. */
export function runStudioCommand(command: StudioCommand): boolean {
  if (!commandRunner) {
    return false;
  }
  commandRunner(command);
  return true;
}
