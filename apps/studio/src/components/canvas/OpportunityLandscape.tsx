import { useEffect, useMemo, useRef, useState } from "react";

import {
  fetchAlternativeLinks,
  searchOutcomes,
  type OutcomeSearchResult,
} from "../../api/studioApi";
import { JOB_STAGES } from "../../domain/jobStages";
import {
  canvasHasRecords,
  canvasStatus,
  isBrowserCanvas,
  keptByBrowserCaption,
  savedCopyCaption,
} from "../../lib/canvasProvenance";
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
import { useStudio } from "../../state/StudioContext";
import { useCanvasActions, useCanvasState } from "../../state/canvas/CanvasContext";
import type { Evidence, Outcome, OutcomeAlternativeLink, StudioError } from "../../types";
import { clamp } from "../../ui/clamp";
import { FailurePanel } from "../FailurePanel";
import { ShareAction } from "../ShareAction";
import { GhostMetrics, GhostOpportunityCards } from "../Skeletons";
import { CloseIcon, CompassIcon, FileIcon, SearchIcon } from "../icons";
import { OutcomeCard } from "./OutcomeCard";
import { ScorePopover } from "./ScorePopover";

type ViewMode = "matrix" | "cards" | "table";

const VIEW_OPTIONS: Array<{ id: ViewMode; label: string }> = [
  { id: "matrix", label: "Matrix" },
  { id: "cards", label: "Cards" },
  { id: "table", label: "Table" },
];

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
  const { deleteThesis, openPanel, setPeek, theses, focusedSubject, focusSubject, settings } =
    useStudio();
  const { canvasState, canvasCached } = useCanvasState();
  const { refreshCanvas } = useCanvasActions();
  const [scoreBand, setScoreBand] = useState<"all" | "underserved">("all");
  const [stageFacet, setStageFacet] = useState("");
  const [confidenceFacet, setConfidenceFacet] = useState("");
  const [searchPage, setSearchPage] = useState(0);
  const [searchRetryNonce, setSearchRetryNonce] = useState(0);
  const [workaroundOnly, setWorkaroundOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [selectedOutcomeId, setSelectedOutcomeId] = useState<string | null>(
    focusedSubject?.kind === "outcome" ? focusedSubject.id : null,
  );
  // The outcome whose score form should open on the card, set by "Score me" so
  // the reader lands on the one control that fixes a missing score.
  const [scoringOutcomeId, setScoringOutcomeId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>("matrix");
  const [popOutcome, setPopOutcome] = useState<Outcome | null>(null);
  const [hoveredOutcome, setHoveredOutcome] = useState<Outcome | null>(null);
  const [showAllPoints, setShowAllPoints] = useState(false);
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
  const browserBoard = isBrowserCanvas(canvas);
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
  const scoredCount = averageScore.scored;
  const unscoredCount = averageScore.unscored;
  const underservedShare =
    scoredCount > 0 ? Math.min(100, Math.max(0, (underservedCount / scoredCount) * 100)) : 0;

  const stepStageById = useMemo(() => {
    const map = new Map<string, string>();
    for (const step of canvas?.steps ?? []) {
      if (step.id && step.stage) {
        map.set(step.id, step.stage);
      }
    }
    return map;
  }, [canvas?.steps]);

  const localStageFacets = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const step of canvas?.steps ?? []) {
      if (step.stage) {
        counts[step.stage] = counts[step.stage] ?? 0;
      }
    }
    let stageTotal = 0;
    for (const outcome of outcomes) {
      if (!sample) {
        if (
          scoreBand === "underserved" &&
          (!hasScore(outcome.opportunity_score) ||
            outcome.opportunity_score < UNDERSERVED_THRESHOLD)
        ) {
          continue;
        }
        if (confidenceFacet) {
          const recorded = hasScore(outcome.importance) && hasScore(outcome.satisfaction);
          if (confidenceFacet === "scored" && !recorded) {
            continue;
          }
          if (confidenceFacet === "unscored" && recorded) {
            continue;
          }
        }
        if (searchQuery.trim()) {
          const query = searchQuery.toLowerCase();
          const stmt = outcome.statement?.toLowerCase() ?? "";
          const id = outcome.id?.toLowerCase() ?? "";
          if (!(stmt.includes(query) || id.includes(query))) {
            continue;
          }
        }
      }
      stageTotal += 1;
      if (outcome.step_id) {
        const stage = stepStageById.get(outcome.step_id);
        if (stage) {
          counts[stage] = (counts[stage] ?? 0) + 1;
        }
      }
    }
    const stageOrder = new Map(JOB_STAGES.map((stage, index) => [stage.id, index]));
    const entries = Object.entries(counts).sort(([a], [b]) => {
      const indexA = stageOrder.get(a.toLowerCase());
      const indexB = stageOrder.get(b.toLowerCase());
      if (indexA !== undefined && indexB !== undefined) return indexA - indexB;
      if (indexA !== undefined) return -1;
      if (indexB !== undefined) return 1;
      return a.localeCompare(b);
    });
    return { entries, total: stageTotal };
  }, [canvas?.steps, outcomes, sample, scoreBand, confidenceFacet, searchQuery, stepStageById]);

  const localFiltered = useMemo(() => {
    return outcomes.filter((outcome) => {
      // A demonstration board cannot be narrowed (#680): on seed data the
      // text/band controls explain instead of pretending to filter a store.
      if (!sample) {
        if (
          scoreBand === "underserved" &&
          (!hasScore(outcome.opportunity_score) ||
            outcome.opportunity_score < UNDERSERVED_THRESHOLD)
        ) {
          return false;
        }
        if (confidenceFacet) {
          const recorded = hasScore(outcome.importance) && hasScore(outcome.satisfaction);
          if (confidenceFacet === "scored" && !recorded) {
            return false;
          }
          if (confidenceFacet === "unscored" && recorded) {
            return false;
          }
        }
        if (stageFacet) {
          const stage = outcome.step_id ? stepStageById.get(outcome.step_id) : undefined;
          if (stage !== stageFacet) {
            return false;
          }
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
  }, [
    outcomes,
    sample,
    scoreBand,
    confidenceFacet,
    stageFacet,
    stepStageById,
    workaroundOnly,
    linksByOutcome,
    searchQuery,
  ]);

  const narrowing =
    searchQuery.trim() !== "" || scoreBand !== "all" || stageFacet !== "" || confidenceFacet !== "";
  // Keep server narrowing active during warm refreshes (when records are already
  // cached/on screen) so a background refresh never flashes local filtering.
  // Browser-only boards (no sidecar) narrow locally instead of calling the API.
  const serverMode =
    narrowing &&
    !sample &&
    !browserBoard &&
    (canvasState.kind === "ready" || (isLoading && hasRecords));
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
    // searchKey already stringifies every query input; canvas is included so a
    // completed warm refresh re-queries the store while retaining the matching
    // page in serverRead until the refreshed response arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverMode, searchKey, canvas]);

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
      // Selecting a card peeks its detail over the canvas rather than reflowing
      // the grid, and the selection is stored so reopening the lens restores it.
      setPeek({ kind: "card", id: next });
    } else {
      setScoringOutcomeId(null);
      setPeek(null);
    }
  }

  function scoreOutcome(id: string) {
    setSelectedOutcomeId(id);
    setScoringOutcomeId(id);
    focusSubject("outcome", id);
  }

  const hasActiveFilters = Boolean(
    searchQuery.trim() || scoreBand !== "all" || stageFacet || confidenceFacet || workaroundOnly,
  );

  function clearFilters() {
    setSearchQuery("");
    setScoreBand("all");
    setStageFacet("");
    setConfidenceFacet("");
    setWorkaroundOnly(false);
    setSearchPage(0);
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

  const selectedOutcome = useMemo(
    () =>
      selectedOutcomeId
        ? filteredOutcomes.find((outcome) => outcome.id === selectedOutcomeId) ?? null
        : null,
    [selectedOutcomeId, filteredOutcomes],
  );
  const activeOutcome = useMemo(
    () => selectedOutcome ?? hoveredOutcome ?? sortedOutcomes[0] ?? null,
    [selectedOutcome, hoveredOutcome, sortedOutcomes],
  );
  // The plot only labels a point the reader is actively inspecting: a selected
  // outcome, or the one under the pointer or keyboard focus. The resting chart
  // stays clean and keeps every tick readable.
  const plotInspectedOutcome = selectedOutcome ?? hoveredOutcome;

  // Stage-dimension total: includes unstaged outcomes (step_id === null) that
  // match all non-stage filters, rather than summing named stage buckets only.
  const stageAllCount = serverResult
    ? (serverResult.facets.stage_total ??
      (Object.values(serverResult.facets.stage).reduce((sum, count) => sum + count, 0) ||
        (stageFacet === "" ? serverResult.total : 0)))
    : 0;

  if (showEmpty) {
    return (
      <section className="fade-in landscape landscape--empty">
        <div className="studio-empty" role="status">
          <span className="studio-empty__icon" aria-hidden="true">
            <CompassIcon size={20} />
          </span>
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
    <section className="fade-in landscape">
      <h2 className="sr-only">Opportunity Landscape</h2>

      <div className="landscape__topline">
        <div className="landscape__toolbar">
          <div className="landscape__views" role="group" aria-label="Landscape view">
            {VIEW_OPTIONS.map((option) => (
              <button
                key={option.id}
                type="button"
                className="landscape__view"
                aria-pressed={viewMode === option.id}
                onClick={() => setViewMode(option.id)}
              >
                {option.label}
              </button>
            ))}
          </div>

          <div className="landscape__actions">
            <button
              type="button"
              className="landscape__action"
              onClick={() => openPanel("brief")}
              disabled={!hasRecords}
              aria-label="Export brief"
              title={hasRecords ? "The document a review reads" : "Nothing to brief yet"}
            >
              <FileIcon size={14} aria-hidden="true" />
              <span>Brief</span>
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
      </div>

      <div className="landscape__decision">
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
        <section className="landscape-insight" aria-label="Opportunity summary">
          <div className="landscape-insight__head">
            <div className="landscape-insight__copy">
              <p className="landscape-insight__line">
                {scoredCount > 0 ? (
                  <>
                    <strong>{underservedCount}</strong> of {scoredCount} scored{" "}
                    {scoredCount === 1 ? "outcome is" : "outcomes are"} underserved
                  </>
                ) : (
                  "No scored outcomes yet"
                )}
              </p>
              <div className="landscape-insight__bar" aria-hidden="true">
                <span style={{ width: `${underservedShare}%` }} />
              </div>
            </div>
            <div className="landscape-insight__avg">
              <span className="landscape-insight__value">
                {averageScore.mean == null
                  ? UNSCORED_LABEL
                  : formatOpportunityScore(averageScore.mean)}
              </span>
              <span className="landscape-insight__label">Avg score</span>
            </div>
          </div>
          <p className="landscape-insight__meta">
            <span>
              {jobs.length} {jobs.length === 1 ? "job" : "jobs"}
            </span>
            <span>
              {linkedQuotes} {linkedQuotes === 1 ? "quote" : "quotes"}
            </span>
            {scoredCount > 0 ? (
              <span>{`${scoredCount} scored · ${unscoredCount} not scored`}</span>
            ) : (
              <span>{`${UNSCORED_LABEL} — add ratings to place outcomes`}</span>
            )}
          </p>
        </section>
      )}

        {/* Control bar: one search field, two compact facets, and a reset that
            only appears when a filter is actually narrowing the board. */}
        {canvasState.kind === "error" ? null : (
          <div className="landscape-controls">
          <div className="landscape-search">
            <SearchIcon size={15} aria-hidden="true" />
            <label className="sr-only" htmlFor="opportunity-search">
              Search outcomes
            </label>
            <input
              ref={searchInputRef}
              id="opportunity-search"
              type="text"
              className="landscape-search__input"
              placeholder="Search outcomes"
              value={searchQuery}
              disabled={isLoading && !hasRecords}
              onChange={(event) => {
                setSearchQuery(event.target.value);
                setSearchPage(0);
              }}
            />
            {searchQuery ? (
              <button
                type="button"
                className="landscape-search__clear"
                aria-label="Clear search"
                onClick={() => {
                  setSearchQuery("");
                  setSearchPage(0);
                  searchInputRef.current?.focus();
                }}
              >
                <CloseIcon size={12} aria-hidden="true" />
              </button>
            ) : null}
          </div>
          <div className="landscape-filters" role="group" aria-label="Filters">
            <label
              className="landscape-filter landscape-filter--select"
              data-active={scoreBand !== "all" ? "true" : undefined}
              title={`Narrow by opportunity score band (underserved is above ${UNDERSERVED_THRESHOLD}).`}
            >
              <select
                aria-label="Score band"
                className="landscape-filter__select"
                value={scoreBand}
                disabled={isLoading && !hasRecords}
                onChange={(event) => {
                  setScoreBand(event.target.value as "all" | "underserved");
                  setSearchPage(0);
                }}
              >
                <option value="all">All scores</option>
                <option value="underserved">Underserved ({UNDERSERVED_THRESHOLD}+)</option>
              </select>
            </label>
            <label
              className="landscape-filter landscape-filter--select"
              data-active={confidenceFacet !== "" ? "true" : undefined}
              title="Narrow by whether an outcome has both importance and satisfaction recorded."
            >
              <select
                aria-label="Score recorded"
                className="landscape-filter__select"
                value={confidenceFacet}
                disabled={isLoading && !hasRecords}
                onChange={(event) => {
                  setConfidenceFacet(event.target.value);
                  setSearchPage(0);
                }}
              >
                <option value="">
                  All recorded
                  {serverResult
                    ? ` (${serverResult.facets.confidence.scored + serverResult.facets.confidence.unscored})`
                    : ""}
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
              className="landscape-filter"
              title={
                alternativesReadFailed
                  ? "The alternatives inventory could not be read; the facet is unavailable rather than treating every outcome as not a workaround."
                  : "Outcomes whose only recorded solution is a workaround."
              }
            >
              <input
                type="checkbox"
                className="landscape-filter__input"
                data-testid="facet-only-workaround"
                aria-label="Only Workaround"
                checked={workaroundOnly}
                disabled={isLoading || alternativesReadFailed}
                onChange={(event) => setWorkaroundOnly(event.target.checked)}
              />
              Workaround
            </label>
            {hasActiveFilters ? (
              <button
                type="button"
                className="landscape-clear"
                disabled={isLoading && !hasRecords}
                onClick={clearFilters}
              >
                Clear filters
              </button>
            ) : null}
          </div>
          </div>
        )}
      </div>

      {sample && narrowing ? (
        <p className="caption" role="status" style={{ marginBottom: 12 }}>
          This demonstration board cannot be narrowed — it is not connected to a store.
          Open the sidecar-backed Studio to search outcomes.
        </p>
      ) : null}

      {(serverMode && serverResult) ||
      (!sample && hasRecords && localStageFacets.entries.length > 0) ? (
        <div className="landscape-stage-bar">
          <span className="landscape-stage-bar__label">Stage:</span>
          <button
            type="button"
            className="landscape-stage-pill"
            aria-pressed={stageFacet === ""}
            onClick={() => {
              setStageFacet("");
              setSearchPage(0);
            }}
          >
            All ({serverMode && serverResult ? stageAllCount : localStageFacets.total})
          </button>
          {(serverMode && serverResult
            ? Object.entries(serverResult.facets.stage)
            : localStageFacets.entries
          ).map(([stage, count]) => (
            <button
              key={stage}
              type="button"
              className="landscape-stage-pill"
              aria-pressed={stageFacet === stage}
              onClick={() => {
                setStageFacet(stageFacet === stage ? "" : stage);
                setSearchPage(0);
              }}
            >
              {stage} ({count})
            </button>
          ))}
          {serverMode && serverResult ? (
            <span className="landscape-pager">
              <span className="landscape-pager__meta">
                Page {searchPage + 1} of{" "}
                {Math.max(1, Math.ceil(serverResult.total / SEARCH_PAGE_SIZE))} ·{" "}
                {serverResult.total} outcomes
              </span>
              <button
                type="button"
                className="landscape-stage-pill"
                aria-label="Previous page"
                disabled={searchPage === 0}
                onClick={() => setSearchPage((page) => Math.max(0, page - 1))}
              >
                Previous
              </button>
              <button
                type="button"
                className="landscape-stage-pill"
                aria-label="Next page"
                disabled={(searchPage + 1) * SEARCH_PAGE_SIZE >= serverResult.total}
                onClick={() => setSearchPage((page) => page + 1)}
              >
                Next
              </button>
            </span>
          ) : null}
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
      ) : filteredOutcomes.length === 0 ? (
        <div className="landscape-no-results" role="status">
          <p>No opportunities match the current filter criteria.</p>
          {hasActiveFilters ? (
            <button type="button" className="landscape-clear" onClick={clearFilters}>
              Clear filters
            </button>
          ) : null}
        </div>
      ) : viewMode === "matrix" ? (
        <OpportunityPlot
          outcomes={filteredOutcomes}
          selectedOutcomeId={selectedOutcomeId}
          onSelectOutcome={toggleOutcome}
          onHoverOutcome={setHoveredOutcome}
          activeOutcome={activeOutcome}
          inspectedOutcome={plotInspectedOutcome}
          scoringOutcomeId={scoringOutcomeId}
          showAll={showAllPoints}
          onShowAll={() => setShowAllPoints(true)}
          sample={sample}
        />
      ) : viewMode === "table" ? (
        <OpportunityTableView
          outcomes={sortedOutcomes}
          evidence={evidence}
          selectedOutcomeId={selectedOutcomeId}
          sourceCounts={sourceCounts}
          onSelectOutcome={toggleOutcome}
          onExplainScore={setPopOutcome}
          explainOpenForId={popOutcome?.id ?? null}
          sample={sample}
        />
      ) : (
        <div className="landscape-cards">
          {sortedOutcomes.map((outcome, index) => (
            <OutcomeCard
              outcome={outcome}
              sample={sample}
              key={outcome.id ?? index}
              onSelect={(id) => toggleOutcome(id)}
            />
          ))}
        </div>
      )}

      {/* The plot draws only scored outcomes, so the ones it cannot place are
          listed here with the one action that fixes that. Nothing is invented to
          fill the gap: the count and the statements come from the store. */}
      {viewMode === "matrix" && canvasState.kind !== "error" && unscoredOutcomes.length > 0 ? (
        <section className="unscored-list landscape-unplotted" aria-label="Not plotted outcomes">
          <h2 className="catchup-title">{`Not plotted — missing ratings (${unscoredOutcomes.length})`}</h2>
          <p className="caption">
            These outcomes are missing a rating the matrix needs to place them. Add
            ratings to plot each one.
          </p>
          <ul className="landscape-unplotted__list">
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
                  className="landscape-unplotted__row"
                  title={outcome.id ?? undefined}
                >
                  <div className="landscape-unplotted__copy">
                    <span className="landscape-unplotted__statement">
                      {(outcome.statement ?? "").trim() || "Outcome"}
                    </span>
                    <span className="landscape-unplotted__missing">
                      {outcome.id ? `${shortOutcomeId(outcome.id)} · ` : ""}
                      {missing ? `missing ${missing}` : "missing opportunity score"}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="landscape-score-action"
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
        <section className="landscape-theses" aria-label="Saved opportunity theses">
          <h2 className="catchup-title">Opportunity theses</h2>
          <p className="caption">
            Scored bets you saved to share, with the reasoning that makes them reviewable.
          </p>
          <div className="landscape-theses__list">
            {theses.map((thesis) => (
              <article
                className="card"
                key={thesis.id}
                aria-label={`Thesis ${thesis.outcome_id}`}
                title={thesis.outcome_id}
              >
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

      {popOutcome ? (
        <ScorePopover
          outcome={popOutcome}
          evidenceCount={evidence.filter((item) => item.outcome_id === popOutcome.id).length}
          readOnly
          onClose={() => setPopOutcome(null)}
        />
      ) : null}
    </section>
  );
}

interface MatrixViewProps {
  outcomes: Outcome[];
  selectedOutcomeId: string | null;
  onSelectOutcome: (id: string) => void;
  onHoverOutcome: (outcome: Outcome | null) => void;
  /** The outcome the detail card shows: selected, hovered, or the top one. */
  activeOutcome: Outcome | null;
  /** The outcome the plot actively labels and rings: selected or hovered only. */
  inspectedOutcome?: Outcome | null;
  /** The outcome whose score form should open on the detail card. */
  scoringOutcomeId?: string | null;
  /** The one outcome the tour points at, ringed apart from the rest. */
  highlightedOutcomeId?: string | null;
  /** Controlled override for lifting the Plot all choice above filter unmounts. */
  showAll?: boolean;
  onShowAll?: () => void;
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
const AXIS_TICKS = [0, 2, 4, 6, 8, 10];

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
 * A plot label has to fit between neighbouring points: the HTML label would run
 * across the matrix otherwise. The full text stays in the table, the card and
 * the node's accessible name.
 */
const PLOT_LABEL_MAX = 28;

function plotLabel(statement: string | undefined): string {
  const label = (statement ?? "").trim() || "Outcome";
  return label.length > PLOT_LABEL_MAX ? `${label.slice(0, PLOT_LABEL_MAX - 1)}…` : label;
}

/** Local stores mint UUIDs; keep short ids whole and shorten the long ones. */
function shortOutcomeId(id: string | undefined): string {
  const value = id ?? "Outcome";
  return value.length > 16 ? `${value.slice(0, 8)}…` : value;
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
  inspectedOutcome = null,
  scoringOutcomeId = null,
  showAll,
  onShowAll,
  sample = false,
  highlightedOutcomeId = null,
  compact = false,
}: MatrixViewProps) {
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [internalShowAll, setInternalShowAll] = useState(false);
  const effectiveShowAll = showAll ?? internalShowAll;
  const plotRef = useRef<HTMLDivElement>(null);
  const nodeRefs = useRef(new Map<string, HTMLButtonElement>());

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
        cx: plotX(clamp(satisfaction, 0, 10)),
        cy: plotY(clamp(importance, 0, 10)),
      };
    });

  // Above the fold: the highest-opportunity outcomes, which is what the
  // landscape exists to show. The tail is one click away rather than in the
  // first render.
  const capped = !effectiveShowAll && plotted.length > MATRIX_POINT_LIMIT;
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

  const activePlot = inspectedOutcome?.id
    ? rendered.find((plot) => plot.outcome.id === inspectedOutcome.id) ?? null
    : null;
  const labelSide = activePlot
    ? activePlot.cx <= 190
      ? "start"
      : activePlot.cx >= 310
        ? "end"
        : "center"
    : "center";
  const labelVertical = activePlot && activePlot.cy < 58 ? "below" : "above";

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

  function resolveOutcomeAtPointer(
    clientX: number,
    clientY: number,
    fallback: Outcome,
  ): Outcome {
    const box = plotRef.current?.getBoundingClientRect();
    if (!box || box.width <= 0 || box.height <= 0 || (clientX === 0 && clientY === 0)) {
      return fallback;
    }
    const svgX = ((clientX - box.left) / box.width) * 500;
    const svgY = ((clientY - box.top) / box.height) * 360;
    let nearest = fallback;
    let nearestDistance = Infinity;
    for (const candidate of rendered) {
      if (!candidate.outcome.id) {
        continue;
      }
      const distance = Math.hypot(candidate.cx - svgX, candidate.cy - svgY);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearest = candidate.outcome;
      }
    }
    return nearest;
  }

  const detailKind =
    activeOutcome && selectedOutcomeId && activeOutcome.id === selectedOutcomeId
      ? "selected"
      : activeOutcome && inspectedOutcome && activeOutcome.id === inspectedOutcome.id
        ? "inspected"
        : "top";
  const detailHeading =
    detailKind === "selected"
      ? "Selected outcome"
      : detailKind === "inspected"
        ? "Inspected outcome"
        : "Top opportunity";

  return (
    <div
      className={`opportunity-matrix${compact ? " opportunity-matrix--compact" : ""}`}
    >
      <section className="landscape-figure" aria-label="Opportunity landscape chart">
        <div className="landscape-figure__caption">
          <span className="landscape-legend">
            <span className="landscape-legend__item">
              <span
                className="landscape-legend__dot landscape-legend__dot--underserved"
                aria-hidden="true"
              />
              {`Underserved (>${UNDERSERVED_THRESHOLD})`}
            </span>
            <span className="landscape-legend__item">
              <span
                className="landscape-legend__dot landscape-legend__dot--served"
                aria-hidden="true"
              />
              Served
            </span>
          </span>
          <span className="landscape-figure__axes">Importance ↑ · Satisfaction →</span>
        </div>

        {!nothingPlottable ? (
          <div ref={plotRef} className="opportunity-matrix__plot">
            <svg
              className="landscape-chart"
              role="img"
              aria-labelledby="opportunity-map-title"
              aria-describedby="opportunity-map-desc"
              viewBox="0 0 500 360"
            >
              <title id="opportunity-map-title">Opportunity map</title>
              <desc id="opportunity-map-desc">{summary}</desc>
              <defs>
                <clipPath id="landscape-plot-clip">
                  <rect
                    x={PLOT_LEFT}
                    y={PLOT_TOP}
                    width={PLOT_WIDTH}
                    height={PLOT_DATA_BOTTOM - PLOT_TOP}
                    rx="10"
                  />
                </clipPath>
              </defs>

              <rect
                className="landscape-plot__field"
                x={PLOT_LEFT}
                y={PLOT_TOP}
                width={PLOT_WIDTH}
                height={PLOT_DATA_BOTTOM - PLOT_TOP}
                rx="10"
              />

              <g clipPath="url(#landscape-plot-clip)">
                {AXIS_TICKS.map((value) => {
                  const x = plotX(value);
                  const y = plotY(value);
                  return (
                    <g key={value}>
                      <line
                        className="landscape-plot__grid"
                        x1={x}
                        y1={PLOT_TOP}
                        x2={x}
                        y2={PLOT_DATA_BOTTOM}
                      />
                      <line
                        className="landscape-plot__grid"
                        x1={PLOT_LEFT}
                        y1={y}
                        x2={PLOT_RIGHT}
                        y2={y}
                      />
                    </g>
                  );
                })}

                {/* Underserved region: high importance, low satisfaction. */}
                <polygon className="landscape-plot__zone" points={underservedPolygonPoints} />
                <line
                  className="landscape-plot__boundary"
                  x1={plotX(0)}
                  y1={plotY(underservedBoundaryImportance(0))}
                  x2={plotX(10)}
                  y2={plotY(underservedBoundaryImportance(10))}
                />
              </g>

              {rendered.map((plot) => {
                const { outcome, cx, cy } = plot;
                const isSelected = selectedOutcomeId === outcome.id;
                const isActive = inspectedOutcome?.id === outcome.id;
                const isHovered = isActive;
                const isHighlighted = highlightedOutcomeId === outcome.id;
                return (
                  <g key={outcome.id}>
                    {(plot.underserved || isSelected || isActive) && (
                      <circle
                        className={`landscape-point__ring${
                          plot.underserved ? "" : " landscape-point__ring--served"
                        }${isActive ? " is-active" : ""}${isHighlighted ? " is-highlighted" : ""}`}
                        cx={cx}
                        cy={cy}
                        r={isSelected ? 15 : 11.5}
                      />
                    )}
                    <circle
                      className={`landscape-point__dot landscape-point__dot--${
                        plot.underserved ? "underserved" : "served"
                      }${isSelected ? " is-selected" : ""}${isActive ? " is-active" : ""}`}
                      cx={cx}
                      cy={cy}
                      r={isSelected ? 8 : isHovered ? 7 : 6}
                    >
                      <title>{`${outcome.id} · ${formatSample(outcome)}`}</title>
                    </circle>
                  </g>
                );
              })}
            </svg>

            <div className="landscape-ticks" aria-hidden="true">
              {AXIS_TICKS.map((value) => (
                <span
                  key={`x-${value}`}
                  className="landscape-ticks__x"
                  style={{ left: `${(plotX(value) / 500) * 100}%` }}
                >
                  {value}
                </span>
              ))}
              {AXIS_TICKS.map((value) => (
                <span
                  key={`y-${value}`}
                  className="landscape-ticks__y"
                  style={{ top: `${(plotY(value) / 360) * 100}%` }}
                >
                  {value}
                </span>
              ))}
            </div>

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
                  className={`matrix-node${isSelected ? " matrix-node--selected" : ""}${
                    highlightedOutcomeId === id ? " matrix-node--highlighted" : ""
                  }`}
                  data-highlighted={highlightedOutcomeId === id ? "true" : undefined}
                  style={{
                    left: `${(plot.cx / 500) * 100}%`,
                    top: `${(plot.cy / 360) * 100}%`,
                  }}
                  tabIndex={id === rovingId ? 0 : -1}
                  aria-pressed={isSelected}
                  aria-label={`${id}, ${outcome.statement ?? "Outcome"}, opportunity score ${formatOpportunityScore(plot.score)}, ${plot.underserved ? "underserved" : "served"}`}
                  onClick={(event) => {
                    const target =
                      event.detail === 0
                        ? outcome
                        : resolveOutcomeAtPointer(event.clientX, event.clientY, outcome);
                    if (target.id) {
                      onSelectOutcome(target.id);
                    }
                  }}
                  onFocus={() => {
                    setFocusedId(id);
                    onHoverOutcome(outcome);
                  }}
                  onBlur={() => onHoverOutcome(null)}
                  onMouseEnter={(event) =>
                    onHoverOutcome(
                      resolveOutcomeAtPointer(event.clientX, event.clientY, outcome),
                    )
                  }
                  onMouseMove={(event) =>
                    onHoverOutcome(
                      resolveOutcomeAtPointer(event.clientX, event.clientY, outcome),
                    )
                  }
                  onMouseLeave={() => onHoverOutcome(null)}
                  onKeyDown={(event) => onNodeKeyDown(event, plot)}
                />
              );
            })}

            {activePlot ? (
              <span
                className="landscape-point-label"
                aria-hidden="true"
                data-side={labelSide}
                data-vertical={labelVertical}
                data-underserved={activePlot.underserved ? "true" : undefined}
                style={{
                  left: `${(activePlot.cx / 500) * 100}%`,
                  top: `${(activePlot.cy / 360) * 100}%`,
                }}
              >
                <span className="landscape-point-label__text">
                  {plotLabel(activePlot.outcome.statement)}
                </span>
                <span className="landscape-point-label__score">
                  {formatOpportunityScore(activePlot.score)}
                </span>
              </span>
            ) : null}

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
          </div>
        ) : (
          <div className="landscape-plot-empty" role="status">
            <p>Nothing can be plotted until an outcome has both ratings.</p>
          </div>
        )}

        {capped ? (
          <p className="landscape-figure__cap" role="status">
            Showing the {MATRIX_POINT_LIMIT} highest-opportunity outcomes of {plotted.length}.{" "}
            <button
              type="button"
              className="quiet-action"
              onClick={() => (onShowAll ? onShowAll() : setInternalShowAll(true))}
            >
              Plot all {plotted.length}
            </button>
          </p>
        ) : null}
      </section>

      {/* Selected / hovered outcome: full width below the plot, never a squeezed
          sidebar that steals the chart's room. */}
      <section className="landscape-detail" aria-label={detailHeading}>
        <div className="landscape-detail__head">
          <span className="landscape-detail__eyebrow">{detailHeading}</span>
          {activeOutcome ? (
            <span className="landscape-detail__hint">Hover or click a point to inspect</span>
          ) : null}
        </div>
        {activeOutcome ? (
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
        ) : (
          <div className="landscape-detail__empty">
            Click or hover over any point in the matrix to inspect its ratings,
            evidence, and next move.
          </div>
        )}
      </section>
    </div>
  );
}

