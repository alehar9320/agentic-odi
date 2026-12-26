import { useEffect, useLayoutEffect, useMemo, useRef } from "react";

import { useStudio } from "../../state/StudioContext";
import { useNavigationCounts, type CountedPanelId } from "../../state/useNavigationCounts";
import type { WorkspacePanelId } from "../../types";
import { ArrowLeftIcon, PanelRightIcon } from "../icons";
import { PanelBoundary } from "./PanelBoundary";
import { findPanel, WORKSPACE_PANELS, type PanelDefinition } from "./panels";

function StageBody({ panel }: { panel: PanelDefinition }) {
  return <>{panel.render()}</>;
}

/**
 * Center-stage frame for primary workspace views (Landscape, Dashboard,
 * Job Map, Segments, Records, Brief, Studies, Evidence, What Changed, Memory,
 * Schedule, Capture, Settings). Matches `CustomizePage`'s full-width center
 * presentation while offering a "Side-by-side" action to dock into the right
 * panel beside the conversation.
 */
export function WorkspaceStage({ panelId }: { panelId: WorkspacePanelId }) {
  const {
    openStageView,
    closeStageView,
    dockStageToRight,
    sendMessage,
    conversations = [],
    conversationId = null,
  } = useStudio();
  const counts = useNavigationCounts();
  const panel = findPanel(panelId);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const scrollByPanel = useRef(new Map<WorkspacePanelId, number>());

  // The header says where you are, exactly as the lens header does: the
  // conversation this view belongs to, and the sibling views with the count
  // each one holds (#324). A wide stage is still a lens on a conversation.
  const conversationTitle = useMemo(() => {
    if (!conversationId) {
      return "New conversation";
    }
    const current = conversations.find((item) => item.id === conversationId);
    return current?.title?.trim() || "Untitled conversation";
  }, [conversations, conversationId]);

  useEffect(() => {
    headingRef.current?.focus();
  }, [panelId]);

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) {
      return;
    }
    body.scrollTop = scrollByPanel.current.get(panelId) ?? 0;
  }, [panelId]);

  function rememberScroll() {
    const body = bodyRef.current;
    if (!body) {
      return;
    }
    scrollByPanel.current.set(panelId, body.scrollTop);
  }

  function talk() {
    if (!panel.talk) {
      return;
    }
    closeStageView();
    void sendMessage(panel.talk.intent);
  }

  return (
    <section
      id="studio-workspace-stage"
      className="workspace-stage"
      data-panel={panel.id}
      aria-labelledby={`stage-title-${panel.id}`}
    >
      <header className="workspace-stage__head">
        <div className="workspace-stage__topbar">
          <button
            type="button"
            className="button button--ghost workspace-stage__back"
            onClick={closeStageView}
          >
            <ArrowLeftIcon size={15} />
            Back to conversation
          </button>
          <button
            type="button"
            className="button button--ghost workspace-stage__dock"
            aria-label="Open side-by-side"
            title="Dock beside conversation"
            onClick={dockStageToRight}
          >
            <PanelRightIcon size={15} />
            Side-by-side
          </button>
        </div>

        <nav className="lens__crumb workspace-stage__crumb" aria-label="Where you are">
          <span className="lens__crumb-thread">{conversationTitle}</span>
          <span className="lens__crumb-sep" aria-hidden="true">
            ›
          </span>
          <span className="lens__crumb-view" aria-current="page">
            {panel.label}
          </span>
        </nav>

        <div className="workspace-stage__heading">
          <span className="lens__icon" aria-hidden="true">
            {panel.icon}
          </span>
          <div className="workspace-stage__heading-text">
            <h2
              id={`stage-title-${panel.id}`}
              className="workspace-stage__title"
              tabIndex={-1}
              ref={headingRef}
            >
              {panel.title}
            </h2>
            <p className="workspace-stage__subtitle">{panel.blurb}</p>
          </div>
        </div>

        {/* Every destination the registry knows, with the same count the rail
            prints. The open one is marked rather than dropped, so the row says
            where you are as well as where you can go (#324). */}
        <nav
          className="lens__views workspace-stage__siblings"
          aria-label="Workspace views"
        >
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
                    openStageView(item.id);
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
      </header>

      <div className="workspace-stage__body" ref={bodyRef} onScroll={rememberScroll}>
        <div className="workspace-stage__content">
          {/* Keyed by lens so a failure in one view does not follow the person
              to the next one they pick (#735). */}
          <PanelBoundary key={panel.id} name={panel.id}>
            <StageBody panel={panel} />
          </PanelBoundary>
        </div>
      </div>

      {panel.talk && (
        <footer className="workspace-stage__foot">
          <button type="button" className="button" onClick={talk}>
            {panel.talk.label}
          </button>
        </footer>
      )}
    </section>
  );
}
