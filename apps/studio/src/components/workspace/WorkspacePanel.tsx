import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { isEditableTarget } from "../../lib/commands";
import type { PanelImperativeHandle } from "react-resizable-panels";
import { ResizableHandle, ResizablePanel } from "@/components/ui/resizable";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useStudio } from "../../state/StudioContext";
import { useNavigationCounts, type CountedPanelId, type NavigationCounts } from "../../state/useNavigationCounts";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { CloseIcon, ExpandIcon, PanelRightIcon } from "../icons";
import { PanelBoundary } from "./PanelBoundary";
import type { WorkspacePanelId } from "../../types";
import { stepContextLine } from "./panelContext";
import { findPanel, SETTINGS_PANEL, WORKSPACE_PANELS, type PanelDefinition } from "./panels";

const MOBILE_QUERY = "(max-width: 1023px)";

/** The lens width the person last chose, so a reload reopens where they left it. */
const LENS_WIDTH_KEY = "studio.lensWidth";
const LENS_WIDTH_MIN = 360;
const LENS_WIDTH_MAX = 760;
const DEFAULT_LENS_WIDTH = 480;

function readLensWidth(): number | null {
  try {
    const raw = localStorage.getItem(LENS_WIDTH_KEY);
    if (raw === null) {
      return null;
    }
    const value = Number(raw);
    return Number.isFinite(value) && value >= LENS_WIDTH_MIN && value <= LENS_WIDTH_MAX
      ? value
      : null;
  } catch {
    return null;
  }
}

function writeLensWidth(value: number): void {
  try {
    localStorage.setItem(LENS_WIDTH_KEY, String(Math.round(value)));
  } catch {
    // A blocked store must not stop the resize from taking effect.
  }
}

/**
 * The lens body as its own component, so a lens that throws while rendering is
 * caught by the panel boundary instead of by the app.
 */
function PanelBody({ panel }: { panel: PanelDefinition }) {
  return <>{panel.render()}</>;
}

interface LensChromeProps {
  panel: PanelDefinition;
  conversationTitle: string;
  counts: NavigationCounts;
  onOpenPanel: (id: WorkspacePanelId) => void;
  /** The "Step 2 of 4 • Locate" line, when a real step backs it. */
  contextLine: string | null;
  onClose: () => void;
  onTalk: () => void;
  onExpand: () => void;
  expanded: boolean;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  bodyRef: React.RefObject<HTMLDivElement | null>;
  onScroll: () => void;
}

/**
 * The lens header, body, and foot. The same markup serves the docked panel and
 * the mobile sheet, so the two shells cannot drift apart.
 */
function LensChrome({
  panel,
  conversationTitle,
  counts,
  onOpenPanel,
  contextLine,
  onClose,
  onTalk,
  onExpand,
  expanded,
  headingRef,
  bodyRef,
  onScroll,
}: LensChromeProps) {
  return (
    <>
      <header className="lens__head">
        <nav className="lens__crumb" aria-label="Where you are">
          <span className="lens__crumb-thread">{conversationTitle}</span>
          <span className="lens__crumb-sep" aria-hidden="true">
            ›
          </span>
          <span className="lens__crumb-view" aria-current="page">
            {panel.label}
          </span>
        </nav>
        <div className="lens__heading">
          <span className="lens__icon" aria-hidden="true">
            {panel.icon}
          </span>
          <div className="lens__heading-text">
            {contextLine ? <p className="lens__context">{contextLine}</p> : null}
            <h2
              id={`lens-title-${panel.id}`}
              className="lens__title"
              tabIndex={-1}
              ref={headingRef}
            >
              {panel.title}
            </h2>
            <p className="lens__blurb">{panel.blurb}</p>
          </div>
        </div>
        {/* Every destination the registry knows, with the same count the rail
            prints. The open one is marked rather than dropped, so the row says
            where you are as well as where you can go (#324). */}
        <nav className="lens__views" aria-label="Workspace views">
          {WORKSPACE_PANELS.map((item) => {
            const current = item.id === panel.id;
            const count = counts[item.id as CountedPanelId];
            return (
              <button
                key={item.id}
                type="button"
                className={`lens__view${current ? " is-current" : ""}`}
                aria-current={current ? "page" : undefined}
                aria-label={typeof count === "number" ? `${item.label}, ${count}` : item.label}
                onClick={() => {
                  if (!current) {
                    onOpenPanel(item.id);
                  }
                }}
              >
                <span className="lens__view-icon" aria-hidden="true">
                  {item.icon}
                </span>
                {item.label}
                {typeof count === "number" ? (
                  <span className="lens__view-count">{count}</span>
                ) : null}
              </button>
            );
          })}
        </nav>
        <div className="lens__controls">
          <button
            type="button"
            className="icon-button"
            aria-label={expanded ? "Restore workspace view" : "Expand workspace view"}
            aria-pressed={expanded}
            title={expanded ? "Restore" : "Expand"}
            onClick={onExpand}
          >
            <ExpandIcon size={16} />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Close workspace view"
            title="Close"
            onClick={onClose}
          >
            <CloseIcon size={16} />
          </button>
        </div>
      </header>

      <div className="lens__body" ref={bodyRef} onScroll={onScroll}>
        <div className="lens__content">
          <PanelBoundary name={panel.id}>
            <PanelBody panel={panel} />
          </PanelBoundary>
        </div>
      </div>

      {panel.talk && (
        <footer className="lens__foot">
          <p className="lens__note">A lens on the conversation, not a separate place.</p>
          <button type="button" className="button button--block" onClick={onTalk}>
            {panel.talk.label}
          </button>
        </footer>
      )}
    </>
  );
}

