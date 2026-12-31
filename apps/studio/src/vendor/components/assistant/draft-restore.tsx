// vendored: https://r.assistant-ui.com/elements-draft-restore.json — MIT — retrieved 2026-11-30 — local edits: replaced shadcn/Tailwind surface utilities with Studio .aui-draft-restore classes while preserving DraftRestore props and Restore/Discard controls; savedAt accepts a React node so a caller can render a semantic <time>
"use client";

import type { ComponentProps, ReactNode } from "react";
import { PencilLineIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export function DraftRestore({
  draft,
  savedAt,
  onRestore,
  onDiscard,
  className,
  ...props
}: Omit<
  ComponentProps<"div">,
  "children" | "draft" | "savedAt" | "onRestore" | "onDiscard"
> & {
  draft: string;
  savedAt: ReactNode;
  onRestore?: () => void;
  onDiscard?: () => void;
}) {
  return (
    <div
      data-slot="draft-restore"
      className={cn("aui-draft-restore", className)}
      {...props}
    >
      <PencilLineIcon className="aui-draft-restore__icon" aria-hidden="true" />
      <div className="aui-draft-restore__copy">
        <span className="aui-draft-restore__preview">{draft}</span>
        <span className="aui-draft-restore__meta">unsent draft · {savedAt}</span>
      </div>
      <button
        type="button"
        onClick={onRestore}
        className="aui-draft-restore__restore"
      >
        Restore
      </button>
      <button
        type="button"
        aria-label="Discard the draft"
        onClick={onDiscard}
        className="aui-draft-restore__discard"
      >
        <XIcon className="aui-draft-restore__close-icon" aria-hidden="true" />
      </button>
    </div>
  );
}
