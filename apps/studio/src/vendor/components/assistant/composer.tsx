// vendored: https://r.assistant-ui.com/elements-composer.json — MIT — retrieved 2026-12-20 — local edits: kept only ComposerBar and ComposerActions, the shell/actions family the thread composer needs; the registry's menu, voice, context, attachment-chip and model-item pieces are dropped because the Studio owns its slash palette, dictation, model picker and usage display; the registry's shadcn/Tailwind surface utilities are replaced with the Studio composer classes so the visual baseline is preserved; props, data-slot markers, drag-active passthrough and composition are unchanged.
// Ledger entry: apps/studio/vendor.lock.json. Refresh with the assistant-ui CLI,
// then restore any dropped section; src/vendor/ledger.test.ts fails if the two
// drift apart.

import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

/**
 * The composer bar, copied from assistant-ui's `elements-composer` Element.
 *
 * The Element is a copy-in over the composer primitives: it owns the shell the
 * input and the actions sit in. The Studio keeps its own runtime, its own
 * attachments, queue, quote and dictation, so this copy is the shell only and
 * hands the product controls in through its children. Nothing here reads the
 * Studio store or the sidecar.
 *
 * The registry's paper surface is replaced by the Studio's `composer__shell`
 * class: the Element owns the composition and the drag marker, the Studio owns
 * the look, so a theme change cannot drift the two apart.
 */
export function ComposerBar({
  dragActive = false,
  className,
  ...props
}: ComponentProps<"div"> & { dragActive?: boolean }) {
  return (
    <div
      data-slot="composer-bar"
      data-drag-active={dragActive || undefined}
      className={cn("w-full", className)}
      {...props}
    />
  );
}

/**
 * The actions row, copied from assistant-ui's `elements-composer` Element.
 *
 * It is the right-hand cluster the Element lays out beside the input; the
 * Studio keeps its primitive controls (dictate, attach, send/cancel) inside it
 * so the runtime owns sending and stopping.
 */
export function ComposerActions({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="composer-actions"
      className={cn("flex items-center", className)}
      {...props}
    />
  );
}