import { useEffect, useLayoutEffect, useMemo, useRef } from "react";

import { useStudio } from "../../state/StudioContext";
import { useNavigationCounts } from "../../state/useNavigationCounts";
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
  const { openStageView, closeStageView, dockStageToRight, sendMessage } = useStudio();
  const counts = useNavigationCounts();
  const panel = findPanel(panelId);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const scrollByPanel = useRef(new Map<WorkspacePanelId, number>());

  const siblingCounts = useMemo<Partial<Record<WorkspacePanelId, number>>>(
    () => ({
      records: counts.records,
      landscape: counts.landscape,
      jobmap: counts.jobmap,
      segments: counts.segments,
      evidence: counts.evidence,
      memory: counts.memory,
    }),
    [counts],
  );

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

        <nav className="lens__siblings workspace-stage__siblings" aria-label="Other views">
          {WORKSPACE_PANELS.filter((item) => item.id !== panel.id).map((item) => {
            const count = siblingCounts[item.id];
            const label = typeof count === "number" ? `${item.label} (${count})` : item.label;
            return (
              <button
                key={item.id}
                type="button"
                className="lens__sibling"
                onClick={() => openStageView(item.id)}
              >
                {label}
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
