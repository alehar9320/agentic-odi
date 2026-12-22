import type { RefObject } from "react";

import { PRODUCT_NAME } from "../../lib/brand";
import { shortcutHint } from "../../lib/shortcuts";
import { useStudio } from "../../state/StudioContext";
import { PanelLeftIcon, PanelRightIcon, HomeIcon, SearchIcon } from "../icons";
import { UpdateIndicator } from "./UpdateIndicator";
import { ViewsMenu } from "./ViewsMenu";

/**
 * Minimal center-stage chrome: toggles for the Left Navigation Drawer (when
 * collapsed or on mobile) and the Right Detail Drawer. All navigation lives in
 * LeftDrawer.
 */
export function ShellBar({
  leftDrawerOpen,
  rightDrawerOpen,
  isMobile = false,
  leftToggleRef,
  onHome,
  onToggleLeftDrawer,
  onToggleRightDrawer,
  onOpenPalette,
}: {
  leftDrawerOpen: boolean;
  rightDrawerOpen: boolean;
  isMobile?: boolean;
  leftToggleRef?: RefObject<HTMLButtonElement | null>;
  onHome?: () => void;
  onToggleLeftDrawer: () => void;
  onToggleRightDrawer: () => void;
  onOpenPalette?: () => void;
}) {
  const {
    unreadSignalCount,
    messages = [],
    streaming = false,
    setupOpen = false,
    customizeOpen = false,
    activePanel = null,
    openSearch,
  } = useStudio();
  const isOnHome =
    messages.length === 0 && !streaming && !setupOpen && !customizeOpen && activePanel === null;
  const showLeftToggle = !leftDrawerOpen || isMobile;

  return (
    <header className="bar bar--minimal">
      <div className="bar__left">
        {showLeftToggle && (
          <>
            <button
              ref={leftToggleRef}
              type="button"
              className="icon-button"
              data-tour="nav-toggle"
              aria-label="Show navigation"
              aria-expanded={leftDrawerOpen}
              aria-controls={leftDrawerOpen ? "studio-left-drawer" : undefined}
              aria-keyshortcuts="Control+B Meta+B"
              title={`Show navigation (${shortcutHint("toggle-left")})`}
              onClick={onToggleLeftDrawer}
            >
              <PanelLeftIcon size={17} />
            </button>
            <button
              type="button"
              className={`bar__brand${isOnHome ? " is-active" : ""}`}
              onClick={onHome}
              aria-label={`${PRODUCT_NAME}, go to home`}
              aria-current={isOnHome ? "page" : undefined}
              title="Home"
            >
              <span className="brand__mark" aria-hidden="true">
                <HomeIcon size={18} filled={isOnHome} />
              </span>
            </button>
          </>
        )}
      </div>

      <div className="bar__right">
        {!isMobile && onOpenPalette && (
          <button
            type="button"
            className="bar__palette-trigger"
            aria-label="Jump to… — open command palette"
            aria-keyshortcuts="Control+K Meta+K"
            title={`Command palette (${shortcutHint("palette")})`}
            onClick={onOpenPalette}
          >
            <SearchIcon size={13} />
            <span className="bar__palette-label">Jump to…</span>
            <kbd className="bar__palette-kbd" aria-hidden="true">
              {shortcutHint("palette")}
            </kbd>
          </button>
        )}
        <button
          type="button"
          className="icon-button bar__search"
          onClick={openSearch}
          aria-label="Search everything"
          aria-keyshortcuts="Control+Shift+F Meta+Shift+F"
          title="Search everything (Ctrl/Cmd+Shift+F)"
        >
          <SearchIcon size={17} />
        </button>
        <UpdateIndicator />
        <div data-tour="views-menu">
          <ViewsMenu />
        </div>
        <button
          type="button"
          className={`icon-button${rightDrawerOpen ? " is-active" : ""}`}
          aria-label={rightDrawerOpen ? "Hide details panel" : "Show details panel"}
          aria-expanded={rightDrawerOpen}
          aria-controls={rightDrawerOpen ? "studio-right-drawer" : undefined}
          aria-keyshortcuts="Control+. Meta+."
          title={`${rightDrawerOpen ? "Hide details" : "Show details"} (${shortcutHint("toggle-right")})`}
          onClick={onToggleRightDrawer}
        >
          <PanelRightIcon size={17} />
        </button>
      </div>

      {/* Live region stays mounted in the center bar so unread count updates
          announce even while the left drawer is collapsed. */}
      <p className="sr-only" role="status" aria-live="polite">
        {unreadSignalCount > 0
          ? `${unreadSignalCount} new ${unreadSignalCount === 1 ? "notification" : "notifications"}`
          : ""}
      </p>
    </header>
  );
}
