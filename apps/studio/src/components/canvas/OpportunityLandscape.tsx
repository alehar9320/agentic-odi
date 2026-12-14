import { useEffect, useMemo, useRef, useState } from "react";

import {
  fetchAlternativeLinks,
  searchOutcomes,
  type OutcomeSearchResult,
} from "../../api/studioApi";
import { canvasHasRecords, canvasStatus, keptByBrowserCaption, savedCopyCaption } from "../../lib/canvasProvenance";
import {
  confidenceClass,
  confidencePill,
  formatAdvances,
  formatBand,
  formatOpportunityScore,
  formatSample,
  hasScore,
  isOnlyWorkaround,
  isUnderserved,
  nAdvisory,
  scoredAverage,
  scoreConfidence,
  underservedBoundaryImportance,
  UNDERSERVED_THRESHOLD,
  UNSCORED_LABEL,
} from "../../lib/odi";
import { useReducedMotion } from "../../lib/useReducedMotion";
import { useStudio } from "../../state/StudioContext";
import type { Evidence, Outcome, OutcomeAlternativeLink, StudioError } from "../../types";
import { FailurePanel } from "../FailurePanel";
import { ShareAction } from "../ShareAction";
import { GhostMetrics, GhostOpportunityCards } from "../Skeletons";
import { OutcomeCard } from "./OutcomeCard";

type ViewMode = "matrix" | "cards" | "table";

/**
 * The matrix plots one DOM node per outcome (a point, a control, and an
 * accessible list entry). At study scale that measured ~590ms and ~9,000 nodes
 * on the first interactive render, so the plot defers its tail: the first
 * screen plots the highest-opportunity outcomes and the rest are one control
 * away. Small boards are unaffected — every outcome is below the limit.
 */
const MATRIX_POINT_LIMIT = 200;

/** Outcomes per store-backed page when narrowing (#680). */
const SEARCH_PAGE_SIZE = 50;

