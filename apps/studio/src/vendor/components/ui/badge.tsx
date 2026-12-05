// vendored: https://r.assistant-ui.com/badge.json — MIT — retrieved 2026-11-27 — local edits: adapted Tailwind color classes to Studio .aui-badge classes using existing theme tokens
import type * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";

import { cn } from "@/lib/utils";

const badgeVariants = cva("aui-badge", {
  variants: {
    variant: {
      default: "aui-badge--default",
      secondary: "aui-badge--secondary",
      destructive: "aui-badge--destructive",
      outline: "aui-badge--outline",
      ghost: "aui-badge--ghost",
      link: "aui-badge--link",
    },
  },
  defaultVariants: {
    variant: "default",
  },
});

function Badge({
  className,
  variant = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "span";

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  );
}

export { Badge, badgeVariants };
