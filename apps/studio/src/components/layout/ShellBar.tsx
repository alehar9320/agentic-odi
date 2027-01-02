import { useState, type RefObject } from "react";

import { shortcutHint } from "../../lib/shortcuts";
import { useAppUpdate } from "../../lib/swUpdate";
import { useStudio } from "../../state/StudioContext";
import { useUpdateSnapshotOptional } from "../../updater";
import {
  AlertIcon,
  MenuIcon,
  PanelRightIcon,
  SearchIcon,
  SparkIcon,
} from "../icons";
import { ActivityCentre } from "../activity/ActivityCentre";
import { CapabilityPopover } from "../capabilities/CapabilityPopover";
import { selectUpdateIndicator, UpdateIndicator } from "./UpdateIndicator";
import { ViewsMenu } from "./ViewsMenu";

/**
 * Minimal center-stage chrome: the Left Navigation Drawer toggle (mobile only;
 * desktop has the drawer rail) and the Right Detail Drawer toggle. All
 * navigation, including Home, lives in LeftDrawer.
 */
export function ShellBar({
  leftDrawerOpen,
  rightDrawerOpen,
  isMobile = false,
  leftToggleRef,
  onToggleLeftDrawer,
  onToggleRightDrawer,
  onOpenPalette,
}: {
  leftDrawerOpen: boolean;
  rightDrawerOpen: boolean;
  isMobile?: boolean;
  leftToggleRef?: RefObject<HTMLButtonElement | null>;
  onToggleLeftDrawer: () => void;
  onToggleRightDrawer: () => void;
  onOpenPalette?: () => void;
}) {
  const {
    unreadSignalCount,
    openSearch,
    capabilities = [],
    deviceStatus,
    closeCustomize,
    openPanel,
    openSetup,
    recheckConnections,
  } = useStudio();
  const [activityOpen, setActivityOpen] = useState(false);
  const appUpdate = useAppUpdate();
  const desktopSnapshot = useUpdateSnapshotOptional();
  const update = selectUpdateIndicator(desktopSnapshot, appUpdate.ready);
  const hasUnavailableCapability = capabilities.some(
    (capability) => capability.status === "unavailable",
  );
  const attentionReason =
    unreadSignalCount > 0
      ? `${unreadSignalCount} new ${unreadSignalCount === 1 ? "notification" : "notifications"}`
      : update !== null
        ? update.kind === "ready"
          ? "update ready"
          : "update needs attention"
        : hasUnavailableCapability
          ? "capability unavailable"
          : "";
  const menuLabel = attentionReason ? `Open menu, ${attentionReason}` : "Open menu";
  const showAttentionDot = attentionReason !== "";
  // On desktop the toggle lives in the drawer rail so Home and the toggle keep
  // one place; the bar only carries it where there is no rail.
  const showLeftToggle = isMobile;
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
              aria-label={menuLabel}
              aria-expanded={leftDrawerOpen}
              aria-controls={leftDrawerOpen ? "studio-left-drawer" : undefined}
              aria-keyshortcuts="Control+B Meta+B"
              title={attentionReason ? menuLabel : `Open menu (${shortcutHint("toggle-left")})`}
              onClick={onToggleLeftDrawer}
            >
              <MenuIcon size={18} />
              {showAttentionDot && <span className="drawer__menu-dot" aria-hidden="true" />}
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
        {!isMobile && (
          <>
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
              className="icon-button bar__activity"
              aria-label={activityOpen ? "Close activity centre" : "Open activity centre"}
              aria-expanded={activityOpen}
              title="Activity centre"
              onClick={() => setActivityOpen((open) => !open)}
            >
              <AlertIcon size={17} />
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
          </>
        )}
        {!isMobile && (
          <>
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
          </>
        )}
      </div>

      {/* Live region stays mounted in the center bar so unread count updates
          announce even while the left drawer is collapsed. */}
      <p className="sr-only" role="status" aria-live="polite">
        {unreadSignalCount > 0
          ? `${unreadSignalCount} new ${unreadSignalCount === 1 ? "notification" : "notifications"}`
          : ""}
      </p>
      {activityOpen && (
        <ActivityCentre open={activityOpen} onClose={() => setActivityOpen(false)} />
      )}
    </header>
  );
}
