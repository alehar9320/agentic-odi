import { isSimulatedCanvas } from "../lib/canvasProvenance";
import { useState } from "react";

import {
  formatMemberMean,
  formatOpportunityScore,
  isUnderserved,
  opportunityScore,
  segmentBasisLine,
  summarizeMemberScores,
} from "../lib/odi";
import { useStudio } from "../state/StudioContext";
import type { SegmentBasis } from "../types";
import { readActions } from "./actions";
import { clamp } from "./clamp";
import { ActionRow, MeterBar, ScorePill, StatValue, type NodeProps } from "./primitives";
import { num, str, type Tone } from "./props";
import { Markdown } from "../components/chat/Markdown";
import { downloadMarkdown } from "../lib/export";

/* ------------------------------------------------------------------ */
/* Shared readers                                                      */
/* ------------------------------------------------------------------ */

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function recordList(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(record) : [];
}

/** One member outcome as the board resolved it: id, statement, stored score. */
interface SegmentMember {
  id: string;
  statement: string;
  opportunityScore: number | null;
}

/**
 * Read the resolved member list defensively. The catalog guarantees the shape;
 * this keeps a hand-built node from crashing the card. A missing score stays
 * `null` — it is never coerced to a number here.
 */
function memberList(value: unknown): SegmentMember[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const members: SegmentMember[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) {
      continue;
    }
    const candidate = entry as Record<string, unknown>;
    if (typeof candidate.id !== "string" || candidate.id === "") {
      continue;
    }
    const score = candidate.opportunityScore;
    members.push({
      id: candidate.id,
      statement:
        typeof candidate.statement === "string" && candidate.statement !== ""
          ? candidate.statement
          : "Untitled outcome",
      opportunityScore: typeof score === "number" && Number.isFinite(score) ? score : null,
    });
  }
  return members;
}

function scoreOf(source: Record<string, unknown>): number | null {
  const explicit = source.opportunityScore;
  if (typeof explicit === "number" && Number.isFinite(explicit)) {
    return explicit;
  }
  const importance = source.importance;
  const satisfaction = source.satisfaction;
  if (typeof importance === "number" && typeof satisfaction === "number") {
    return opportunityScore(importance, satisfaction);
  }
  return null;
}

function bandLabel(score: number | null): string {
  if (score == null) {
    return "Unscored";
  }
  return `${isUnderserved(score) ? "Underserved" : "Served"} · ${formatOpportunityScore(score)}`;
}

function bandTone(score: number | null): Tone {
  if (score == null) {
    return "neutral";
  }
  return isUnderserved(score) ? "warning" : "positive";
}

/* ------------------------------------------------------------------ */
/* outcome-card                                                        */
/* ------------------------------------------------------------------ */

