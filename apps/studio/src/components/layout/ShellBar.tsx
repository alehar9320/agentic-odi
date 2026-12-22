import { useState, type RefObject } from "react";

import { PRODUCT_NAME } from "../../lib/brand";
import { useStudio } from "../../state/StudioContext";
import { PanelLeftIcon, PanelRightIcon, HomeIcon, SparkIcon, SearchIcon } from "../icons";
import { CapabilityPopover } from "../capabilities/CapabilityPopover";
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
}: {
  leftDrawerOpen: boolean;
  rightDrawerOpen: boolean;
  isMobile?: boolean;
  leftToggleRef?: RefObject<HTMLButtonElement | null>;
  onHome?: () => void;
  onToggleLeftDrawer: () => void;
  onToggleRightDrawer: () => void;
}) {
  const {
    unreadSignalCount,
    messages = [],
    streaming = false,
    setupOpen = false,
    customizeOpen = false,
    activePanel = null,
    capabilities = [],
    deviceStatus,
    closeCustomize,
    openPanel,
    openSetup,
    openSearch,
    recheckConnections,
  } = useStudio();
  const isOnHome =
    messages.length === 0 && !streaming && !setupOpen && !customizeOpen && activePanel === null;
  const showLeftToggle = !leftDrawerOpen || isMobile;
  const [capabilityOpen, setCapabilityOpen] = useState(false);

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
              title="Show navigation"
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
        <button
          type="button"
          className="studio-pill pill-works"
          onClick={() => setCapabilityOpen((open) => !open)}
          aria-label="What works here"
          aria-haspopup="dialog"
          aria-expanded={capabilityOpen}
          title="What works here — one answer for this device"
        >
          <SparkIcon size={15} />
          What works here
        </button>
        <CapabilityPopover
          capabilities={capabilities}
          checkedAt={deviceStatus ? deviceStatus.checkedAt : null}
          isOpen={capabilityOpen}
          onClose={() => setCapabilityOpen(false)}
          onOpenSettings={() => openPanel("settings")}
          onStartLocalService={() => {
            closeCustomize();
            openSetup();
          }}
          onRecheck={() => {
            void recheckConnections();
          }}
        />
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
          title={rightDrawerOpen ? "Hide details" : "Show details"}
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