/**
 * Empty Details state rendered when the right drawer is toggled open without an
 * active lens, offering direct quick-open controls for workspace views.
 */
function EmptyDetailsChrome({
  onOpenPanel,
  onClose,
  headingRef,
}: {
  onOpenPanel: (id: WorkspacePanelId) => void;
  onClose: () => void;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
}) {
  const quickPanels = [...WORKSPACE_PANELS, SETTINGS_PANEL];

  return (
    <>
      <div className="lens__head">
        <div className="lens__heading">
          <span className="lens__icon" aria-hidden="true">
            <PanelRightIcon size={16} />
          </span>
          <div className="lens__heading-text">
            <h2 id="lens-title-empty" className="lens__title" tabIndex={-1} ref={headingRef}>
              Details
            </h2>
            <p className="lens__blurb">
              Contextual views appear here when selected from the conversation or navigation.
            </p>
          </div>
        </div>
        <div className="lens__controls">
          <button
            type="button"
            className="icon-button"
            aria-label="Close workspace view"
            title="Close"
            onClick={onClose}
          >
            <CloseIcon size={16} />
          </button>
        </div>
      </div>

      <div className="lens__body">
        <div className="lens__content">
          <div className="lens__empty">
            <p className="lens__empty-note">
              Choose a workspace lens to inspect beside the conversation.
            </p>
            <div className="lens__empty-list">
              {quickPanels.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="lens__empty-item"
                  onClick={() => onOpenPanel(item.id)}
                >
                  <span className="lens__empty-icon" aria-hidden="true">
                    {item.icon}
                  </span>
                  <span className="lens__empty-meta">
                    <span className="lens__empty-label">{item.title}</span>
                    <span className="lens__empty-blurb">{item.blurb}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

/**
 * A lens on the conversation, not a place you go.
 *
 * On a wide screen it docks to the right as the second panel of the split, so
 * the separator resizes the lens and the thread together. On a narrow screen
 * there is no room for both, so it becomes a sheet over the thread. Both shells
 * come from the copied `resizable`/`sheet` primitives: focus trapping, Escape
 * handling, and sibling hiding are the primitive's job, not a bespoke DOM walk
 * (#407).
 */
export function WorkspacePanel({
  open = false,
  onClose,
  fallbackFocusRef,
}: {
  open?: boolean;
  onClose?: () => void;
  fallbackFocusRef?: React.RefObject<HTMLElement | null>;
} = {}) {
  const {
    activePanel,
    openPanel,
    closePanel,
    sendMessage,
    streaming = false,
    canvas,
    conversations = [],
    conversationId = null,
    detail,
  } = useStudio();
  const isMobile = useMediaQuery(MOBILE_QUERY);
  const panel = activePanel ? findPanel(activePanel) : null;
  const panelId = panel?.id ?? null;
  const isOpen = Boolean(panel) || open;
  const activeKey = panel?.id ?? (open ? "__empty__" : null);
  const handleClose = useCallback(() => {
    closePanel();
    onClose?.();
  }, [closePanel, onClose]);
  const contextLine = stepContextLine(detail, canvas);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  // The panel's imperative handle, so Expand can drive the split and the last
  // chosen width can be restored on mount.
  const panelRef = useRef<PanelImperativeHandle | null>(null);
  const [expanded, setExpanded] = useState(false);
  // The width to open at: the person's last choice, read once.
  const [chosenWidth] = useState(() => readLensWidth() ?? DEFAULT_LENS_WIDTH);
  // The width the person was on before Expand, so Restore returns there rather
  // than to the ceiling Expand itself just wrote.
  const preExpandWidthRef = useRef<number | null>(null);
  // Where each lens was left. The body remounts with the lens, so the position
  // has to outlive the DOM to come back with it — per panel, never global (#696).
  const scrollByPanel = useRef(new Map<WorkspacePanelId, number>());
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const prevMobileKeyRef = useRef<string | null>(null);
  const mobileOpenerRef = useRef<HTMLElement | null>(null);
  // Which element had focus when the panel opened, so closing the lens can
  // return focus there instead of stealing it for the composer (#696).
  // Never capture a textbox (a textarea or a text-type input) as the return
  // target — focus returning to a text field moves the caret, which is exactly
  // what this guard prevents.
  // A lens opens from the rail, a canvas card, a banner, or a slash command,
  // and the composer is autofocused: "whatever held focus" is the composer, not
  // the control the person used. Remember that control instead (#692).
  const isTextbox = (el: HTMLElement) =>
    el.tagName === "TEXTAREA" ||
    (el.tagName === "INPUT" &&
      ["text", "search", "url", "tel", "email", "password", ""].includes(
        (el as HTMLInputElement).type,
      ));
  const openerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    function rememberOpener(event: MouseEvent) {
      const target = event.target;
      const control =
        target instanceof Element ? target.closest("button, a[href], [role=button]") : null;
      openerRef.current = control instanceof HTMLElement ? control : null;
    }
    document.addEventListener("click", rememberOpener, true);
    return () => document.removeEventListener("click", rememberOpener, true);
  }, []);

  // ⌘[ / ⌘] workspace lens cycling when panel is open
  useEffect(() => {
    if (!panel || !WORKSPACE_PANELS.some((p) => p.id === panel.id)) {
      return;
    }
    const currentPanelId = panel.id;
    function onKeyDown(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) {
        return;
      }
      if (event.key !== "[" && event.key !== "]") {
        return;
      }
      if (isEditableTarget(event.target) || document.querySelector('[role="dialog"]:not(#studio-right-drawer)')) {
        return;
      }
      const currentIndex = WORKSPACE_PANELS.findIndex((p) => p.id === currentPanelId);
      if (currentIndex < 0) {
        return;
      }
      const delta = event.key === "]" ? 1 : -1;
      const next = WORKSPACE_PANELS[(currentIndex + delta + WORKSPACE_PANELS.length) % WORKSPACE_PANELS.length];
      event.preventDefault();
      openPanel(next.id);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [panel, openPanel]);

  // The header says where you are: the conversation this lens belongs to, and
  // the sibling lenses with the count each one holds (#324).
  const conversationTitle = useMemo(() => {
    // A lens on an unsaved thread still says where it is rather than showing a
    // blank crumb; a saved thread with no name says so instead of inventing one.
    if (!conversationId) {
      return "New conversation";
    }
    const current = conversations.find((item) => item.id === conversationId);
    return current?.title?.trim() || "Untitled conversation";
  }, [conversations, conversationId]);

  // The header and the rail print the same numbers because they read the same
  // derivation. A second counting pass here is how the two drifted apart: the
  // evidence lens lists stored evidence records, so counting outcomes that
  // carry a quote promised a number the lens never showed.
  const counts = useNavigationCounts();

  // On a wide screen the lens opens under the keyboard, so focus goes to the
  // heading and comes back to the control that opened it. The composer is
  // autofocused, so recording "whatever held focus" would pull the caret out
  // of the lens and into the thread on Escape; only a lens with no distinct
  // opener falls back to the previously focused element. The mobile sheet
  // keeps its own trap and return path; when transitioning between lenses inside
  // the already-open mobile sheet, move focus to the new heading (#696).
  useEffect(() => {
    if (!activeKey) {
      const target = returnFocusRef.current;
      returnFocusRef.current = null;
      prevMobileKeyRef.current = null;
      if (target?.isConnected && !isEditableTarget(target)) {
        target.focus();
      } else if (target && fallbackFocusRef?.current?.isConnected) {
        fallbackFocusRef.current.focus();
      }
      return;
    }
    if (isMobile) {
      if (prevMobileKeyRef.current === null) {
        const opener = openerRef.current;
        openerRef.current = null;
        const active = document.activeElement;
        mobileOpenerRef.current =
          opener ?? (active instanceof HTMLElement && !isTextbox(active) ? active : null);
      } else if (prevMobileKeyRef.current !== activeKey) {
        headingRef.current?.focus();
      }
      prevMobileKeyRef.current = activeKey;
      return;
    }
    prevMobileKeyRef.current = null;
    if (!returnFocusRef.current) {
      const opener = openerRef.current;
      openerRef.current = null;
      const active = document.activeElement;
      returnFocusRef.current =
        opener?.isConnected && opener !== headingRef.current
          ? opener
          : active instanceof HTMLElement && !isTextbox(active)
          ? active
          : null;
    }
    headingRef.current?.focus();
  }, [activeKey, isMobile, fallbackFocusRef]);

  // Escape closes the open lens and returns focus to its opener. Captured so it
  // never reaches the app-level handler. A running reply is the exception: Escape
  // stops the stream first and leaves the lens open, which is the order the app
  // shell promises (#324, #692).
  useEffect(() => {
    if (!isOpen) {
      return;
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || streaming) {
        return;
      }
      if (document.querySelector('[role="dialog"]:not(#studio-right-drawer)')) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      handleClose();
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isOpen, streaming, handleClose]);

  // A lens opens where it was left; a different lens starts at its top.
  useLayoutEffect(() => {
    if (!panelId) {
      return;
    }
    const body = bodyRef.current;
    if (!body) {
      return;
    }
    body.scrollTop = scrollByPanel.current.get(panelId) ?? 0;
  }, [panelId]);

  function rememberWidth(size: { inPixels: number }) {
    // Expand writes the ceiling into the same store, so only a resize the
    // person made while not expanded is remembered as their chosen width.
    if (!expanded) {
      writeLensWidth(size.inPixels);
    }
  }

  function toggleExpand() {
    const handle = panelRef.current;
    if (!handle) {
      return;
    }
    if (expanded) {
      handle.resize(preExpandWidthRef.current ?? chosenWidth);
    } else {
      preExpandWidthRef.current = handle.getSize().inPixels;
      handle.resize(LENS_WIDTH_MAX);
    }
    setExpanded((value) => !value);
  }

  function resetWidth() {
    panelRef.current?.resize(DEFAULT_LENS_WIDTH);
    setExpanded(false);
    preExpandWidthRef.current = null;
    writeLensWidth(DEFAULT_LENS_WIDTH);
  }

  function rememberScroll() {
    const body = bodyRef.current;
    if (!body || !panelId) {
      return;
    }
    scrollByPanel.current.set(panelId, body.scrollTop);
  }

  function talk() {
    if (!panel?.talk) {
      return;
    }
    handleClose();
    void sendMessage(panel.talk.intent);
  }

  const chrome = panel ? (
    <LensChrome
      panel={panel}
      conversationTitle={conversationTitle}
      counts={counts}
      onOpenPanel={openPanel}
      contextLine={contextLine}
      onClose={handleClose}
      onTalk={talk}
      onExpand={toggleExpand}
      expanded={expanded}
      headingRef={headingRef}
      bodyRef={bodyRef}
      onScroll={rememberScroll}
    />
  ) : open ? (
    <EmptyDetailsChrome onOpenPanel={openPanel} onClose={handleClose} headingRef={headingRef} />
  ) : null;

  // The sheet stays mounted while the lens is closed so the copied primitive
  // owns its own open/close transition and returns focus to the trigger. Keeping
  // SheetContent mounted across panel transitions (keying only the inner
  // content shell) preserves the live focus trap and aria-hidden boundaries.
  if (isMobile) {
    return (
      <Sheet open={isOpen} onOpenChange={(next) => !next && handleClose()}>
        {isOpen ? (
          <SheetContent
            id="studio-right-drawer"
            className={panel ? "lens lens--sheet" : "lens lens--sheet lens--empty"}
            side="right"
            showCloseButton={false}
            aria-label={panel ? panel.title : "Details"}
            onCloseAutoFocus={(event) => {
              const opener = mobileOpenerRef.current;
              mobileOpenerRef.current = null;
              if (opener && !opener.isConnected && fallbackFocusRef?.current?.isConnected) {
                event.preventDefault();
                fallbackFocusRef.current.focus();
              }
            }}
          >
            <SheetTitle className="sr-only" asChild>
              <span>{panel ? panel.title : "Details"}</span>
            </SheetTitle>
            <div className="lens__shell" key={activeKey}>
              {chrome}
            </div>
          </SheetContent>
        ) : null}
      </Sheet>
    );
  }

  if (!isOpen) {
    return null;
  }

  return (
    <>
      <ResizableHandle withHandle onDoubleClick={resetWidth} title="Drag to resize · Double-click to reset" />
      <ResizablePanel
        className="lens-panel"
        defaultSize={chosenWidth}
        minSize={LENS_WIDTH_MIN}
        maxSize={LENS_WIDTH_MAX}
        panelRef={panelRef}
        onResize={rememberWidth}
      >
        <aside
          id="studio-right-drawer"
          className={panel ? "lens lens--docked" : "lens lens--docked lens--empty"}
          role="complementary"
          aria-labelledby={panel ? `lens-title-${panel.id}` : "lens-title-empty"}
        >
          <div className="lens__shell" key={activeKey}>
            {chrome}
          </div>
        </aside>
      </ResizablePanel>
    </>
  );
}
