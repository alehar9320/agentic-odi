/**
 * The shared Sheet primitive: full-width sides, the 90dvh bottom cap, safe-area
 * insets, the 44 px close target, and non-chained overscroll.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Sheet, SheetContent, SheetTitle } from "./sheet";

function Harness({ side }: { side: "left" | "right" | "top" | "bottom" }) {
  return (
    <Sheet open>
      <SheetContent side={side} aria-label="Test sheet">
        <SheetTitle asChild>
          <span>Test sheet</span>
        </SheetTitle>
        <p>Sheet body</p>
      </SheetContent>
    </Sheet>
  );
}

describe("Sheet", () => {
  it("defaults a side sheet to full width on phones", () => {
    render(<Harness side="right" />);

    const sheet = screen.getByRole("dialog", { name: "Test sheet" });
    expect(sheet).toHaveClass("w-full", "sm:max-w-sm");
    expect(sheet).not.toHaveClass("w-3/4");
  });

  it("caps a bottom sheet to the dynamic viewport with a bottom safe-area inset", () => {
    render(<Harness side="bottom" />);

    const sheet = screen.getByRole("dialog", { name: "Test sheet" });
    expect(sheet).toHaveClass("max-h-[90dvh]");
    expect(sheet).toHaveClass("rounded-t-[var(--radius-lg)]");
    expect(sheet).toHaveClass("pb-[env(safe-area-inset-bottom,0px)]");
  });

  it("gives the close button a 44 by 44 touch target", () => {
    render(<Harness side="right" />);

    expect(screen.getByRole("button", { name: "Close" })).toHaveClass(
      "min-h-11",
      "min-w-11",
    );
  });

  it("scrolls its content without chaining overscroll to the page", () => {
    render(<Harness side="right" />);

    expect(screen.getByText("Sheet body").parentElement).toHaveClass(
      "overscroll-contain",
    );
  });
});