function OpportunityTableView({
  outcomes,
  evidence,
  selectedOutcomeId,
  sourceCounts,
  onSelectOutcome,
  onExplainScore,
  explainOpenForId,
  sample = false,
}: {
  outcomes: Outcome[];
  evidence: Evidence[];
  selectedOutcomeId: string | null;
  sourceCounts: Map<string, number>;
  onSelectOutcome: (id: string) => void;
  onExplainScore: (outcome: Outcome) => void;
  explainOpenForId: string | null;
  /** Seed rows explain nothing: the card keeps them as plain badges too. */
  sample?: boolean;
}) {
  return (
    <div className="landscape-table" role="region" aria-label="Outcomes table">
      <table>
        <thead>
          <tr>
            <th scope="col">Desired Outcome Statement</th>
            <th scope="col" className="landscape-table__num landscape-table__col--ratings">
              Importance
            </th>
            <th scope="col" className="landscape-table__num landscape-table__col--ratings">
              Satisfaction
            </th>
            <th scope="col" className="landscape-table__num">
              Opp. Score
            </th>
            <th scope="col" className="landscape-table__col--band" title="The band around the score; an estimate has no band">
              Band
            </th>
            <th
              scope="col"
              className="landscape-table__col--sample"
              title="How many people stand behind each score, and how it was obtained"
            >
              Sample
            </th>
            <th scope="col" className="landscape-table__num landscape-table__col--sources">
              Sources
            </th>
            <th scope="col">Status</th>
            <th scope="col" className="landscape-table__col--backed">
              Backed by
            </th>
            <th scope="col" className="landscape-table__col--advances">
              Advances
            </th>
          </tr>
        </thead>
        <tbody>
          {outcomes.map((outcome, idx) => {
            const scored = hasScore(outcome.opportunity_score);
            const underserved = scored && isUnderserved(outcome.opportunity_score);
            const isSelected = selectedOutcomeId === outcome.id;
            const linkedEvidence = evidence.filter((item) => item.outcome_id === outcome.id);
            const confidence = scoreConfidence(outcome, linkedEvidence);
            const advisory = nAdvisory(outcome);

            return (
              <tr
                key={outcome.id ?? idx}
                className="landscape-table__row"
                role="row"
                tabIndex={0}
                aria-selected={isSelected}
                title={outcome.id ?? undefined}
                onClick={() => outcome.id && onSelectOutcome(outcome.id)}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) {
                    return;
                  }
                  if ((event.key === "Enter" || event.key === " ") && outcome.id) {
                    event.preventDefault();
                    onSelectOutcome(outcome.id);
                  }
                }}
              >
                <td className="landscape-table__statement">
                  <div>{outcome.statement}</div>
                  {scored ? (
                    <div className="landscape-table__compact-meta">
                      <span>Sample: {formatSample(outcome)}</span>
                      {advisory ? (
                        <span className="landscape-table__compact-advisory">
                          <span className="landscape-table__advisory">
                            n&lt;{advisory.threshold}
                          </span>{" "}
                          {advisory.message}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </td>
                <td className="landscape-table__num landscape-table__col--ratings">
                  {outcome.importance ?? "—"}
                </td>
                <td className="landscape-table__num landscape-table__col--ratings">
                  {outcome.satisfaction ?? "—"}
                </td>
                <td
                  className={`landscape-table__num landscape-table__score${
                    underserved ? " is-underserved" : ""
                  }`}
                >
                  {scored && outcome.id && !sample ? (
                    <button
                      type="button"
                      className="quiet-action"
                      aria-haspopup="dialog"
                      aria-expanded={explainOpenForId === outcome.id}
                      aria-controls="score-popover"
                      aria-label={`Explain score ${formatOpportunityScore(outcome.opportunity_score)} for ${outcome.statement ?? outcome.id}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        onExplainScore(outcome);
                      }}
                      onKeyDown={(event) => {
                        // Enter/Space must activate this button, not select
                        // the row: keep the keydown from the row handler.
                        event.stopPropagation();
                      }}
                    >
                      {formatOpportunityScore(outcome.opportunity_score)}
                    </button>
                  ) : scored ? (
                    formatOpportunityScore(outcome.opportunity_score)
                  ) : (
                    "—"
                  )}
                </td>
                <td
                  className="landscape-table__muted landscape-table__col--band"
                  title="The band around the score; an estimate has no band"
                >
                  {formatBand(outcome)}
                </td>
                <td
                  className="landscape-table__muted landscape-table__col--sample"
                  title="How many people stand behind each score, and how it was obtained"
                >
                  {formatSample(outcome)}
                  {advisory ? (
                    <span
                      className="landscape-table__advisory"
                      data-testid={`advisory-${outcome.id}`}
                      title={advisory.message}
                    >
                      n&lt;{advisory.threshold}
                    </span>
                  ) : null}
                </td>
                <td className="landscape-table__num landscape-table__col--sources">
                  {outcome.id ? (sourceCounts.get(outcome.id) ?? 0) : 0}
                </td>
                <td>
                  <span
                    className={`landscape-table__status ${
                      scored
                        ? underserved
                          ? "is-underserved"
                          : "is-served"
                        : "is-unscored"
                    }`}
                  >
                    {scored ? (underserved ? "Underserved" : "Served") : UNSCORED_LABEL}
                  </span>
                </td>
                <td className="landscape-table__col--backed">
                  {scored ? (
                    <span
                      className={`badge badge--${confidencePill(confidence).variant}`}
                      title={confidence.basis}
                    >
                      {confidence.label}
                    </span>
                  ) : (
                    <span className="landscape-table__muted">—</span>
                  )}
                </td>
                <td className="landscape-table__muted landscape-table__col--advances">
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
