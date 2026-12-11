import { useStudio } from "../../state/StudioContext";
import type { WorkspacePanelId } from "../../types";
import { CompassIcon, FileIcon, HomeIcon, RouteIcon, TableIcon } from "../icons";

export interface MobileTabBarProps {
  onSelectChat: () => void;
  onSelectPanel: (id: WorkspacePanelId) => void;
  onOpenViews: () => void;
  viewsOpen?: boolean;
}

const PRIMARY_LENS_IDS = new Set<WorkspacePanelId>(["landscape", "jobmap", "brief"]);

/**
 * Persistent mobile bottom tab bar (max-width: 1023px).
 *
 * Keeps the core ODI discovery loop — Chat, Focus, Job Map, Brief, and Views —
 * within one-handed thumb reach without competing with the top bar.
 */
export function MobileTabBar({
  onSelectChat,
  onSelectPanel,
  onOpenViews,
  viewsOpen = false,
}: MobileTabBarProps) {
  const { activePanel, unreadSignalCount } = useStudio();

  const isChatActive = activePanel === null && !viewsOpen;
  const isFocusActive = activePanel === "landscape";
  const isJobMapActive = activePanel === "jobmap";
  const isBriefActive = activePanel === "brief";
  const isViewsActive =
    viewsOpen || (activePanel !== null && !PRIMARY_LENS_IDS.has(activePanel));

  return (
    <nav className="mobile-tab-bar" aria-label="Primary navigation">
      <button
        type="button"
        className={`mobile-tab-bar__item${isChatActive ? " is-active" : ""}`}
        aria-current={isChatActive ? "page" : undefined}
        onClick={onSelectChat}
      >
        <span className="mobile-tab-bar__icon" aria-hidden="true">
          <HomeIcon size={18} filled={isChatActive} />
        </span>
        <span className="mobile-tab-bar__label">Chat</span>
      </button>

      <button
        type="button"
        className={`mobile-tab-bar__item${isFocusActive ? " is-active" : ""}`}
        aria-current={isFocusActive ? "page" : undefined}
        onClick={() => onSelectPanel("landscape")}
      >
        <span className="mobile-tab-bar__icon" aria-hidden="true">
          <CompassIcon size={18} />
        </span>
        <span className="mobile-tab-bar__label">Focus</span>
      </button>

      <button
        type="button"
        className={`mobile-tab-bar__item${isJobMapActive ? " is-active" : ""}`}
        aria-current={isJobMapActive ? "page" : undefined}
        onClick={() => onSelectPanel("jobmap")}
      >
        <span className="mobile-tab-bar__icon" aria-hidden="true">
          <RouteIcon size={18} />
        </span>
        <span className="mobile-tab-bar__label">Job Map</span>
      </button>

      <button
        type="button"
        className={`mobile-tab-bar__item${isBriefActive ? " is-active" : ""}`}
        aria-current={isBriefActive ? "page" : undefined}
        onClick={() => onSelectPanel("brief")}
      >
        <span className="mobile-tab-bar__icon" aria-hidden="true">
          <FileIcon size={18} />
        </span>
        <span className="mobile-tab-bar__label">Brief</span>
      </button>

      <button
        type="button"
        className={`mobile-tab-bar__item${isViewsActive ? " is-active" : ""}`}
        aria-current={isViewsActive ? "page" : undefined}
        aria-label={
          unreadSignalCount > 0
            ? `Views, ${unreadSignalCount} unread`
            : "Views"
        }
        onClick={onOpenViews}
      >
        <span className="mobile-tab-bar__icon" aria-hidden="true">
          <TableIcon size={18} />
          {unreadSignalCount > 0 ? <span className="mobile-tab-bar__dot" /> : null}
        </span>
        <span className="mobile-tab-bar__label">Views</span>
      </button>
    </nav>
  );
}
