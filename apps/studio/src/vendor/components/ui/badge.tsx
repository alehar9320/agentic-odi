// vendored: https://r.assistant-ui.com/badge.json — MIT — retrieved 2026-11-27 — local edits: kept only the span with Studio .aui-badge classes; dropped unused variants, asChild, cva and radix Slot imports
import type * as React from "react";
import { cn } from "@/lib/utils";

export function Badge({ className, ...props }: React.ComponentProps<"span">) {
  return <span data-slot="badge" className={cn("aui-badge", className)} {...props} />;
}
