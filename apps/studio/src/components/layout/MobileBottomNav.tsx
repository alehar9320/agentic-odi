import { CaptureIcon, CompassIcon, HomeIcon, MoreIcon, TableIcon } from "../icons";

/**
 * The five primary destinations on a phone (#578, #579).
 *
 * The drawer is a sheet on mobile, so the destinations that matter most stay
 * one tap from the composer without opening it: Home, Records, Capture, Where
 * to focus, and More. More opens the drawer, which carries everything else
 * (new thread, what changed, edit context, the derived workbench rail, history,
 * settings), so no desktop destination is hidden — it is moved into the drawer.
 *
 * The bar is rendered only below the shell breakpoint; on desktop the drawer
 * and the workspace rail stay in place. The component owns no layout width:
 * the shell's column and the bar's placement come from the `.shell--mobile`
 * class and the stylesheet, and the breakpoint itself is `BREAKPOINTS` in
 * ../lib/breakpoints.
 */
export function MobileBottomNav({
  isMobile,
  homeActive,
  recordsActive,
  focusActive,
  moreExpanded,
  onHome,
  onRecords,
  onCapture,
  onFocus,
  onMore,
}: {
  isMobile: boolean;
  homeActive: boolean;
  recordsActive: boolean;
  focusActive: boolean;
  moreExpanded: boolean;
  onHome: () => void;
  onRecords: () => void;
  onCapture: () => void;
  onFocus: () => void;
  onMore: () => void;
}) {
  if (!isMobile) {
    return null;
  }

  return (
    <nav className="mobile-bottom-nav" aria-label="Primary">
      <button
        type="button"
        className={`mobile-bottom-nav__item${homeActive ? " is-active" : ""}`}
        aria-current={homeActive ? "page" : undefined}
        onClick={onHome}
      >
        <span className="mobile-bottom-nav__icon" aria-hidden="true">
          <HomeIcon size={20} />
        </span>
        <span className="mobile-bottom-nav__label">Home</span>
      </button>

      <button
        type="button"
        className={`mobile-bottom-nav__item${recordsActive ? " is-active" : ""}`}
        aria-current={recordsActive ? "page" : undefined}
        onClick={onRecords}
      >
        <span className="mobile-bottom-nav__icon" aria-hidden="true">
          <TableIcon size={20} />
        </span>
        <span className="mobile-bottom-nav__label">Records</span>
      </button>

      <button
        type="button"
        className="mobile-bottom-nav__item"
        aria-label="Capture a quote"
        aria-haspopup="dialog"
        onClick={onCapture}
      >
        <span className="mobile-bottom-nav__icon" aria-hidden="true">
          <CaptureIcon size={20} />
        </span>
        <span className="mobile-bottom-nav__label">Capture</span>
      </button>

      <button
        type="button"
        className={`mobile-bottom-nav__item${focusActive ? " is-active" : ""}`}
        aria-current={focusActive ? "page" : undefined}
        aria-label="Where to focus"
        onClick={onFocus}
      >
        <span className="mobile-bottom-nav__icon" aria-hidden="true">
          <CompassIcon size={20} />
        </span>
        <span className="mobile-bottom-nav__label">Focus</span>
      </button>

      <button
        type="button"
        className="mobile-bottom-nav__item"
        aria-label="More"
        aria-expanded={moreExpanded}
        aria-controls="studio-left-drawer"
        onClick={onMore}
      >
        <span className="mobile-bottom-nav__icon" aria-hidden="true">
          <MoreIcon size={20} />
        </span>
        <span className="mobile-bottom-nav__label">More</span>
      </button>
    </nav>
  );
}
