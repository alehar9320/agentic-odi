// vendored: https://r.assistant-ui.com/thread-list.json — MIT — retrieved 2026-12-21 from the assistant-ui registry (issue #997) — local edits: only the item presentation is kept (the list item root, its trigger, the title line, the running spinner, and a slot for the row's own actions); the Element's search box, day grouping, skeleton, load-more, rename input, and more-menu are dropped because the Studio drawer already owns grouping, rename, delete and ordering through its own store and `ThreadListPrimitive`; shadcn/tailwind classes are replaced with the drawer's existing `bar__history-*` and `drawer__thread-*` classes so it styles through `mainstage.css`; the title, the meta line, the active state, the trigger ref and the actions arrive as props rather than being read from the runtime, so the Studio store stays the one authority on which thread is current; the meta line is a React node so a caller can render a semantic <time>.
// Ledger entry: apps/studio/vendor.lock.json. Refresh with the assistant-ui CLI,
// then restore the dropped sections; src/vendor/ledger.test.ts fails if the two
// drift apart.

import type { Ref } from "react";

import { ThreadListItemPrimitive } from "@assistant-ui/react";

/**
 * One recent-conversation row, copied from assistant-ui's `thread-list` Element.
 *
 * The Element's item is a `ThreadListItemPrimitive.Root` holding a trigger (the
 * title, plus a spinner while the thread runs) and a more-menu. The drawer keeps
 * its own rename field, its own delete confirmation, and its own actions, so
 * this copy keeps the item frame and hands those surfaces in through props and
 * an `actions` slot. Nothing here reads the Studio store or the sidecar.
 */
export type ThreadListSidebarItemProps = {
  /** The row's visible title. */
  title: string;
  /** A second line of quiet detail (the drawer's time and turn count). */
  meta?: React.ReactNode;
  /** Whether this row is the thread on screen. */
  current?: boolean;
  /** The ref the drawer focuses when the list opens on the active thread. */
  triggerRef?: Ref<HTMLButtonElement>;
  /** Choosing the row. */
  onSelect: () => void;
  /** The row's own rename and delete controls. */
  actions?: React.ReactNode;
};

export function ThreadListSidebarItem({
  title,
  meta,
  current = false,
  triggerRef,
  onSelect,
  actions,
}: ThreadListSidebarItemProps) {
  return (
    <ThreadListItemPrimitive.Root className="drawer__thread-item">
      <ThreadListItemPrimitive.Trigger
        ref={triggerRef}
        type="button"
        className="bar__menu-item bar__history-item drawer__thread-trigger"
        aria-current={current ? "true" : undefined}
        onClick={onSelect}
      >
        <span className="bar__history-title">
          <ThreadListItemPrimitive.Title fallback={title} />
        </span>
        {meta ? <span className="bar__history-meta">{meta}</span> : null}
      </ThreadListItemPrimitive.Trigger>
      {actions ? <div className="drawer__row-actions">{actions}</div> : null}
    </ThreadListItemPrimitive.Root>
  );
}