export function OutcomeCard({ node }: NodeProps) {
  const id = str(node.props, "id", "Outcome");
  const statement = str(node.props, "statement");
  const importance = num(node.props, "importance", 0);
  const satisfaction = num(node.props, "satisfaction", 0);
  const evidence = str(node.props, "evidence");
  const score = scoreOf(node.props);
  const underserved = isUnderserved(score);
  const sample = node.props.sample === true;

  return (
    <article
      className={`ui-card ui-card--outcome${underserved ? " ui-card--urgent" : ""}`}
      aria-label={`Outcome ${id}`}
      title={id}
    >
      <header className="ui-card__head">
        <span className="ui-card__id">Outcome</span>
        {sample ? (
          <span
            className="badge badge--amber"
            title="This is bundled sample data, not yours."
          >
            Sample
          </span>
        ) : null}
        <ScorePill tone={bandTone(score)}>{bandLabel(score)}</ScorePill>
      </header>

      <p className="ui-card__statement">{statement}</p>

      <div className="ui-card__meters">
        <MeterBar label="Importance" value={importance} tone="info" />
        <MeterBar label="Satisfaction today" value={satisfaction} tone={bandTone(score)} />
      </div>

      <p className="ui-card__formula">
        Opportunity = importance + max(importance − satisfaction, 0) ={" "}
        <b>{formatOpportunityScore(score)}</b>
      </p>

      {evidence ? (
        <blockquote className="ui-card__evidence">
          <Markdown source={evidence} />
        </blockquote>
      ) : null}

      <ActionRow actions={readActions(node.props)} />
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* opportunity-thesis                                                  */
/* ------------------------------------------------------------------ */

export function OpportunityThesis({ node }: NodeProps) {
  const title = str(node.props, "title");
  const importance = num(node.props, "importance", 0);
  const satisfaction = num(node.props, "satisfaction", 0);
  const gap = str(node.props, "gap");
  const thesis = str(node.props, "thesis");
  const nextMove = str(node.props, "next_move") || str(node.props, "nextMove");
  const score = scoreOf(node.props);

  return (
    <article
      className={`ui-card ui-card--thesis${isUnderserved(score) ? " ui-card--urgent" : ""}`}
      aria-label={`Opportunity thesis: ${title}`}
    >
      <header className="ui-card__head">
        <span className="ui-card__id">Opportunity thesis</span>
        <ScorePill tone={bandTone(score)}>{bandLabel(score)}</ScorePill>
      </header>

      <h4 className="ui-card__title">{title}</h4>

      <div className="ui-card__meters">
        <MeterBar label="Importance" value={importance} tone="info" />
        <MeterBar label="Satisfaction today" value={satisfaction} tone={bandTone(score)} />
      </div>

      {gap ? (
        <p className="ui-thesis__gap">
          <b>The gap:</b> {gap}
        </p>
      ) : null}

      {thesis ? (
        <blockquote className="ui-thesis__claim">
          <Markdown source={thesis} />
        </blockquote>
      ) : null}

      {nextMove ? (
        <aside className="ui-callout ui-callout--info">
          <div className="ui-callout__body">
            <div className="ui-callout__title">Next move</div>
            <Markdown source={nextMove} />
          </div>
        </aside>
      ) : null}

      <ActionRow actions={readActions(node.props)} />
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* opportunity-board                                                   */
/* ------------------------------------------------------------------ */

export function OpportunityBoard({ node }: NodeProps) {
  const title = str(node.props, "title");
  const rows = recordList(node.props.outcomes)
    .map((outcome) => ({
      id: str(outcome, "id"),
      statement: str(outcome, "statement"),
      score: scoreOf(outcome),
    }))
    .sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity));

  return (
    <article className="ui-card ui-card--board" aria-label={title || "Opportunity board"}>
      {title ? <h4 className="ui-card__title">{title}</h4> : null}

      <div className="ui-table-wrap">
        <table className="ui-table">
          <thead>
            <tr>
              <th scope="col">Outcome</th>
              <th scope="col">Opportunity</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => {
              const underserved = isUnderserved(row.score);
              return (
                <tr
                  className={underserved ? "ui-table__row--urgent" : undefined}
                  key={`${row.id || index}-${index}`}
                >
                  <td>
                    <span className="ui-card__id" title={row.id || undefined}>
                      Outcome
                    </span>
                    <span className="ui-table__statement">{row.statement}</span>
                  </td>
                  <td>
                    <ScorePill tone={bandTone(row.score)}>
                      {formatOpportunityScore(row.score)}
                    </ScorePill>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <ActionRow actions={readActions(node.props)} />
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* impact-simulation                                                   */
/* ------------------------------------------------------------------ */

function Phase({ tone: phaseTone, label, items }: { tone: Tone; label: string; items: string[] }) {
  return (
    <div className={`ui-phase ui-tone--${phaseTone}`}>
      <div className="ui-phase__label">{label}</div>
      <ul className="ui-phase__items">
        {items.map((item, index) => (
          <li key={`${index}-${item.slice(0, 12)}`}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

export function ImpactSimulation({ node }: NodeProps) {
  const outcome = record(node.props.outcome);
  const outcomeId = str(outcome, "id", "Outcome");
  const statement = str(outcome, "statement");
  const bet = str(node.props, "bet");
  const verdict = str(node.props, "verdict");
  const metrics = recordList(node.props.metrics);
  const provenance = str(node.props, "provenance");

  return (
    <article
      className="ui-card ui-card--impact"
      aria-label={`Impact simulation for ${outcomeId}`}
      title={outcomeId}
    >
      <header className="ui-card__head">
        <span className="ui-card__id">Outcome</span>
        <span className="ui-caption">Impact simulation</span>
        <span className="badge badge--amber">Simulated</span>
      </header>

      <p className="ui-card__statement">{statement}</p>

      {provenance === "simulated" ? (
        <p className="ui-caption">Simulated — no model behind this number</p>
      ) : null}

      <div className="ui-bet">
        <span className="ui-bet__label">The bet</span>
        <span className="ui-bet__value">{bet}</span>
      </div>

      <div className="ui-grid ui-grid--2 ui-gap--sm">
        <Phase tone="critical" label="Today" items={stringList(node.props.before)} />
        <Phase tone="positive" label="With this shipped" items={stringList(node.props.after)} />
      </div>

      {metrics.length > 0 ? (
        <div
          className={`ui-grid ui-grid--${clamp(metrics.length, 2, 3)} ui-gap--sm`}
        >
          {metrics.map((metric, index) => (
            <div className="ui-stat" key={`${index}-${str(metric, "label")}`}>
              <div className="ui-stat__label">{str(metric, "label")}</div>
              <div className="ui-stat__value">{str(metric, "value")}</div>
              {str(metric, "delta") ? (
                <div className="ui-stat__delta">{str(metric, "delta")}</div>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}

      {verdict ? (
        <aside className="ui-callout ui-callout--info">
          <div className="ui-callout__body">
            <Markdown source={verdict} />
          </div>
        </aside>
      ) : null}

      <ActionRow actions={readActions(node.props)} />
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* evidence-quote                                                      */
/* ------------------------------------------------------------------ */

const SEVERITY_TONE: Record<string, Tone> = {
  low: "neutral",
  medium: "info",
  high: "warning",
  critical: "critical",
};

export function EvidenceQuote({ node }: NodeProps) {
  const source = str(node.props, "source");
  const quote = str(node.props, "quote");
  const linkedTo = str(node.props, "linkedTo");
  const severity = str(node.props, "severity");

  return (
    <article className="ui-card ui-card--evidence" aria-label={`Evidence from ${source}`}>
      <header className="ui-card__head">
        <span className="ui-card__id">{source}</span>
        {severity ? (
          <ScorePill tone={SEVERITY_TONE[severity] ?? "neutral"}>{severity}</ScorePill>
        ) : null}
      </header>

      <blockquote className="ui-quote">
        <Markdown source={quote} />
      </blockquote>

      {linkedTo ? <p className="ui-caption">Linked to {linkedTo}</p> : null}

      <ActionRow actions={readActions(node.props)} />
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* job-map                                                             */
/* ------------------------------------------------------------------ */

export function JobMap({ node }: NodeProps) {
  const job = str(node.props, "job");
  const steps = recordList(node.props.steps);

  return (
    <article className="ui-card ui-card--jobmap" aria-label={`Job map for ${job}`}>
      <header className="ui-card__head">
        <span className="ui-card__id">Job map</span>
      </header>
      <p className="ui-card__statement">{job}</p>

      <ol className="ui-jobmap">
        {steps.map((step, index) => {
          const stage = str(step, "stage");
          const note = str(step, "note");
          return (
            <li className="ui-jobmap__step" key={`${index}-${str(step, "name")}`}>
              <span className="ui-jobmap__index">{index + 1}</span>
              <span className="ui-jobmap__body">
                <span className="ui-jobmap__name">{str(step, "name")}</span>
                {stage ? <span className="ui-jobmap__stage">{stage}</span> : null}
                {note ? <span className="ui-jobmap__note">{note}</span> : null}
              </span>
            </li>
          );
        })}
      </ol>

      <ActionRow actions={readActions(node.props)} />
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* theme-tree                                                          */
/* ------------------------------------------------------------------ */

/**
 * The branch's best score, or the reason it has none. A theme that holds nothing and a theme
 * whose outcomes were never scored are two different sayings, and neither is a zero: an
 * unmeasured branch is not evidence of low opportunity.
 */
function rollupTop(theme: Record<string, unknown>): string {
  const top = theme.top_opportunity;
  if (typeof top === "number" && Number.isFinite(top)) {
    return formatOpportunityScore(top);
  }
  if (!num(theme, "outcomes", 0)) {
    return "no outcomes yet";
  }
  if (!num(theme, "measured", 0)) {
    return "nothing measured yet";
  }
  return "no top recorded";
}

export function ThemeTree({ node }: NodeProps) {
  const title = str(node.props, "title");
  const rows = recordList(node.props.themes).map((theme) => ({
    id: str(theme, "theme_id", "—"),
    name: str(theme, "name"),
    isChild: typeof theme.parent_id === "string" && theme.parent_id !== "",
    outcomes: num(theme, "outcomes", 0),
    measured: num(theme, "measured", 0),
    top: rollupTop(theme),
    statement: str(theme, "top_statement"),
  }));

  return (
    <article className="ui-card ui-card--board" aria-label={title || "Theme tree"}>
      {title ? <h4 className="ui-card__title">{title}</h4> : null}

      <div className="ui-table-wrap">
        <table className="ui-table">
          <thead>
            <tr>
              <th scope="col">Theme</th>
              <th scope="col">Outcomes</th>
              <th scope="col">Measured</th>
              <th scope="col">Top opportunity</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr
                className={row.isChild ? "ui-themmtree__row--child" : undefined}
                key={`${row.id}-${index}`}
              >
                <td>{row.name}</td>
                <td>{row.outcomes}</td>
                <td>{row.measured}</td>
                <td>
                  {row.top}
                  {row.statement ? (
                    <span className="ui-table__statement">{row.statement}</span>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ActionRow actions={readActions(node.props)} />
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* decision-record                                                     */
/* ------------------------------------------------------------------ */

const STATUS_TONE: Record<string, Tone> = {
  proposed: "info",
  approved: "positive",
  rejected: "critical",
};

export function DecisionRecord({ node }: NodeProps) {
  const title = str(node.props, "title");
  const bet = str(node.props, "bet");
  const rationale = str(node.props, "rationale");
  const outcomeId = str(node.props, "outcomeId");
  const status = str(node.props, "status");

  return (
    <article className="ui-card ui-card--decision" aria-label={title}>
      <header className="ui-card__head">
        <span className="ui-card__id">Decision record</span>
        {status ? <ScorePill tone={STATUS_TONE[status] ?? "neutral"}>{status}</ScorePill> : null}
      </header>

      <h4 className="ui-card__title">{title}</h4>

      <dl className="ui-fields">
        <div className="ui-field">
          <dt>The bet</dt>
          <dd>{bet}</dd>
        </div>
        {outcomeId ? (
          <div className="ui-field">
            <dt>Serves</dt>
            <dd title={outcomeId}>{str(node.props, "statement") || "an outcome"}</dd>
          </div>
        ) : null}
        <div className="ui-field">
          <dt>Why</dt>
          <dd>
            <Markdown source={rationale} />
          </dd>
        </div>
      </dl>

      <ActionRow actions={readActions(node.props)} />
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* decision-memo                                                       */
/* ------------------------------------------------------------------ */

export function DecisionMemo({ node }: NodeProps) {
  const title = str(node.props, "title");
  const markdown = str(node.props, "markdown");
  const html = str(node.props, "html");
  const source = str(node.props, "source");
  const generatedAt = str(node.props, "generated_at");
  const schemaVersion =
    typeof node.props.schema_version === "number" ? node.props.schema_version : null;
  const drafted = node.props.drafted === true;
  const fallback = html ? "decision-memo.html" : "decision-memo.md";
  const filename = str(node.props, "filename") || fallback;
  const downloadBody = html || markdown;

  const meta: string[] = [];
  if (source) {
    meta.push(`Source: ${source}`);
  }
  if (generatedAt) {
    meta.push(`Generated ${generatedAt}`);
  }
  if (schemaVersion != null) {
    meta.push(`Schema v${schemaVersion}`);
  }

  return (
    <article className="ui-card ui-card--memo" aria-label={title || "Decision memo"}>
      <header className="ui-card__head">
        <span className="ui-card__id">Decision memo</span>
        {drafted ? <ScorePill tone="info">Includes drafted framing</ScorePill> : null}
      </header>

      {title ? <h4 className="ui-card__title">{title}</h4> : null}

      {meta.length > 0 ? <p className="ui-memo__meta">{meta.join(" · ")}</p> : null}

      {markdown ? (
        <div className="ui-memo__body">
          <Markdown source={markdown} />
        </div>
      ) : (
        <p className="ui-memo__empty">Nothing to export yet — no memo was assembled.</p>
      )}

      <div className="ui-memo__actions">
        <button
          type="button"
          className="ui-action ui-action--primary"
          disabled={!downloadBody}
          onClick={() =>
            downloadMarkdown(
              downloadBody,
              filename,
              html ? "text/html;charset=utf-8" : "text/markdown;charset=utf-8",
            )
          }
        >
          Download memo
        </button>
      </div>

      <ActionRow actions={readActions(node.props)} />
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* outcome-compare                                                     */
/* ------------------------------------------------------------------ */

function compareCell(value: unknown): { text: string; measured: boolean } {
  const text = typeof value === "string" ? value : value == null ? "" : String(value);
  return { text, measured: text !== "not measured" };
}

export function OutcomeCompare({ node }: NodeProps) {
  const title = str(node.props, "title");
  const columns = stringList(node.props.columns);
  const rows = recordList(node.props.rows).map((row) => ({
    label: str(row, "label"),
    cells: (Array.isArray(row.cells) ? row.cells : []).map(compareCell),
  }));

  return (
    <article className="ui-card ui-card--compare" aria-label={title || "Comparison"}>
      {title ? <h4 className="ui-card__title">{title}</h4> : null}

      {rows.length > 0 && columns.length > 0 ? (
        <div className="ui-table-wrap">
          <table className="ui-table ui-table--compare">
            <thead>
              <tr>
                <th scope="col">Axis</th>
                {columns.map((column, index) => (
                  <th scope="col" key={`${column}-${index}`}>
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={`${row.label}-${index}`}>
                  <th scope="row">{row.label}</th>
                  {row.cells.map((cell, cellIndex) => (
                    <td key={cellIndex} className={cell.measured ? undefined : "ui-table__missing"}>
                      {cell.text || "—"}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="ui-brief__empty">Nothing to compare yet — pick two outcomes.</p>
      )}

      <ActionRow actions={readActions(node.props)} />
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* opportunity-brief                                                   */
/* ------------------------------------------------------------------ */

const NOT_MEASURED = "not measured";

/** A band label for a score, or `not measured` when none was supplied. */
function briefBand(band: string, score: number | null): string {
  if (score == null) {
    return NOT_MEASURED;
  }
  const label = band || (isUnderserved(score) ? "underserved" : score === 10 ? "appropriate" : "overserved");
  return `${label} · ${formatOpportunityScore(score)}`;
}

function BriefOutcomeRow({ item }: { item: Record<string, unknown> }) {
  const statement = str(item, "statement");
  const band = str(item, "band");
  const score = typeof item.score === "number" && Number.isFinite(item.score) ? item.score : null;
  const n = typeof item.n === "number" && Number.isFinite(item.n) ? item.n : null;
  const method = str(item, "method");
  const quote = str(item, "quote");
  const source = str(item, "source");

  return (
    <li className="ui-brief__outcome">
      <p className="ui-brief__statement">{statement}</p>
      <div className="ui-brief__meta">
        <ScorePill tone={score == null ? "neutral" : isUnderserved(score) ? "warning" : "positive"}>
          {briefBand(band, score)}
        </ScorePill>
        <span className="ui-brief__sample">Sample: {n == null ? NOT_MEASURED : n}</span>
        {method ? <span className="ui-brief__method">Method: {method}</span> : null}
      </div>
      {quote ? <blockquote className="ui-brief__quote">“{quote}”</blockquote> : null}
      {source ? <p className="ui-brief__source">Source: {source}</p> : null}
    </li>
  );
}

export function OpportunityBrief({ node }: NodeProps) {
  const title = str(node.props, "title");
  const job = str(node.props, "job");
  const decision = str(node.props, "decision");
  const generatedAt = str(node.props, "generated_at");
  const evidenceCount =
    typeof node.props.evidence_count === "number" ? node.props.evidence_count : null;
  const outcomes = recordList(node.props.outcomes);

  return (
    <article className="ui-card ui-card--brief" aria-label={title || "Opportunity brief"}>
      <header className="ui-card__head">
        <span className="ui-card__id">The case</span>
        {evidenceCount != null ? (
          <span className="ui-brief__evidence">{evidenceCount} evidence records</span>
        ) : null}
      </header>

      <h4 className="ui-card__title">{title}</h4>
      <p className="ui-brief__job">{job}</p>

      {decision ? (
        <div className="ui-brief__decision">
          <span className="ui-brief__decision-label">The decision we are considering</span>
          <p>{decision}</p>
        </div>
      ) : null}

      {outcomes.length > 0 ? (
        <ul className="ui-brief__outcomes">
          {outcomes.map((item, index) => (
            <BriefOutcomeRow key={`${str(item, "statement")}-${index}`} item={item} />
          ))}
        </ul>
      ) : (
        <p className="ui-brief__empty">No scored outcomes yet — nothing to show here.</p>
      )}

      {generatedAt ? <p className="ui-brief__generated">Generated {generatedAt}</p> : null}

      <ActionRow actions={readActions(node.props)} />
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* roadmap                                                             */
/* ------------------------------------------------------------------ */

function RoadmapMeasurement({ label, value }: { label: string; value: unknown }) {
  const measured = typeof value === "number" && Number.isFinite(value);
  return (
    <span className="ui-roadmap__measure">
      {label}: {measured ? formatOpportunityScore(value) : NOT_MEASURED}
    </span>
  );
}

export function Roadmap({ node }: NodeProps) {
  const title = str(node.props, "title");
  const entries = recordList(node.props.entries);
  const exclusionNote = str(node.props, "exclusion_note");
  const undecidedCount =
    typeof node.props.undecided_count === "number" ? node.props.undecided_count : null;

  const rows = entries.map((entry, index) => {
    const period = str(entry, "period");
    return {
      entry,
      index,
      period,
      showPeriod: period !== (index > 0 ? str(entries[index - 1], "period") : null),
    };
  });

  return (
    <article className="ui-card ui-card--roadmap" aria-label={title || "Outcome roadmap"}>
      {title ? <h4 className="ui-card__title">{title}</h4> : null}

      {entries.length > 0 ? (
        <ol className="ui-roadmap" aria-label="Roadmap entries">
          {rows.map(({ entry, index, period, showPeriod }) => {
            const statement = str(entry, "statement");
            const decisionId = str(entry, "decision_id");
            return (
              <li className="ui-roadmap__entry" key={`${decisionId}-${statement}-${index}`}>
                {showPeriod ? <span className="ui-roadmap__period">{period}</span> : null}
                <p className="ui-roadmap__statement">{statement}</p>
                <div className="ui-roadmap__meta">
                  <RoadmapMeasurement label="Baseline" value={entry.baseline} />
                  <RoadmapMeasurement label="Target" value={entry.target} />
                  <span className="ui-roadmap__decision">Decision: {decisionId}</span>
                </div>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className="ui-brief__empty">No decisions yet.</p>
      )}

      {exclusionNote ? (
        <p className="ui-roadmap__exclusions">
          {undecidedCount != null ? `${undecidedCount} undecided · ` : ""}
          {exclusionNote}
        </p>
      ) : null}

      <ActionRow actions={readActions(node.props)} />
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* segment-card                                                        */
/* ------------------------------------------------------------------ */

const VERDICT_LABEL: Record<string, string> = {
  underserved: "Underserved",
  overserved: "Overserved",
  appropriately_served: "Appropriately served",
  unknown: "Not enough signal",
};

const VERDICT_TONE: Record<string, Tone> = {
  underserved: "warning",
  overserved: "info",
  appropriately_served: "positive",
  unknown: "neutral",
};

function formatConfidence(confidence: number): string {
  return `${Math.round(confidence * 100)}%`;
}

export function SegmentCard({ node }: NodeProps) {
  const id = str(node.props, "id", "Segment");
  const name = str(node.props, "name", "Segment");
  const people = str(node.props, "people");
  const jobStatement = str(node.props, "jobStatement");
  const rationale = str(node.props, "rationale");
  const verdict = str(node.props, "verdict", "unknown");
  const confidence = num(node.props, "confidence", 0);
  const outcomeIds = stringList(node.props.outcomeIds);
  const unclustered = stringList(node.props.unclustered);
  const inferred = node.props.peopleInferred === true;
  // Core derives the basis; an absent or unexpected value reads as the
  // candidate default, never as evidence.
  const basis: SegmentBasis =
    str(node.props, "basis", "job_step_inference") === "research_evidence"
      ? "research_evidence"
      : "job_step_inference";
  const members = memberList(node.props.members);
  const missingMembers = num(node.props, "missingMembers", 0);
  const scoreSummary = summarizeMemberScores(members.map((member) => member.opportunityScore));
  const { focusSubject, openDetail } = useStudio();

  function openMember(outcomeId: string) {
    // The same focus path the landscape's own table uses, then the lens that
    // shows it. The board keeps its place: reopening the segments lens draws it
    // from the store, unchanged.
    focusSubject("outcome", outcomeId);
    openDetail("landscape", { kind: "outcome", id: outcomeId });
  }

  return (
    <article className="ui-card ui-card--segment" aria-label={`Segment: ${name}`} title={id}>
      <header className="ui-card__head">
        <span className="ui-card__id">Segment</span>
        {/* A verdict is never shown apart from the confidence behind it. */}
        <ScorePill tone={VERDICT_TONE[verdict] ?? "neutral"}>
          {`${VERDICT_LABEL[verdict] ?? verdict} · ${formatConfidence(confidence)} confidence`}
        </ScorePill>
      </header>

      <h4 className="ui-card__title">{name}</h4>

      <dl className="ui-fields">
        <div className="ui-field">
          <dt>Who</dt>
          <dd>
            {people}
            {inferred ? <span className="ui-caption"> — inferred from the outcomes</span> : null}
          </dd>
        </div>
        {jobStatement ? (
          <div className="ui-field">
            <dt>Job</dt>
            <dd>{jobStatement}</dd>
          </div>
        ) : null}
        <div className="ui-field">
          <dt>Evidence</dt>
          <dd title={outcomeIds.join(", ") || undefined}>{`${outcomeIds.length} outcomes`}</dd>
        </div>
        {rationale ? (
          <div className="ui-field">
            <dt>Why this verdict</dt>
            <dd>
              <Markdown source={rationale} />
            </dd>
          </div>
        ) : null}
      </dl>

      {members.length > 0 ? (
        <div className="ui-members">
          <p className="ui-members__label">Member outcomes</p>
          <ul className="ui-members__list">
            {members.map((member) => (
              <li key={member.id}>
                <button
                  type="button"
                  className="ui-member"
                  onClick={() => openMember(member.id)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      // Handle the activation ourselves and stop the native
                      // click, so Enter fires exactly one focus, not two.
                      event.preventDefault();
                      openMember(member.id);
                    }
                  }}
                  aria-label={`Open ${member.id}: ${member.statement}`}
                  title={member.id}
                >
                  <span className="ui-member__statement">{member.statement}</span>
                  <span
                    className={`ui-member__score${
                      isUnderserved(member.opportunityScore) ? " ui-member__score--underserved" : ""
                    }`}
                  >
                    {formatOpportunityScore(member.opportunityScore)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <p className="ui-members__mean">{formatMemberMean(scoreSummary)}</p>
          {missingMembers > 0 ? (
            <p className="ui-caption">
              {`${missingMembers} member outcome(s) are not on the canvas and are not shown.`}
            </p>
          ) : null}
        </div>
      ) : null}

      {/* The group's provenance is never left implicit: a group without
          evidence is a candidate, not a researched market (#475). One line,
          read from the basis core derives. */}
      <p className="ui-basis">{segmentBasisLine(basis, inferred)}</p>

      {unclustered.length > 0 ? (
        <p className="ui-caption">
          <span title={unclustered.join(", ")}>
            {`Unclustered — too few outcomes to be a market (${unclustered.length})`}
          </span>
        </p>
      ) : null}

      <ActionRow actions={readActions(node.props)} />
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* decision-review                                                     */
/* ------------------------------------------------------------------ */

const REVIEW_TONE: Record<string, Tone> = {
  improved: "positive",
  degraded: "warning",
  "no change": "neutral",
  no_evidence: "neutral",
  orphaned: "critical",
};

/** A signed change with its sign, or `not measured` when a snapshot lacked it. */
function reviewChange(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return NOT_MEASURED;
  }
  const sign = value > 0 ? "+" : "";
  return `${sign}${formatOpportunityScore(value)}`;
}

function ReviewOutcomeRow({ item }: { item: Record<string, unknown> }) {
  const statement = str(item, "statement");
  const state = str(item, "state");
  return (
    <li className="ui-review__outcome">
      <div className="ui-review__head">
        <p className="ui-review__statement">{statement || str(item, "outcome_id")}</p>
        <ScorePill tone={REVIEW_TONE[state] ?? "neutral"}>{state || "no_evidence"}</ScorePill>
      </div>
      <div className="ui-review__meta">
        <span>Satisfaction: {reviewChange(item.satisfaction_change)}</span>
        <span>Importance: {reviewChange(item.importance_change)}</span>
        <span>Opportunity: {reviewChange(item.opportunity_change)}</span>
      </div>
    </li>
  );
}

export function DecisionReview({ node }: NodeProps) {
  const title = str(node.props, "title");
  const summary = str(node.props, "summary");
  const decidedAt = str(node.props, "decided_at");
  const daysElapsed =
    typeof node.props.days_elapsed === "number" ? node.props.days_elapsed : null;
  const outcomes = recordList(node.props.outcomes);

  return (
    <article className="ui-card ui-card--review" aria-label={title || "Decision review"}>
      <header className="ui-card__head">
        <span className="ui-card__id">Decision review</span>
        {daysElapsed != null ? (
          <span className="ui-review__elapsed">{daysElapsed} days ago</span>
        ) : null}
      </header>

      {title ? <h4 className="ui-card__title">{title}</h4> : null}
      {decidedAt ? <p className="ui-review__decided">Decided {decidedAt}</p> : null}
      {summary ? <p className="ui-review__summary">{summary}</p> : null}

      {outcomes.length > 0 ? (
        <ul className="ui-review__outcomes">
          {outcomes.map((item, index) => (
            <ReviewOutcomeRow key={`${str(item, "outcome_id")}-${index}`} item={item} />
          ))}
        </ul>
      ) : (
        <p className="ui-brief__empty">This decision chose no outcomes yet.</p>
      )}

      <ActionRow actions={readActions(node.props)} />
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* bet                                                                 */
/* ------------------------------------------------------------------ */

const BET_TONE: Record<string, Tone> = {
  planned: "neutral",
  running: "info",
  measured: "positive",
  abandoned: "critical",
};

/** A measurement with no sign, or `not measured` when none was supplied. */
function measurement(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value)
    ? formatOpportunityScore(value)
    : NOT_MEASURED;
}

export function Bet({ node }: NodeProps) {
  const title = str(node.props, "title");
  const hypothesis = str(node.props, "hypothesis");
  const outcomeId = str(node.props, "outcome_id");
  const measureBy = str(node.props, "measure_by");
  const status = str(node.props, "status");

  return (
    <article className="ui-card ui-card--bet" aria-label={title || "Bet"}>
      <header className="ui-card__head">
        <span className="ui-card__id">Bet</span>
        {status ? <ScorePill tone={BET_TONE[status] ?? "neutral"}>{status}</ScorePill> : null}
      </header>

      {title ? <h4 className="ui-card__title">{title}</h4> : null}
      <p className="ui-bet__hypothesis">{hypothesis}</p>

      <dl className="ui-fields">
        <div className="ui-field">
          <dt>Baseline</dt>
          <dd>{measurement(node.props.baseline)}</dd>
        </div>
        <div className="ui-field">
          <dt>Target</dt>
          <dd>{measurement(node.props.target)}</dd>
        </div>
        <div className="ui-field">
          <dt>Measure by</dt>
          <dd>{measureBy || NOT_MEASURED}</dd>
        </div>
        {outcomeId ? (
          <div className="ui-field">
            <dt>Serves</dt>
            <dd>{outcomeId}</dd>
          </div>
        ) : null}
      </dl>

      <ActionRow actions={readActions(node.props)} />
    </article>
  );
}

const BAND_TONE: Record<string, Tone> = {
  underserved: "warning",
  appropriate: "positive",
  overserved: "critical",
  unscored: "neutral",
};

export function SegmentProfile({ node }: NodeProps) {
  const title = str(node.props, "title");
  const strategy = str(node.props, "strategy");
  const gaps = stringList(node.props.gaps);
  const total = num(node.props, "total_members", 0);
  const measured = num(node.props, "measured_count", 0);
  const ratio = typeof node.props.measured_ratio === "number" ? node.props.measured_ratio : null;

  return (
    <article className="ui-card ui-card--segment-profile" aria-label={title || "Segment profile"}>
      <header className="ui-card__head">
        <span className="ui-card__id">Segment</span>
        {title ? <h4 className="ui-card__title">{title}</h4> : null}
      </header>

      <dl className="ui-fields">
        <div className="ui-field">
          <dt>Members</dt>
          <dd>{total}</dd>
        </div>
        <div className="ui-field">
          <dt>Measured</dt>
          <dd>
            {measured}
            {ratio == null ? ` · ${NOT_MEASURED}` : ` · ${Math.round(ratio * 100)}%`}
          </dd>
        </div>
        <div className="ui-field">
          <dt>Underserved</dt>
          <dd>{num(node.props, "underserved_count", 0)}</dd>
        </div>
        <div className="ui-field">
          <dt>Overserved</dt>
          <dd>{num(node.props, "overserved_count", 0)}</dd>
        </div>
      </dl>

      {(["top_underserved", "top_overserved"] as const).map((key) => {
        const entries = recordList(node.props[key]);
        if (entries.length === 0) {
          return null;
        }
        return (
          <div className="ui-segment__group" key={key}>
            <h5 className="ui-segment__legend">
              {key === "top_underserved" ? "Most underserved" : "Most overserved"}
            </h5>
            <ul className="ui-segment__list">
              {entries.map((entry, index) => (
                <li key={`${key}-${index}`}>
                  <span>{str(entry, "statement") || str(entry, "outcome_id")}</span>
                  <ScorePill tone={BAND_TONE[str(entry, "band")] ?? "neutral"}>
                    {measurement(entry.score)}
                  </ScorePill>
                </li>
              ))}
            </ul>
          </div>
        );
      })}

      {strategy ? <p className="ui-segment__strategy">{strategy}</p> : null}

      {gaps.length > 0 ? (
        <ul className="ui-segment__gaps">
          {gaps.map((gap, index) => (
            <li key={`gap-${index}`}>{gap}</li>
          ))}
        </ul>
      ) : null}

      <ActionRow actions={readActions(node.props)} />
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* strategy-card                                                       */
/* ------------------------------------------------------------------ */

const KIND_LABEL: Record<string, string> = {
  differentiated: "Differentiated",
  disruptive: "Disruptive",
  new_market: "New-Market",
};

const KIND_TONE: Record<string, Tone> = {
  differentiated: "warning",
  disruptive: "info",
  new_market: "positive",
};

export function StrategyCard({ node }: NodeProps) {
  const kind = str(node.props, "kind");
  const thesis = str(node.props, "thesis");
  const segmentId = str(node.props, "segmentId");
  const bets = stringList(node.props.bets);
  const rejected = recordList(node.props.rejected);

  return (
    <article className="ui-card ui-card--strategy" aria-label={`${KIND_LABEL[kind] ?? kind} strategy`}>
      <header className="ui-card__head">
        <span className="ui-card__id">Innovation strategy</span>
        <ScorePill tone={KIND_TONE[kind] ?? "neutral"}>{KIND_LABEL[kind] ?? kind}</ScorePill>
        {segmentId ? <span className="ui-caption" title={segmentId}>for a segment</span> : null}
      </header>

      <p className="ui-card__statement">
        <Markdown source={thesis} />
      </p>

      {bets.length > 0 ? (
        <ul className="ui-bets">
          {bets.map((bet, index) => (
            <li className="ui-bets__item" key={`${index}-${bet.slice(0, 12)}`}>
              {bet}
            </li>
          ))}
        </ul>
      ) : null}

      {/* The paths this one beat: a recommendation without them is a conclusion. */}
      <div className="ui-rejected">
        <div className="ui-rejected__label">Paths this beat</div>
        {rejected.length === 0 ? (
          <p className="ui-rejected__why">
            No rejected paths recorded — this is a conclusion, not a recommendation.
          </p>
        ) : null}
        {rejected.map((item, index) => {
          const rejectedKind = str(item, "kind");
          return (
            <div className="ui-rejected__row" key={`${index}-${rejectedKind}`}>
              <span className="ui-rejected__kind">{KIND_LABEL[rejectedKind] ?? rejectedKind}</span>
              <span className="ui-rejected__why">{str(item, "why")}</span>
            </div>
          );
        })}
      </div>

      <ActionRow actions={readActions(node.props)} />
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* candidate-queue                                                     */
/* ------------------------------------------------------------------ */

const QUEUE_STATE_TONE: Record<string, Tone> = {
  loading: "info",
  ready: "neutral",
  empty: "neutral",
  failed: "critical",
};

const DECISION_TONE: Record<string, Tone> = {
  proposed: "info",
  accepted: "positive",
  merged: "positive",
  rejected: "critical",
};

/**
 * The review queue: each proposed candidate beside the sentence it came from.
 *
 * The card is a view, never an actor. Every decision is an intent the agent
 * turns into the same `PATCH /api/candidates/{id}` call the CLI uses, so there
 * is one state machine and one audit trail. A candidate is only ever shown as
 * decided because the agent said the write succeeded — this component never
 * removes a row on a click.
 */
export function CandidateQueue({ node }: NodeProps) {
  const interviewId = str(node.props, "interviewId");
  const state = str(node.props, "state", "ready");
  const message = str(node.props, "message");
  const target = str(node.props, "target");
  const candidates = recordList(node.props.candidates);
  const actions = readActions(node.props);

  const header = (
    <header className="ui-card__head">
      <span className="ui-card__id">Review queue</span>
      <ScorePill tone={QUEUE_STATE_TONE[state] ?? "neutral"}>{state}</ScorePill>
    </header>
  );

  if (state === "loading") {
    return (
      <article
        className="ui-card ui-card--queue"
        aria-busy="true"
        aria-label="Loading the review queue"
      >
        {header}
        <p className="ui-caption">Loading the proposed candidates…</p>
        <ActionRow actions={actions} />
      </article>
    );
  }

  if (state === "failed") {
    return (
      <article
        className="ui-card ui-card--queue ui-card--urgent"
        aria-label="The review queue could not be loaded"
      >
        {header}
        <p className="ui-card__statement">{message || "The review queue could not be loaded."}</p>
        <ActionRow actions={actions} />
      </article>
    );
  }

  if (state === "empty" || candidates.length === 0) {
    return (
      <article className="ui-card ui-card--queue" aria-label="Nothing to review">
        {header}
        <p className="ui-caption">{message || "Nothing is waiting for review."}</p>
        <ActionRow actions={actions} />
      </article>
    );
  }

  return (
    <article className="ui-card ui-card--queue" aria-label="Review queue">
      {header}
      <p className="ui-caption">
        {target
          ? `Merging folds a candidate's sentence into outcome ${target}.`
          : "A merge needs an accepted outcome to fold into; accept one first."}
      </p>

      <ol className="ui-queue">
        {candidates.map((candidate, index) => {
          const id = str(candidate, "id", "candidate");
          const statement = str(candidate, "statement");
          const quote = str(candidate, "quote");
          const source = str(candidate, "source");
          const decision = str(candidate, "decision");
          const note = str(candidate, "note");
          const confidence = candidate.confidence;
          return (
            <li className="ui-queue__item" key={`${id}-${index}`}>
              <div className="ui-queue__head">
                <span className="ui-card__id">{id}</span>
                {decision ? (
                  <ScorePill tone={DECISION_TONE[decision] ?? "neutral"}>{decision}</ScorePill>
                ) : typeof confidence === "number" ? (
                  <span className="ui-caption">{Math.round(confidence * 100)}% confidence</span>
                ) : null}
              </div>
              <p className="ui-card__statement">{statement}</p>
              <blockquote className="ui-quote">
                <Markdown source={quote} />
              </blockquote>
              {source ? <p className="ui-caption">From {source}</p> : null}
              {note ? <p className="ui-queue__note">{note}</p> : null}
            </li>
          );
        })}
      </ol>

      {interviewId ? <p className="ui-caption">Interview {interviewId}</p> : null}

      <ActionRow actions={actions} />
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* finding-card                                                        */
/* ------------------------------------------------------------------ */

const FINDING_KIND: Record<string, { label: string; tone: Tone }> = {
  key_finding: { label: "Key finding", tone: "warning" },
  risk: { label: "Risk", tone: "critical" },
  opportunity: { label: "Opportunity", tone: "positive" },
};

const IMPACT_BAND: Record<string, { label: string; tone: Tone }> = {
  high: { label: "High impact", tone: "critical" },
  medium: { label: "Medium impact", tone: "warning" },
  low: { label: "Low impact", tone: "info" },
};

/**
 * One finding, as the agent stands behind it.
 *
 * Every number is a prop the agent supplied from real canvas data: the card
 * computes nothing, so it cannot turn an opinion into a measurement. The step
 * is the one thing read back from the canvas — a named step must be a real
 * `Step.name`, and an unknown name is omitted rather than drawn as if the job
 * contained it.
 */
export function FindingCard({ node }: NodeProps) {
  const { canvasState } = useStudio();
  const canvas = canvasState.data;
  const kind = FINDING_KIND[str(node.props, "kind", "key_finding")] ?? FINDING_KIND.key_finding;
  const headline = str(node.props, "headline");
  const impact = IMPACT_BAND[str(node.props, "impact")];
  const detail = str(node.props, "detail");
  const metric = record(node.props.metric);
  const metricLabel = str(metric, "label", "Impact");
  const metricValue = str(metric, "value");
  const metricDelta = str(metric, "delta");
  const stepName = str(node.props, "step");
  const steps = canvas?.steps ?? [];
  const step = stepName ? steps.find((candidate) => candidate.name === stepName) : undefined;
  // `order` counts within a job, so the total has to come from the same job: a
  // canvas with three jobs would otherwise caption every step "of 24".
  const siblings = step?.job_id
    ? steps.filter((candidate) => candidate.job_id === step.job_id)
    : steps;
  const stepPosition =
    step && typeof step.order === "number" && step.order > 0
      ? `Step ${step.order} of ${siblings.length}`
      : "Step";
  const sample = isSimulatedCanvas(canvas);

  return (
    <article
      className="ui-card ui-card--finding"
      aria-label={headline ? `Finding: ${headline}` : "Finding"}
    >
      <header className="ui-card__head">
        <span className="ui-card__id">{kind.label}</span>
        {sample ? (
          <span className="badge badge--amber" title="This is bundled sample data, not yours.">
            Sample
          </span>
        ) : null}
        {impact ? <ScorePill tone={impact.tone}>{impact.label}</ScorePill> : null}
      </header>

      <h4 className="ui-card__title">{headline}</h4>

      {step ? <p className="ui-caption">{`${stepPosition} · ${step.name}`}</p> : null}

      {metricValue ? (
        <StatValue
          label={metricLabel}
          value={metricValue}
          {...(metricDelta ? { delta: metricDelta } : {})}
          tone={impact?.tone ?? "neutral"}
        />
      ) : null}

      {detail ? (
        <div className="ui-text">
          <Markdown source={detail} />
        </div>
      ) : null}

      <ActionRow actions={readActions(node.props)} />
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* batch-scoring                                                       */
/* ------------------------------------------------------------------ */

interface AppliedScore {
  index: number;
  id: string;
  /** The pair the outcome held before this write; `null` is truly unscored. */
  importance: number | null;
  satisfaction: number | null;
}

/**
 * The same pass as `odi score`, driven from the thread.
 *
 * One outcome at a time, with the customer's sentence in view. Every write goes
 * through the shared `score-batch` endpoint — one item per call — so a click
 * and a keypress reach the same store and the same 1–10 bounds. Progress moves
 * only after the server reports a result: a refused write leaves the person on
 * the same outcome with the reason beside it, never silently on the next one.
 */
export function BatchScoring({ node }: NodeProps) {
  const { scoreOutcome } = useStudio();
  const state = str(node.props, "state", "ready");
  const outcomes = recordList(node.props.outcomes);
  const message = str(node.props, "message");

  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [applied, setApplied] = useState<AppliedScore[]>([]);
  const [tally, setTally] = useState({ scored: 0, skipped: 0, undone: 0 });

  const current = outcomes[index];
  const total = outcomes.length;
  const actions = readActions(node.props);

  if (state === "loading") {
    return (
      <article
        className="ui-card ui-card--scoring"
        aria-label="Loading the scoring pass"
        aria-busy="true"
      >
        <p className="ui-caption">Assembling the pass…</p>
      </article>
    );
  }

  if (state === "failed") {
    return (
      <article className="ui-card ui-card--scoring" aria-label="The scoring pass could not be loaded">
        <header className="ui-card__head">
          <span className="ui-card__id">Scoring pass</span>
        </header>
        <p className="ui-card__statement">{message || "The pass could not be loaded."}</p>
        <ActionRow actions={actions} />
      </article>
    );
  }

  if (state === "empty" || total === 0) {
    return (
      <article className="ui-card ui-card--scoring" aria-label="Nothing to score">
        <header className="ui-card__head">
          <span className="ui-card__id">Scoring pass</span>
        </header>
        <p className="ui-card__statement">{message || "Nothing to score: no outcomes match."}</p>
        <ActionRow actions={actions} />
      </article>
    );
  }

  if (index >= total) {
    const parts = [`scored ${tally.scored}`, `skipped ${tally.skipped}`];
    if (tally.undone) {
      parts.push(`undone ${tally.undone}`);
    }
    return (
      <article className="ui-card ui-card--scoring" aria-label="Scoring pass complete">
        <header className="ui-card__head">
          <span className="ui-card__id">Scoring pass</span>
          <span className="ui-caption">Complete</span>
        </header>
        <p className="ui-card__statement">Scoring complete: {parts.join(", ")}.</p>
        <ActionRow actions={actions} />
      </article>
    );
  }

  function recordWrite(importance: number | null, satisfaction: number | null) {
    setApplied((prev) => [...prev, { index, id: str(current, "id"), importance, satisfaction }]);
    setTally((prev) => ({ ...prev, scored: prev.scored + 1 }));
    setIndex((prev) => prev + 1);
  }

  function score(importance: number, satisfaction: number) {
    if (busy) {
      return;
    }
    setBusy(true);
    setNote(null);
    void scoreOutcome({ outcome_id: str(current, "id"), importance, satisfaction })
      .then((result) => {
        if (!result.ok) {
          setNote(result.error ?? "The server refused this score.");
          return;
        }
        recordWrite(
          typeof current.importance === "number" ? current.importance : null,
          typeof current.satisfaction === "number" ? current.satisfaction : null,
        );
      })
      .catch((error: unknown) => {
        setNote((error as Error).message);
      })
      .finally(() => setBusy(false));
  }

  function skip() {
    if (busy) {
      return;
    }
    setTally((prev) => ({ ...prev, skipped: prev.skipped + 1 }));
    setIndex((prev) => prev + 1);
  }

  function undo() {
    if (busy || applied.length === 0) {
      return;
    }
    const last = applied[applied.length - 1];
    setBusy(true);
    setNote(null);
    // Undo replays the previous pair through the same endpoint; a prior
    // null/null restores the outcome to truly unscored rather than to zero.
    void scoreOutcome({
      outcome_id: last.id,
      importance: last.importance,
      satisfaction: last.satisfaction,
    })
      .then((result) => {
        if (!result.ok) {
          setNote(result.error ?? "The server refused to undo this score.");
          return;
        }
        setApplied((prev) => prev.slice(0, -1));
        setTally((prev) => ({
          scored: Math.max(prev.scored - 1, 0),
          skipped: prev.skipped,
          undone: prev.undone + 1,
        }));
        setIndex(last.index);
      })
      .catch((error: unknown) => {
        setNote((error as Error).message);
      })
      .finally(() => setBusy(false));
  }

  return (
    <ScoringStep
      key={`${index}:${str(current, "id")}`}
      outcome={current}
      position={index + 1}
      total={total}
      busy={busy}
      note={note}
      canUndo={applied.length > 0}
      onScore={score}
      onSkip={skip}
      onUndo={undo}
      actions={actions}
    />
  );
}

interface ScoringStepProps {
  outcome: Record<string, unknown>;
  position: number;
  total: number;
  busy: boolean;
  note: string | null;
  canUndo: boolean;
  onScore: (importance: number, satisfaction: number) => void;
  onSkip: () => void;
  onUndo: () => void;
  actions: ReturnType<typeof readActions>;
}

/**
 * One outcome on stage. Keyed by id, so its controls start from this outcome's
 * own scores; an unscored outcome opens at the middle rather than pretending a
 * prior pair exists.
 */
function ScoringStep({
  outcome,
  position,
  total,
  busy,
  note,
  canUndo,
  onScore,
  onSkip,
  onUndo,
  actions,
}: ScoringStepProps) {
  const outcomeId = str(outcome, "id");
  const statement = str(outcome, "statement");
  const quote = str(outcome, "quote");
  const wasScored =
    typeof outcome.importance === "number" && typeof outcome.satisfaction === "number";
  const [importance, setImportance] = useState(() =>
    typeof outcome.importance === "number" ? outcome.importance : 5,
  );
  const [satisfaction, setSatisfaction] = useState(() =>
    typeof outcome.satisfaction === "number" ? outcome.satisfaction : 5,
  );

  return (
    <article className="ui-card ui-card--scoring" aria-label={`Scoring pass ${position} of ${total}`}>
      <header className="ui-card__head">
        <span className="ui-card__id">{outcomeId}</span>
        <span className="ui-caption">
          {position}/{total}
        </span>
      </header>

      <p className="ui-card__statement">{statement}</p>

      <p className="ui-caption">
        {wasScored
          ? `Current · importance ${outcome.importance} · satisfaction ${outcome.satisfaction}`
          : "Current · unscored"}
      </p>

      {quote ? (
        <blockquote className="ui-quote">
          <Markdown source={quote} />
        </blockquote>
      ) : (
        <p className="ui-caption">No customer sentence was captured for this outcome.</p>
      )}

      <label className="ui-scoring__field" htmlFor={`score-importance-${outcomeId}`}>
        Importance · {importance.toFixed(1)}
        <input
          id={`score-importance-${outcomeId}`}
          type="range"
          min={1}
          max={10}
          step={0.1}
          value={importance}
          disabled={busy}
          onChange={(event) => setImportance(Number(event.target.value))}
        />
      </label>

      <label className="ui-scoring__field" htmlFor={`score-satisfaction-${outcomeId}`}>
        Satisfaction · {satisfaction.toFixed(1)}
        <input
          id={`score-satisfaction-${outcomeId}`}
          type="range"
          min={1}
          max={10}
          step={0.1}
          value={satisfaction}
          disabled={busy}
          onChange={(event) => setSatisfaction(Number(event.target.value))}
        />
      </label>

      <p className="ui-caption">
        Opportunity <b>{formatOpportunityScore(opportunityScore(importance, satisfaction))}</b>
      </p>

      {note ? (
        <aside className="ui-callout ui-callout--warning" role="alert">
          <div className="ui-callout__body">{note}</div>
        </aside>
      ) : null}

      <div className="ui-actions">
        <button
          type="button"
          className="ui-action ui-action--primary"
          disabled={busy}
          onClick={() => onScore(importance, satisfaction)}
        >
          {busy ? "Saving…" : "Score"}
        </button>
        <button type="button" className="ui-action ui-action--ghost" disabled={busy} onClick={onSkip}>
          Skip
        </button>
        <button
          type="button"
          className="ui-action ui-action--ghost"
          disabled={busy || !canUndo}
          onClick={onUndo}
        >
          Undo
        </button>
      </div>

      <ActionRow actions={actions} />
    </article>
  );
}