export function OpportunityLandscape() {
  const {
    canvasState,
    canvasCached,
    deleteThesis,
    openPanel,
    refreshCanvas,
    theses,
    focusedSubject,
    focusSubject,
    settings,
  } = useStudio();
  const [scoreBand, setScoreBand] = useState<"all" | "underserved">("all");
  const [stageFacet, setStageFacet] = useState("");
  const [confidenceFacet, setConfidenceFacet] = useState("");
  const [searchPage, setSearchPage] = useState(0);
  const [searchRetryNonce, setSearchRetryNonce] = useState(0);
  const [workaroundOnly, setWorkaroundOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedOutcomeId, setSelectedOutcomeId] = useState<string | null>(
    focusedSubject?.kind === "outcome" ? focusedSubject.id : null,
  );
  // The outcome whose score form should open on the card, set by "Score me" so
  // the reader lands on the one control that fixes a missing score.
  const [scoringOutcomeId, setScoringOutcomeId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>("matrix");
  const [hoveredOutcome, setHoveredOutcome] = useState<Outcome | null>(null);
  // Every alternative recorded for the job(s) on screen, read once per job so
  // the facet never issues a request per row. Both the links and the failure are
  // keyed by the job set they were read for, so a stale page is ignored and a
  // failed read is never confused with an empty inventory.
  const [linksRead, setLinksRead] = useState<{
    key: string;
    links: OutcomeAlternativeLink[];
  } | null>(null);
  const [readFailureKey, setReadFailureKey] = useState<string | null>(null);
  // The store-backed narrowing answer (#680), keyed by the query that produced
  // it so a stale page is never drawn as the current narrowing's result.
  const [serverRead, setServerRead] = useState<{
    key: string;
    result: OutcomeSearchResult;
  } | null>(null);
  const [serverFailure, setServerFailure] = useState<{
    key: string;
    error: StudioError;
  } | null>(null);

  const canvas = canvasState.data;
  const sample = canvas?.source === "seed";
  const jobs = useMemo(() => canvas?.jobs ?? [], [canvas]);
  const outcomes = useMemo(() => canvas?.outcomes ?? [], [canvas]);
  const evidence = useMemo(() => canvas?.evidence ?? [], [canvas]);
  const isLoading = canvasState.kind === "loading";
  const isEmpty = canvasState.kind === "empty";
  const provenance = canvasStatus(canvas);
  const hasRecords = canvasHasRecords(canvas);
  const isFailed = canvasState.kind === "error";
  // Nothing to head, plot, filter or export: the lens collapses to its one action.
  const showEmpty = isEmpty;
  const hasWarnings = Boolean(canvas?.warnings?.length);
  // The board is drawn whenever real data is on screen and nothing else owns the
  // space: not a failure, not the seed warning strip, not a genuinely empty
  // store, and not a cold load that has nothing cached to draw.
  const showBoard = !isFailed && !hasWarnings && !isEmpty && !(isLoading && !hasRecords);
  // Draw the saved copy rather than a skeleton while the sidecar answers, and
  // say when it was saved. A warm reload with live data draws it too but gets
  // no caption, because that data is not a saved copy.
  const savedCaption = canvasCached && hasRecords ? savedCopyCaption(canvas) : null;
  // A write the sidecar could not take was kept here. Say so rather than let the
  // board read as though the server already holds it.
  const keptCaption = keptByBrowserCaption(canvas);

  const jobIds = useMemo(
    () =>
      [
        ...new Set(
          outcomes
            .map((outcome) => outcome.job_id)
            .filter((jobId): jobId is string => Boolean(jobId)),
        ),
      ].sort(),
    [outcomes],
  );
  const jobKey = jobIds.join(",");
  const readyToRead = canvasState.kind === "ready" && jobIds.length > 0;
  const links = useMemo(
    () => (readyToRead && linksRead?.key === jobKey ? linksRead.links : []),
    [readyToRead, linksRead, jobKey],
  );
  const alternativesReadFailed = readyToRead && readFailureKey === jobKey;

  useEffect(() => {
    if (!readyToRead) return;
    let cancelled = false;
    void Promise.all(jobIds.map((jobId) => fetchAlternativeLinks(jobId, settings.mcp_url)))
      .then((pages) => {
        if (cancelled) return;
        setLinksRead({ key: jobKey, links: pages.flat() });
        setReadFailureKey(null);
      })
      .catch(() => {
        // The facet is supporting context: a failure disables it with a notice
        // rather than filtering every outcome away as "not a workaround".
        if (!cancelled) setReadFailureKey(jobKey);
      });
    return () => {
      cancelled = true;
    };
  }, [readyToRead, jobKey, jobIds, settings.mcp_url]);

  const linksByOutcome = useMemo(() => {
    const grouped = new Map<string, OutcomeAlternativeLink[]>();
    for (const entry of links) {
      const bucket = grouped.get(entry.outcome_id) ?? [];
      bucket.push(entry);
      grouped.set(entry.outcome_id, bucket);
    }
    return grouped;
  }, [links]);

  const underservedCount = outcomes.filter((outcome) =>
    isUnderserved(outcome.opportunity_score),
  ).length;

  // Deduplicated demand: distinct customer quotes linked to an outcome. Because
  // repeat imports of the same quote collapse to a single evidence record,
  // counting distinct linked evidence never double-counts demand.
  const linkedQuotes = useMemo(() => {
    const ids = new Set<string>();
    for (const item of evidence) {
      if (item.outcome_id) {
        ids.add(item.id);
      }
    }
    return ids.size;
  }, [evidence]);

  // The average counts stored scores only.
  const averageScore = useMemo(() => scoredAverage(outcomes), [outcomes]);

  const localFiltered = useMemo(() => {
    return outcomes.filter((outcome) => {
      // A demonstration board cannot be narrowed (#680): on seed data the
      // text/band controls explain instead of pretending to filter a store.
      if (!sample) {
        if (scoreBand === "underserved" && !isUnderserved(outcome.opportunity_score)) {
          return false;
        }
        if (searchQuery.trim()) {
          const query = searchQuery.toLowerCase();
          const stmt = outcome.statement?.toLowerCase() ?? "";
          const id = outcome.id?.toLowerCase() ?? "";
          if (!(stmt.includes(query) || id.includes(query))) {
            return false;
          }
        }
      }
      if (
        workaroundOnly &&
        !isOnlyWorkaround(outcome.id ? (linksByOutcome.get(outcome.id) ?? []) : [])
      ) {
        return false;
      }
      return true;
    });
  }, [outcomes, sample, scoreBand, workaroundOnly, linksByOutcome, searchQuery]);

  const narrowing =
    searchQuery.trim() !== "" || scoreBand !== "all" || stageFacet !== "" || confidenceFacet !== "";
  const serverMode = narrowing && !sample && canvasState.kind === "ready";
  const searchKey = JSON.stringify({
    text: searchQuery.trim(),
    band: scoreBand,
    stage: stageFacet,
    confidence: confidenceFacet,
    page: searchPage,
    mcp: settings.mcp_url,
    retry: searchRetryNonce,
  });


  useEffect(() => {
    if (!serverMode) return;
    let cancelled = false;
    void searchOutcomes(
      {
        text: searchQuery.trim() || undefined,
        stage: stageFacet || undefined,
        confidence: confidenceFacet || undefined,
        minScore: scoreBand === "underserved" ? UNDERSERVED_THRESHOLD : undefined,
        limit: SEARCH_PAGE_SIZE,
        offset: searchPage * SEARCH_PAGE_SIZE,
      },
      settings.mcp_url,
    )
      .then((result) => {
        if (cancelled) return;
        setServerRead({ key: searchKey, result });
        setServerFailure(null);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const shaped = (
          error as { error?: StudioError }
        )?.error;
        setServerFailure({
          key: searchKey,
          error: shaped ?? {
            code: "internal",
            message: "The outcome search could not be completed.",
            suggestion: "Check that the sidecar is running, then try again.",
            retryable: true,
          },
        });
      });
    return () => {
      cancelled = true;
    };
    // searchKey already stringifies every input this fetch reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverMode, searchKey]);

  const serverResult = serverMode && serverRead?.key === searchKey ? serverRead.result : null;
  const serverSearchFailed = serverMode && serverFailure?.key === searchKey;

  // The list every view draws: the server's page while narrowing against the
  // store, the canvas library otherwise. Workaround stays a local facet
  // (alternative links are not part of the store query) in both modes.
  const filteredOutcomes = useMemo(() => {
    const base = serverMode ? (serverResult?.items ?? []) : localFiltered;
    if (serverMode && workaroundOnly) {
      return base.filter((outcome) =>
        isOnlyWorkaround(outcome.id ? (linksByOutcome.get(outcome.id) ?? []) : []),
      );
    }
    return base;
  }, [serverMode, serverResult, localFiltered, workaroundOnly, linksByOutcome]);

  // One rule for every score on this canvas: compare the stored number, display the
  // rounded one. The sort, the underserved filter and the average all read
  // `opportunity_score` as stored, because two outcomes that both print "13.0" still have
  // an order. Rounding happens once, where a score becomes text.
  const sortedOutcomes = useMemo(() => {
    // Group by confidence class (measured, then thin, then none) and order
    // within a group by the low end of the band, matching the core's honest
    // ranking. This keeps a thin high-variance guess below a measured need and
    // never sorts an unscored outcome as a zero.
    const order: Record<string, number> = { measured: 0, thin: 1, none: 2 };
    return [...filteredOutcomes].sort((a, b) => {
      const classA = order[confidenceClass(a)];
      const classB = order[confidenceClass(b)];
      if (classA !== classB) return classA - classB;
      const lowA = a.opportunity_low ?? a.opportunity_score ?? null;
      const lowB = b.opportunity_low ?? b.opportunity_score ?? null;
      if (lowA === null && lowB === null) return 0;
      if (lowA === null) return 1;
      if (lowB === null) return -1;
      return lowB - lowA;
    });
  }, [filteredOutcomes]);

  // The outcomes the plot deliberately leaves off: any outcome without a
  // complete set of stored importance, satisfaction, and opportunity_score is
  // listed below the matrix so a reader can still reach it and record the
  // ratings that would place it.
  const unscoredOutcomes = useMemo(
    () => filteredOutcomes.filter((outcome) => !isPlottable(outcome)),
    [filteredOutcomes],
  );

  function toggleOutcome(id: string) {
    const next = selectedOutcomeId === id ? null : id;
    setSelectedOutcomeId(next);
    if (next) {
      focusSubject("outcome", next);
    } else {
      setScoringOutcomeId(null);
    }
  }

  function scoreOutcome(id: string) {
    setSelectedOutcomeId(id);
    setScoringOutcomeId(id);
    focusSubject("outcome", id);
  }
  // The count of sources behind each outcome, read from the canvas evidence
  // list (which is `list_evidence()`), never a stored counter. The canvas
  // refreshes, so the count moves with the records.
  const sourceCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of canvas?.evidence ?? []) {
      if (item.outcome_id) {
        counts.set(item.outcome_id, (counts.get(item.outcome_id) ?? 0) + 1);
      }
    }
    return counts;
  }, [canvas?.evidence]);

  const activeOutcome = useMemo(() => {
    if (selectedOutcomeId) {
      return (
        outcomes.find((o) => o.id === selectedOutcomeId) ??
        filteredOutcomes.find((o) => o.id === selectedOutcomeId) ??
        null
      );
    }
    return hoveredOutcome || sortedOutcomes[0] || null;
  }, [selectedOutcomeId, outcomes, filteredOutcomes, hoveredOutcome, sortedOutcomes]);

  if (showEmpty) {
    return (
      <section className="fade-in">
        <div className="studio-empty" role="status">
          <p className="studio-empty__title">Nothing captured yet</p>
          <p className="studio-empty__body">
            Capture an outcome and this lens will show what is underserved.
          </p>
          <button
            type="button"
            className="button button--ghost"
            onClick={() => openPanel("capture")}
          >
            Capture an outcome
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="fade-in">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 12 }}>
        <div>
          <p className="section-title" style={{ margin: 0, fontSize: "1.4rem", fontWeight: 700, letterSpacing: "-0.02em" }}>
            Opportunity Landscape
          </p>
          <p className="caption" style={{ marginTop: 4, margin: 0, color: "var(--studio-muted)" }}>
            Interactive 2D Opportunity Matrix mapping Importance vs. Satisfaction. Scores above 10 mark underserved market needs and pulse as primary innovation levers.
          </p>
        </div>

        {/* The view switcher, and the actions that leave the screen — for a document, or a read-only link. */}
        <div className="field__row">
          <div style={{ display: "flex", background: "rgba(255, 255, 255, 0.05)", padding: 3, borderRadius: 8, border: "1px solid var(--studio-border)" }}>
            <button
              type="button"
              className={`studio-button ${viewMode === "matrix" ? "studio-button--primary" : ""}`}
              style={{ padding: "4px 12px", fontSize: "0.8rem", borderRadius: 6, border: "none" }}
              onClick={() => setViewMode("matrix")}
            >
              📊 Matrix
            </button>
            <button
              type="button"
              className={`studio-button ${viewMode === "cards" ? "studio-button--primary" : ""}`}
              style={{ padding: "4px 12px", fontSize: "0.8rem", borderRadius: 6, border: "none" }}
              onClick={() => setViewMode("cards")}
            >
              🎴 Visual Cards
            </button>
            <button
              type="button"
              className={`studio-button ${viewMode === "table" ? "studio-button--primary" : ""}`}
              style={{ padding: "4px 12px", fontSize: "0.8rem", borderRadius: 6, border: "none" }}
              onClick={() => setViewMode("table")}
            >
              📋 Table View
            </button>
          </div>

          <button
            type="button"
            className="button button--ghost"
            onClick={() => openPanel("brief")}
            disabled={!hasRecords}
            title={hasRecords ? "The document a review reads" : "Nothing to brief yet"}
          >
            Export brief
          </button>
          <ShareAction />
        </div>
      </div>

      {provenance ? (
        <p className="canvas-provenance" role="status">
          <strong>Demo data.</strong> Nothing here comes from your research.{" "}
          <button
            type="button"
            className="quiet-action"
            onClick={() => openPanel("settings")}
          >
            Connect a data source
          </button>
        </p>
      ) : null}

      {savedCaption && showBoard ? (
        <p className="canvas-saved" role="status">
          {savedCaption}
        </p>
      ) : null}

      {keptCaption && showBoard ? (
        <p className="canvas-saved" role="status">
          {keptCaption}
        </p>
      ) : null}

      {canvasState.kind === "error" ? (
        <FailurePanel
          error={canvasState.error}
          onRetry={() => void refreshCanvas()}
          retryText="reload"
        />
      ) : canvas?.warnings?.length ? (
        <ul className="canvas-warnings" role="status">
          {canvas.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      ) : isLoading && !hasRecords ? (
        <GhostMetrics />
      ) : (
        <div className="metric-grid" style={{ marginTop: 16, marginBottom: 16 }}>
          <div className="studio-metric">
            <div className="studio-metric__label">Active Job Map Contexts</div>
            <div className="studio-metric__value">{jobs.length}</div>
          </div>
          <div className="studio-metric">
            <div className="studio-metric__label">{`Underserved Targets (>${UNDERSERVED_THRESHOLD})`}</div>
            <div className="studio-metric__value" style={{ color: "var(--studio-amber)" }}>{underservedCount}</div>
            <div className="studio-metric__delta">High Value Innovation</div>
          </div>
          <div className="studio-metric">
            <div className="studio-metric__label">Total Opportunities Analyzed</div>
            <div className="studio-metric__value">{outcomes.length}</div>
          </div>
          <div className="studio-metric">
            <div className="studio-metric__label">Avg Opportunity Score</div>
            <div className="studio-metric__value">
              {averageScore.mean == null
                ? UNSCORED_LABEL
                : formatOpportunityScore(averageScore.mean)}
            </div>
            {averageScore.mean == null ? null : (
              <div className="studio-metric__delta">
                {`${averageScore.scored} scored · ${averageScore.unscored} not scored`}
              </div>
            )}
          </div>
          <div className="studio-metric">
            <div className="studio-metric__label">Unique Customer Quotes</div>
            <div className="studio-metric__value">{linkedQuotes}</div>
            <div className="studio-metric__delta">Deduplicated demand</div>
          </div>
        </div>
      )}

      {/* Control Bar: Search & Filtering */}
      {canvasState.kind === "error" ? null : (
        <div style={{ display: "flex", gap: 12, marginBottom: 16, flexWrap: "wrap", alignItems: "center" }}>
          <div style={{ flex: "1 1 240px" }}>
            <label className="sr-only" htmlFor="opportunity-search">
              Search outcomes
            </label>
            <input
              id="opportunity-search"
              type="text"
              className="studio-input"
              placeholder="Search opportunities / outcomes by statement or ID..."
              value={searchQuery}
              disabled={isLoading && !hasRecords}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setSearchPage(0);
              }}
              style={{ width: "100%" }}
            />
          </div>
          <label style={{ fontSize: "0.85rem", color: "var(--studio-text)", display: "flex", alignItems: "center", gap: 6 }}>
            Score band
            <select
              aria-label="Score band"
              className="studio-input"
              value={scoreBand}
              disabled={isLoading && !hasRecords}
              onChange={(event) => {
                setScoreBand(event.target.value as "all" | "underserved");
                setSearchPage(0);
              }}
            >
              <option value="all">All scores</option>
              <option value="underserved">Underserved (&gt;10)</option>
            </select>
          </label>
          <label style={{ fontSize: "0.85rem", color: "var(--studio-text)", display: "flex", alignItems: "center", gap: 6 }}>
            Recorded
            <select
              aria-label="Score recorded"
              className="studio-input"
              value={confidenceFacet}
              disabled={isLoading && !hasRecords}
              onChange={(event) => {
                setConfidenceFacet(event.target.value);
                setSearchPage(0);
              }}
            >
              <option value="">
                All{serverResult ? ` (${serverResult.facets.confidence.scored + serverResult.facets.confidence.unscored})` : ""}
              </option>
              <option value="scored">
                Scored{serverResult ? ` (${serverResult.facets.confidence.scored})` : ""}
              </option>
              <option value="unscored">
                Not scored{serverResult ? ` (${serverResult.facets.confidence.unscored})` : ""}
              </option>
            </select>
          </label>
          <label
            style={{ fontSize: "0.85rem", color: "var(--studio-text)", display: "flex", alignItems: "center", gap: 6, cursor: "pointer", userSelect: "none" }}
            title={
              alternativesReadFailed
                ? "The alternatives inventory could not be read; the facet is unavailable rather than treating every outcome as not a workaround."
                : "Outcomes whose only recorded solution is a workaround."
            }
          >
            <input
              type="checkbox"
              data-testid="facet-only-workaround"
              checked={workaroundOnly}
              disabled={isLoading || alternativesReadFailed}
              onChange={(event) => setWorkaroundOnly(event.target.checked)}
              style={{ accentColor: "var(--studio-indigo)" }}
            />
            Only Workaround
          </label>
          {searchQuery || scoreBand !== "all" || stageFacet || confidenceFacet || workaroundOnly ? (
            <button
              type="button"
              className="studio-button"
              style={{ fontSize: "0.78rem", padding: "4px 10px" }}
              disabled={isLoading && !hasRecords}
              onClick={() => {
                setSearchQuery("");
                setScoreBand("all");
                setStageFacet("");
                setConfidenceFacet("");
                setWorkaroundOnly(false);
                setSearchPage(0);
              }}
            >
              Clear Filters
            </button>
          ) : null}
        </div>
      )}

      {sample && narrowing ? (
        <p className="caption" role="status" style={{ marginBottom: 12 }}>
          This demonstration board cannot be narrowed — it is not connected to a store.
          Open the sidecar-backed Studio to search outcomes.
        </p>
      ) : null}

      {serverMode && serverResult ? (
        <div style={{ display: "flex", gap: 8, marginBottom: 16, flexWrap: "wrap", alignItems: "center" }}>
          <span className="caption">Stage:</span>
          <button
            type="button"
            className="studio-button"
            style={{ fontSize: "0.78rem", padding: "4px 10px" }}
            aria-pressed={stageFacet === ""}
            onClick={() => {
              setStageFacet("");
              setSearchPage(0);
            }}
          >
            {/* The stage facet is dimension-removed, so its values sum to the
                count with *no* stage filter — the confidence facet would show
                the selected stage's count instead (#680). */}
            All ({Object.values(serverResult.facets.stage).reduce((sum, count) => sum + count, 0)})
          </button>
          {Object.entries(serverResult.facets.stage).map(([stage, count]) => (
            <button
              key={stage}
              type="button"
              className="studio-button"
              style={{ fontSize: "0.78rem", padding: "4px 10px" }}
              aria-pressed={stageFacet === stage}
              onClick={() => {
                setStageFacet(stageFacet === stage ? "" : stage);
                setSearchPage(0);
              }}
            >
              {stage} ({count})
            </button>
          ))}
          <span className="caption">
            Page {searchPage + 1} of {Math.max(1, Math.ceil(serverResult.total / SEARCH_PAGE_SIZE))} ·{" "}
            {serverResult.total} outcomes
          </span>
          <button
            type="button"
            className="studio-button"
            style={{ fontSize: "0.78rem", padding: "4px 10px" }}
            aria-label="Previous page"
            disabled={searchPage === 0}
            onClick={() => setSearchPage((page) => Math.max(0, page - 1))}
          >
            Previous
          </button>
          <button
            type="button"
            className="studio-button"
            style={{ fontSize: "0.78rem", padding: "4px 10px" }}
            aria-label="Next page"
            disabled={(searchPage + 1) * SEARCH_PAGE_SIZE >= serverResult.total}
            onClick={() => setSearchPage((page) => page + 1)}
          >
            Next
          </button>
        </div>
      ) : null}

      {isLoading && !hasRecords ? (
        <GhostOpportunityCards />
      ) : canvasState.kind === "error" ? null : serverSearchFailed && serverFailure ? (
        <FailurePanel
          error={serverFailure.error}
          onRetry={() => setSearchRetryNonce((nonce) => nonce + 1)}
          retryText="retry"
        />
      ) : serverMode && !serverResult ? (
        <p className="caption" role="status">
          Searching the store…
        </p>
      ) : viewMode === "matrix" ? (
        <OpportunityPlot
          outcomes={filteredOutcomes}
          selectedOutcomeId={selectedOutcomeId}
          onSelectOutcome={toggleOutcome}
          onHoverOutcome={setHoveredOutcome}
          activeOutcome={activeOutcome}
          scoringOutcomeId={scoringOutcomeId}
          sample={sample}
        />
      ) : viewMode === "table" ? (
        <OpportunityTableView
          outcomes={sortedOutcomes}
          evidence={evidence}
          selectedOutcomeId={selectedOutcomeId}
          sourceCounts={sourceCounts}
          onSelectOutcome={toggleOutcome}
        />
      ) : sortedOutcomes.length ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {sortedOutcomes.map((outcome, index) => (
            <OutcomeCard outcome={outcome} sample={sample} key={outcome.id ?? index} />
          ))}
        </div>
      ) : (
        <p className="caption" style={{ padding: 24, textAlign: "center", background: "var(--studio-surface)", borderRadius: 8 }}>
          No opportunities match the current filter criteria.
        </p>
      )}

      {/* The plot draws only scored outcomes, so the ones it cannot place are
          listed here with the one action that fixes that. Nothing is invented to
          fill the gap: the count and the statements come from the store. */}
      {viewMode === "matrix" && canvasState.kind !== "error" && unscoredOutcomes.length > 0 ? (
        <section className="unscored-list" aria-label="Not plotted outcomes" style={{ marginTop: 24 }}>
          <h2 className="catchup-title">{`Not plotted — missing ratings (${unscoredOutcomes.length})`}</h2>
          <p className="caption">
            These outcomes are missing a rating the matrix needs to place them. Add
            ratings to plot each one.
          </p>
          <ul className="stack" style={{ listStyle: "none", margin: "12px 0 0", padding: 0 }}>
            {unscoredOutcomes.map((outcome, index) => {
              const missing = [
                !hasScore(outcome.importance) && "importance",
                !hasScore(outcome.satisfaction) && "satisfaction",
              ]
                .filter(Boolean)
                .join(" and ");
              return (
              <li
                key={outcome.id ?? index}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                  padding: "10px 14px",
                  border: "1px solid var(--studio-border)",
                  borderRadius: 8,
                }}
              >
                <span style={{ color: "var(--studio-text)" }}>
                  {outcome.id} — {(outcome.statement ?? "").trim() || "Outcome"} ·{" "}
                  {missing ? `missing ${missing}` : "missing opportunity score"}
                </span>
                <button
                  type="button"
                  className="quiet-action"
                  disabled={!outcome.id}
                  onClick={() => outcome.id && scoreOutcome(outcome.id)}
                >
                  Score me
                </button>
              </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {theses.length > 0 && (
        <section aria-label="Saved opportunity theses" style={{ marginTop: 28 }}>
          <h2 className="catchup-title">Opportunity theses</h2>
          <p className="caption">
            Scored bets you saved to share, with the reasoning that makes them reviewable.
          </p>
          <div className="stack" style={{ marginTop: 12 }}>
            {theses.map((thesis) => (
              <article className="card" key={thesis.id} aria-label={`Thesis ${thesis.outcome_id}`} title={thesis.outcome_id}>
                <header className="card__head">
                  <span className="card__id">Thesis</span>
                  <span className="badge badge--blue">
                    Opportunity {formatOpportunityScore(thesis.opportunity_score)}
                  </span>
                </header>
                <p className="card__statement">{thesis.statement}</p>
                <p className="card__meta">
                  Importance <b>{thesis.importance ?? "—"}</b>
                  <span aria-hidden="true"> · </span>
                  Satisfaction <b>{thesis.satisfaction ?? "—"}</b>
                </p>
                {thesis.rationale ? <p className="card__evidence">{thesis.rationale}</p> : null}
                <div className="card__actions">
                  <button
                    type="button"
                    className="quiet-action quiet-action--danger"
                    onClick={() => deleteThesis(thesis.id)}
                  >
                    Remove thesis
                  </button>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}
    </section>
  );
}

interface MatrixViewProps {
  outcomes: Outcome[];
  selectedOutcomeId: string | null;
  onSelectOutcome: (id: string) => void;
  onHoverOutcome: (outcome: Outcome | null) => void;
  activeOutcome: Outcome | null;
  /** The outcome whose score form should open on the detail card. */
  scoringOutcomeId?: string | null;
  /** The one outcome the tour points at, ringed apart from the rest. */
  highlightedOutcomeId?: string | null;
  sample?: boolean;
  /** Drops the detail sidebar and stacks the plot, for a narrow container. */
  compact?: boolean;
}

interface PlottedOutcome {
  outcome: Outcome;
  importance: number;
  satisfaction: number;
  score: number;
  underserved: boolean;
  cx: number;
  cy: number;
}

// The matrix maps (satisfaction, importance) into the 500x360 viewBox. The
// underserved boundary is `importance = 5 + satisfaction / 2`, derived from
// `importance + max(importance - satisfaction, 0) > 10`; it runs from
// (satisfaction 0, importance 5) to (satisfaction 10, importance 10).
const PLOT_LEFT = 40;
const PLOT_RIGHT = 480;
const PLOT_TOP = 20;
const PLOT_DATA_TOP = 40;
const PLOT_DATA_BOTTOM = 320;
const PLOT_WIDTH = PLOT_RIGHT - PLOT_LEFT;
const PLOT_DATA_HEIGHT = PLOT_DATA_BOTTOM - PLOT_DATA_TOP;

export function plotX(satisfaction: number): number {
  return (satisfaction / 10) * PLOT_WIDTH + PLOT_LEFT;
}

export function plotY(importance: number): number {
  return PLOT_DATA_BOTTOM - (importance / 10) * PLOT_DATA_HEIGHT;
}

// Underserved zone, sampled from the score formula rather than hard-coded:
// the region is `importance > underservedBoundaryImportance(satisfaction)`,
// which is `2 × importance − satisfaction > 10`. The zone is closed along the
// top of the plot so it reads as a filled region, and the sampled path keeps it
// agreeing with `isUnderserved(opportunityScore(...))` at every column.
const BOUNDARY_SAMPLES = 10;
const underservedPolygonPoints = (() => {
  const points: Array<[number, number]> = [[PLOT_LEFT, PLOT_TOP]];
  for (let step = 0; step <= BOUNDARY_SAMPLES; step += 1) {
    const satisfaction = (step / BOUNDARY_SAMPLES) * 10;
    const importance = Math.min(underservedBoundaryImportance(satisfaction), 10);
    points.push([plotX(satisfaction), plotY(importance)]);
  }
  points.push([PLOT_RIGHT, PLOT_TOP]);
  return points.map(([x, y]) => `${x},${y}`).join(" ");
})();

/**
 * A plot label has to fit between neighbouring points: the SVG is not clipped, so a
 * full statement would run across the matrix. The full text stays in the table, the
 * card and the node's accessible name.
 */
const PLOT_LABEL_MAX = 28;

function plotLabel(statement: string | undefined): string {
  const label = (statement ?? "").trim() || "Outcome";
  return label.length > PLOT_LABEL_MAX ? `${label.slice(0, PLOT_LABEL_MAX - 1)}…` : label;
}

function isPlottable(outcome: Outcome): boolean {
  return (
    hasScore(outcome.importance) &&
    hasScore(outcome.satisfaction) &&
    hasScore(outcome.opportunity_score)
  );
}

export function OpportunityPlot({
  outcomes,
  selectedOutcomeId,
  onSelectOutcome,
  onHoverOutcome,
  activeOutcome,
  scoringOutcomeId = null,
  sample = false,
  highlightedOutcomeId = null,
  compact = false,
}: MatrixViewProps) {
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const nodeRefs = useRef(new Map<string, HTMLButtonElement>());
  // The pulse is decoration; with reduce-motion the ring stays still.
  const reducedMotion = useReducedMotion();

  const plotted: PlottedOutcome[] = outcomes
    .filter(isPlottable)
    .map((outcome) => {
      // Every plotted point carries stored numbers: a point needs a real
      // importance, a real satisfaction, and a real score. There is no default
      // of 5 and no fallback score, so an unscored outcome never lands
      // mid-matrix pretending to be a measurement.
      const importance = outcome.importance as number;
      const satisfaction = outcome.satisfaction as number;
      const score = outcome.opportunity_score as number;
      return {
        outcome,
        importance,
        satisfaction,
        score,
        underserved: isUnderserved(score),
        // Map (satisfaction, importance) into the 500x360 viewBox. The
        // transform clamps to the 0..10 axes; the stored ratings stay
        // unclamped on the plot for the aria label and sr-only list.
        cx: plotX(Math.min(Math.max(satisfaction, 0), 10)),
        cy: plotY(Math.min(Math.max(importance, 0), 10)),
      };
    });

  // Above the fold: the highest-opportunity outcomes, which is what the
  // landscape exists to show. The tail is one click away rather than in the
  // first render.
  const capped = !showAll && plotted.length > MATRIX_POINT_LIMIT;
  const rendered = capped
    ? [...plotted].sort((a, b) => b.score - a.score).slice(0, MATRIX_POINT_LIMIT)
    : plotted;

  const underservedCount = plotted.filter((plot) => plot.underserved).length;
  // The remainder the summary names: every outcome not plotted because a
  // rating (or score) is missing. Partitioning with `!isPlottable` keeps the
  // summary count in lockstep with the not-plotted list below the matrix.
  const unplotted = outcomes.filter((outcome) => !isPlottable(outcome));
  const summary = `${plotted.length} outcomes plotted, ${underservedCount} of them underserved, ${unplotted.length} not plotted because a rating is missing.`;
  const nothingPlottable = plotted.length === 0 && outcomes.length > 0;

  // One tab stop for the whole plot; the arrow keys carry focus from there.
  const rovingId =
    focusedId && rendered.some((plot) => plot.outcome.id === focusedId)
      ? focusedId
      : (rendered[0]?.outcome.id ?? null);

  function focusInDirection(from: PlottedOutcome, key: string) {
    const step: Record<string, [number, number] | undefined> = {
      ArrowRight: [1, 0],
      ArrowLeft: [-1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const direction = step[key];
    if (!direction) {
      return;
    }
    let nearest: { id: string; distance: number } | null = null;
    for (const candidate of rendered) {
      const id = candidate.outcome.id;
      if (!id || id === from.outcome.id) {
        continue;
      }
      const dx = candidate.cx - from.cx;
      const dy = candidate.cy - from.cy;
      if (direction[0] !== 0 && Math.sign(dx) !== direction[0]) {
        continue;
      }
      if (direction[1] !== 0 && Math.sign(dy) !== direction[1]) {
        continue;
      }
      const distance = Math.hypot(dx, dy);
      if (!nearest || distance < nearest.distance) {
        nearest = { id, distance };
      }
    }
    if (!nearest) {
      return;
    }
    setFocusedId(nearest.id);
    nodeRefs.current.get(nearest.id)?.focus();
  }

  function onNodeKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, plot: PlottedOutcome) {
    const id = plot.outcome.id;
    if (!id) {
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onSelectOutcome(id);
      return;
    }
    if (event.key.startsWith("Arrow")) {
      event.preventDefault();
      focusInDirection(plot, event.key);
    }
  }

  return (
    <div
      className={`opportunity-matrix${compact ? " opportunity-matrix--compact" : ""}`}
      style={{
        display: "grid",
        gridTemplateColumns: compact ? "1fr" : "1fr 320px",
        gap: 16,
      }}
    >
      {/* Interactive 2D Chart */}
      <div
        style={{
          background: "rgba(11, 13, 19, 0.6)",
          border: "1px solid var(--studio-border)",
          borderRadius: 12,
          padding: 16,
          position: "relative",
          display: "flex",
          flexDirection: "column",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8, fontSize: "0.78rem", color: "var(--studio-muted)" }}>
          <span>Y-Axis: Importance (0 - 10)</span>
          <span>X-Axis: Satisfaction (0 - 10)</span>
        </div>

        <div
          className="opportunity-matrix__plot"
          style={{ position: "relative", width: "100%", aspectRatio: "500 / 360", minHeight: 320 }}
        >
          {!nothingPlottable ? (
          <svg
            role="img"
            aria-labelledby="opportunity-map-title"
            aria-describedby="opportunity-map-desc"
            viewBox="0 0 500 360"
            style={{ width: "100%", height: "100%", overflow: "visible" }}
          >
            <title id="opportunity-map-title">Opportunity map</title>
            <desc id="opportunity-map-desc">{summary}</desc>
            {/* Grid background lines */}
            <defs>
              <linearGradient id="underservedGlow" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="rgba(251, 191, 36, 0.15)" />
                <stop offset="100%" stopColor="rgba(251, 191, 36, 0.02)" />
              </linearGradient>
              <filter id="glowEffect" x="-20%" y="-20%" width="140%" height="140%">
                <feGaussianBlur stdDeviation="3" result="blur" />
                <feComposite in="SourceGraphic" in2="blur" operator="over" />
              </filter>
            </defs>

            {/* Grid lines */}
            {[0, 2, 4, 6, 8, 10].map((val) => {
              const x = plotX(val);
              const y = plotY(val);
              return (
                <g key={val}>
                  {/* Vertical grid line */}
                  <line x1={x} y1={PLOT_TOP} x2={x} y2={PLOT_DATA_BOTTOM} stroke="rgba(255, 255, 255, 0.05)" strokeDasharray="3,3" />
                  <text x={x} y={338} fill="var(--studio-muted)" fontSize="10" textAnchor="middle">
                    {val}
                  </text>
                  {/* Horizontal grid line */}
                  <line x1={PLOT_LEFT} y1={y} x2={PLOT_RIGHT} y2={y} stroke="rgba(255, 255, 255, 0.05)" strokeDasharray="3,3" />
                  <text x={30} y={y + 3} fill="var(--studio-muted)" fontSize="10" textAnchor="end">
                    {val}
                  </text>
                </g>
              );
            })}

            {/* Underserved / High Opportunity Region Polygon (Imp + max(Imp - Sat, 0) > 10) */}
            {/* High importance, low satisfaction area top-left */}
            <polygon
              points={underservedPolygonPoints}
              fill="url(#underservedGlow)"
              stroke="rgba(251, 191, 36, 0.2)"
              strokeWidth="1"
              strokeDasharray="4,4"
            />
            {/* The threshold line itself: the boundary the polygon is sampled
                from, `importance = (10 + satisfaction) / 2`. */}
            <line
              x1={plotX(0)}
              y1={plotY(underservedBoundaryImportance(0))}
              x2={plotX(10)}
              y2={plotY(underservedBoundaryImportance(10))}
              stroke="rgba(251, 191, 36, 0.45)"
              strokeWidth="1.5"
              strokeDasharray="6,3"
            />
            <text x={60} y={45} fill="var(--studio-amber)" fontSize="11" fontWeight="600" opacity="0.8">
              ★ Underserved Innovation Zone (Opp Score &gt; 10)
            </text>
            <text x={470} y={310} fill="rgba(255,255,255,0.2)" fontSize="11" textAnchor="end">
              Overserved Zone
            </text>

            {/* Render Outcome Points. The SVG is one image with a summary; the
                real controls are the overlay buttons rendered below it. */}
            {rendered.map((plot) => {
              const { outcome, cx, cy } = plot;
              const isSelected = selectedOutcomeId === outcome.id;
              const isHovered = activeOutcome?.id === outcome.id;

              let nodeColor = plot.underserved ? "#fbbf24" : "var(--studio-indigo)";
              if (plot.score >= 15) nodeColor = "#f87171";

              return (
                <g key={outcome.id}>
                  {/* Pulse ring for underserved */}
                  {plot.underserved && (
                    <circle
                      cx={cx}
                      cy={cy}
                      r={isSelected ? 16 : 12}
                      fill="none"
                      stroke={nodeColor}
                      strokeWidth="1.5"
                      opacity="0.4"
                    >
                      {!reducedMotion && (
                        <>
                          <animate
                            attributeName="r"
                            values={isSelected ? "12;18;12" : "8;14;8"}
                            dur="3s"
                            repeatCount="indefinite"
                          />
                          <animate
                            attributeName="opacity"
                            values="0.6;0.1;0.6"
                            dur="3s"
                            repeatCount="indefinite"
                          />
                        </>
                      )}
                    </circle>
                  )}

                  {/* Main Node Point */}
                  <circle
                    cx={cx}
                    cy={cy}
                    r={isSelected ? 9 : isHovered ? 8 : 6}
                    fill={nodeColor}
                    stroke="#0b0d13"
                    strokeWidth="2"
                    filter={plot.underserved || isSelected ? "url(#glowEffect)" : undefined}
                  >
                    <title>{`${outcome.id} · ${formatSample(outcome)}`}</title>
                  </circle>

                  {/* Node Label */}
                  <text
                    x={cx}
                    y={cy - 12}
                    fill={isSelected || isHovered ? "#ffffff" : "var(--studio-muted)"}
                    fontSize={isSelected ? "12" : "10"}
                    fontWeight={isSelected || isHovered ? "700" : "500"}
                    textAnchor="middle"
                  >
                    {plotLabel(outcome.statement)}
                  </text>
                </g>
              );
            })}
          </svg>
          ) : (
            <p className="caption" role="status">
              Nothing can be plotted until an outcome has both ratings.
            </p>
          )}

          {rendered.map((plot) => {
            const { outcome } = plot;
            const id = outcome.id;
            if (!id) {
              return null;
            }
            const isSelected = selectedOutcomeId === id;
            return (
              <button
                key={id}
                ref={(element) => {
                  if (element) {
                    nodeRefs.current.set(id, element);
                  } else {
                    nodeRefs.current.delete(id);
                  }
                }}
                type="button"
                className={`matrix-node${isSelected ? " matrix-node--selected" : ""}${highlightedOutcomeId === id ? " matrix-node--highlighted" : ""}`}
                data-highlighted={highlightedOutcomeId === id ? "true" : undefined}
                style={{ left: `${(plot.cx / 500) * 100}%`, top: `${(plot.cy / 360) * 100}%` }}
                tabIndex={id === rovingId ? 0 : -1}
                aria-pressed={isSelected}
                aria-label={`${id}, ${outcome.statement ?? "Outcome"}, opportunity score ${formatOpportunityScore(plot.score)}, ${plot.underserved ? "underserved" : "served"}`}
                onClick={() => onSelectOutcome(id)}
                onFocus={() => {
                  setFocusedId(id);
                  onHoverOutcome(outcome);
                }}
                onBlur={() => onHoverOutcome(null)}
                onMouseEnter={() => onHoverOutcome(outcome)}
                onMouseLeave={() => onHoverOutcome(null)}
                onKeyDown={(event) => onNodeKeyDown(event, plot)}
              />
            );
          })}

          <ul className="sr-only" aria-label="Opportunities on the map">
            {rendered.map((plot) => (
              <li key={plot.outcome.id}>
                {plot.outcome.id} — {plot.outcome.statement ?? "Outcome"}: importance{" "}
                {plot.importance}, satisfaction {plot.satisfaction}, opportunity score{" "}
                {formatOpportunityScore(plot.score)}
                {plot.underserved ? ", underserved" : ""}
              </li>
            ))}
          </ul>
          {capped ? (
            <p className="caption" role="status">
              Showing the {MATRIX_POINT_LIMIT} highest-opportunity outcomes of {plotted.length}.{" "}
              <button
                type="button"
                className="quiet-action"
                onClick={() => setShowAll(true)}
              >
                Plot all {plotted.length}
              </button>
            </p>
          ) : null}
        </div>
      </div>

      {/* Selected / Hovered Details Card Sidebar */}
      <div>
        {activeOutcome ? (
          <div style={{ position: "sticky", top: 16 }}>
            <OutcomeCard
              // Re-key on the scoring target so "Score me" reopens the form
              // even when the card is already mounted for that outcome.
              key={
                scoringOutcomeId != null && scoringOutcomeId === activeOutcome.id
                  ? `${activeOutcome.id}:scoring`
                  : activeOutcome.id
              }
              outcome={activeOutcome}
              sample={sample}
              detail
              startEditing={scoringOutcomeId != null && scoringOutcomeId === activeOutcome.id}
            />
          </div>
        ) : (
          <div
            style={{
              padding: 24,
              borderRadius: 12,
              border: "1px dashed var(--studio-border)",
              textAlign: "center",
              color: "var(--studio-muted)",
              fontSize: "0.88rem",
            }}
          >
            Click or hover over any point in the Matrix to inspect detailed metrics, customer trace evidence, and simulate bet impact.
          </div>
        )}
      </div>
    </div>
  );
}

function OpportunityTableView({
  outcomes,
  evidence,
  selectedOutcomeId,
  sourceCounts,
  onSelectOutcome,
}: {
  outcomes: Outcome[];
  evidence: Evidence[];
  selectedOutcomeId: string | null;
  sourceCounts: Map<string, number>;
  onSelectOutcome: (id: string) => void;
}) {
  return (
    <div style={{ overflowX: "auto", border: "1px solid var(--studio-border)", borderRadius: 12 }}>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.88rem", textAlign: "left" }}>
        <thead>
          <tr style={{ background: "rgba(255, 255, 255, 0.03)", borderBottom: "1px solid var(--studio-border)", color: "var(--studio-muted)" }}>
            <th style={{ padding: "10px 14px" }}>Desired Outcome Statement</th>
            <th style={{ padding: "10px 14px", textAlign: "right" }}>Importance</th>
            <th style={{ padding: "10px 14px", textAlign: "right" }}>Satisfaction</th>
            <th style={{ padding: "10px 14px", textAlign: "right" }}>Opp. Score</th>
            <th style={{ padding: "10px 14px" }}>Band</th>
            <th style={{ padding: "10px 14px" }}>Sample</th>
            <th style={{ padding: "10px 14px", textAlign: "center" }}>Sources</th>
            <th style={{ padding: "10px 14px", textAlign: "center" }}>Status</th>
            <th style={{ padding: "10px 14px" }}>Backed by</th>
            <th style={{ padding: "10px 14px" }}>Advances</th>
          </tr>
        </thead>
        <tbody>
          {outcomes.map((outcome, idx) => {
            const scored = hasScore(outcome.opportunity_score);
            const underserved = scored && isUnderserved(outcome.opportunity_score);
            const isSelected = selectedOutcomeId === outcome.id;
            const linkedEvidence = evidence.filter((item) => item.outcome_id === outcome.id);
            const confidence = scoreConfidence(outcome, linkedEvidence);

            return (
              <tr
                key={outcome.id ?? idx}
                role="row"
                tabIndex={0}
                aria-selected={isSelected}
                title={outcome.id ?? undefined}
                onClick={() => outcome.id && onSelectOutcome(outcome.id)}
                onKeyDown={(event) => {
                  if ((event.key === "Enter" || event.key === " ") && outcome.id) {
                    event.preventDefault();
                    onSelectOutcome(outcome.id);
                  }
                }}
                style={{
                  borderBottom: "1px solid var(--studio-border)",
                  cursor: "pointer",
                  background: isSelected
                    ? "rgba(129, 140, 248, 0.12)"
                    : underserved
                    ? "rgba(251, 191, 36, 0.03)"
                    : "transparent",
                  transition: "background 0.15s ease",
                }}
              >
                <td style={{ padding: "10px 14px", color: "var(--studio-text)" }}>
                  {outcome.statement}
                </td>
                <td style={{ padding: "10px 14px", textAlign: "right", fontWeight: 600 }}>
                  {outcome.importance ?? "—"}
                </td>
                <td style={{ padding: "10px 14px", textAlign: "right", fontWeight: 600 }}>
                  {outcome.satisfaction ?? "—"}
                </td>
                <td
                  style={{
                    padding: "10px 14px",
                    textAlign: "right",
                    fontWeight: 800,
                    color: underserved ? "var(--studio-amber)" : "inherit",
                  }}
                >
                  {scored ? formatOpportunityScore(outcome.opportunity_score) : "—"}
                </td>
                <td
                  style={{
                    padding: "10px 14px",
                    color: "var(--studio-muted)",
                    whiteSpace: "nowrap",
                  }}
                  title="The band around the score; an estimate has no band"
                >
                  {formatBand(outcome)}
                </td>
                <td
                  style={{
                    padding: "10px 14px",
                    color: "var(--studio-muted)",
                    whiteSpace: "nowrap",
                  }}
                  title="How many people stand behind each score, and how it was obtained"
                >
                  {formatSample(outcome)}
                  {(() => {
                    // The M2-14 chip marks exactly the outcomes the shared
                    // advisory flags; it never hides or re-ranks a row.
                    const advisory = nAdvisory(outcome);
                    return advisory ? (
                      <span
                        className="studio-pill"
                        data-testid={`advisory-${outcome.id}`}
                        title={advisory.message}
                        style={{
                          marginLeft: 6,
                          background: "rgba(251, 191, 36, 0.15)",
                          color: "var(--studio-amber)",
                          fontSize: "0.68rem",
                        }}
                      >
                        n&lt;{advisory.threshold}
                      </span>
                    ) : null;
                  })()}
                </td>
                <td style={{ padding: "10px 14px", textAlign: "center" }}>
                  {outcome.id ? (sourceCounts.get(outcome.id) ?? 0) : 0}
                </td>
                <td style={{ padding: "10px 14px", textAlign: "center" }}>
<span
                      className="studio-pill"
                      style={{
                        background: underserved ? "rgba(251, 191, 36, 0.15)" : "rgba(255,255,255,0.05)",
                        color: underserved ? "var(--studio-amber)" : "var(--studio-muted)",
                      }}
                    >
                      {scored ? (underserved ? "UNDERSERVED" : "NORMAL") : UNSCORED_LABEL}
                    </span>
                </td>
                <td style={{ padding: "10px 14px" }}>
                  {scored ? (
                    <span
                      className={`badge badge--${confidencePill(confidence).variant}`}
                      title={confidence.basis}
                    >
                      {confidence.label}
                    </span>
                  ) : (
                    <span style={{ color: "var(--studio-muted)" }}>—</span>
                  )}
                </td>
                <td style={{ padding: "10px 14px", color: "var(--studio-muted)", fontSize: "0.82rem" }}>
                  {formatAdvances(outcome)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
