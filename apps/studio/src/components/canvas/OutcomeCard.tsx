import { useEffect, useMemo, useRef, useState } from "react";

import { getRemedies, type Remedy } from "../../domain/Remedies";
import { getSessionEvidence, type SessionEvidence } from "../../domain/Verbatims";
import {
  fetchExistingSolution,
  fetchOutcomeAlternatives,
  fetchOutcomeHistory,
  fetchOutcomeInterval,
} from "../../api/studioApi";
import {
  existingSolutionLabel,
  confidenceLadder,
  confidencePill,
  formatAdvances,
  formatBandProvenance,
  formatOpportunityScore,
  formatSample,
  hasScore,
  isUnderserved,
  nAdvisory,
  opportunityPill,
  scoreConfidence,
} from "../../lib/odi";
import { useStudio } from "../../state/StudioContext";
import type { ExistingSolution, Evidence, Outcome, OutcomeAlternative, OutcomeInterval } from "../../types";
import { CheckIcon, CopyIcon } from "../icons";
import { DetailBlock } from "../workspace/DetailBlock";
import { ScorePopover } from "./ScorePopover";

/**
 * The illustrative results behind a finding, labelled where they are used.
 *
 * Both interfaces in `domain/` have no backend yet (#741). A remedy or a
 * session quote that came from a mock must say so on the control the reader is
 * about to press, not in a note underneath it — an unlabelled "2 ways to fix
 * this" gets quoted onward as if it were analysis. The amber badge is the same
 * one the bundled sample rows use.
 */
export function WaysToFix({ remedies }: { remedies: Remedy[] }) {
  const [open, setOpen] = useState(false);
  const illustrative = remedies.some((remedy) => remedy.source !== "real");

  return (
    <section className="card__support">
      <div className="card__support-head">
        <button
          type="button"
          className="quiet-action"
          aria-expanded={open}
          title="Show the changes that would move this finding"
          onClick={() => setOpen((prev) => !prev)}
        >
          {open ? "Hide" : "Ways to fix this"} ({remedies.length})
        </button>
        {illustrative ? (
          <span
            className="badge badge--amber"
            title="No backend computes remedies yet; these are labelled examples."
          >
            Simulated
          </span>
        ) : null}
      </div>

      {open && (
        <>
          <ul className="card__support-list">
            {remedies.map((remedy) => (
              <li key={remedy.id}>
                <p className="card__support-title">
                  {remedy.title}
                  <span className="badge badge--blue">{remedy.effort}</span>
                  {remedy.source !== "real" ? (
                    <span
                      className="badge badge--amber"
                      title="An example, not a computed recommendation."
                    >
                      Simulated
                    </span>
                  ) : null}
                </p>
                <p className="card__support-rationale">{remedy.rationale}</p>
              </li>
            ))}
          </ul>
          {illustrative ? (
            <p className="ui-caption card__support-note">
              Simulated — no backend computes remedies yet
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}

/**
 * The customer words behind a finding.
 *
 * The count is the honest part: it is the canvas's real evidence count when a
 * provenance says what that is, and it is absent — never estimated — when none
 * does. The quotes themselves say "Simulated" until a session layer exists.
 */
export function CustomerWords({ evidence }: { evidence: SessionEvidence }) {
  const [open, setOpen] = useState(false);
  const illustrative = evidence.basis !== "real";
  const count = evidence.count;
  const label =
    count == null
      ? "View customer quotes & session data"
      : `View customer quotes & session data (${count})`;

  return (
    <section className="card__support">
      <div className="card__support-head">
        <button
          type="button"
          className="quiet-action"
          aria-expanded={open}
          title="Show the customer words recorded against this canvas"
          onClick={() => setOpen((prev) => !prev)}
        >
          {open ? "Hide customer quotes" : label}
        </button>
        {illustrative ? (
          <span
            className="badge badge--amber"
            title="The store has no session or verbatim layer yet; these are labelled examples."
          >
            Simulated
          </span>
        ) : null}
      </div>

      {open && (
        <>
          <ul className="card__support-list">
            {evidence.quotes.map((quote, index) => (
              <li key={`${quote.source_name}-${index}`}>
                <p className="card__evidence">“{quote.content}”</p>
                <p className="card__support-source">
                  {quote.source_name} ({quote.source_kind})
                </p>
              </li>
            ))}
          </ul>
          {illustrative ? (
            <p className="ui-caption card__support-note">
              Simulated — no session layer in this store yet
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}

export function OutcomeCard({
  outcome,
  sample = false,
  detail = false,
  startEditing = false,
  onSelect,
}: {
  outcome: Outcome;
  sample?: boolean;
  detail?: boolean;
  /** Opens the score form on mount or when it flips true, so a caller can send
   * the reader straight to the one control that fixes a missing score. */
  startEditing?: boolean;
  /** Selects this outcome, opening its peek drawer. Provided by the Visual
   * Cards view; kept separate from the card's own actions. */
  onSelect?: (id: string) => void;
}) {
  const {
    ask,
    canvasState,
    deleteOutcome,
    fetchOutcomeEvidence,
    pushToast,
    saveThesis,
    settings,
  } = useStudio();
  // Records captured against this outcome, with their way back to the source.
  const linkedEvidence = (canvasState.data?.evidence ?? []).filter(
    (item) => item.outcome_id === outcome.id,
  );
  const [showEvidence, setShowEvidence] = useState(false);
  const [evidence, setEvidence] = useState<Evidence[] | null>(null);
  const [evidenceError, setEvidenceError] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const statement = outcome.statement ?? "Untitled outcome";
  // The copy button keeps its confirmation in place for a beat: a green check
  // that pops in, so the action feels answered before the toast fades. Bind it
  // to the copied statement so a late clipboard resolution or prop update
  // cannot mark a newer statement as copied.
  const [copiedStatement, setCopiedStatement] = useState<string | null>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const statementRef = useRef(statement);
  const copied = copiedStatement !== null && copiedStatement === statement;

  useEffect(() => {
    statementRef.current = statement;
  }, [statement]);

  useEffect(() => {
    return () => {
      if (copiedTimer.current !== null) {
        clearTimeout(copiedTimer.current);
      }
    };
  }, []);
  // The score panel is the one place the arithmetic and its two inputs are seen
  // together, so the card opens it rather than growing a second edit surface.
  const [scorePopoverOpen, setScorePopoverOpen] = useState(startEditing);
  // The badge opens the read-only explanation (#499); Adjust scores opens
  // the editable panel (#500). They never share one open flag.
  const [explainOpen, setExplainOpen] = useState(false);
  const [thesisOpen, setThesisOpen] = useState(false);
  const [rationale, setRationale] = useState("");
  // The reason recorded with the most recent accepted score change. It is
  // snapshot metadata, not an Outcome field, so it is fetched from history and
  // tagged with its outcome so a switch never shows the previous one's note.
  const [noteFor, setNoteFor] = useState<{ id: string; note: string | null } | null>(null);
  // The stored band and its provenance. Fetched only on the detail card, like
  // the note, so the list does not issue one request per row. A failed fetch
  // leaves the line absent rather than showing a fabricated band.
  const [intervalFor, setIntervalFor] = useState<{
    id: string;
    interval: OutcomeInterval | null;
  } | null>(null);
  // The recorded alternatives and the solution state for the detail card
  // (M2-07.2). A `null` read means it has not resolved, which is a distinct
  // state from "asked and found nothing": a failed read leaves the row absent
  // rather than claiming the outcome is un-inventoried.
  const [alternativesFor, setAlternativesFor] = useState<{
    id: string;
    pairs: OutcomeAlternative[];
    state: ExistingSolution;
  } | null>(null);

  const outcomeId = outcome.id ?? "O";
  useEffect(() => {
    const id = outcome.id;
    // Only the detail card reads history: the list renders one card per
    // outcome, and a note there would be one request per row.
    if (!detail || !id || sample) return;
    let cancelled = false;
    void fetchOutcomeHistory(id, settings.mcp_url)
      .then((snapshots) => {
        if (cancelled) return;
        const noted = [...snapshots].reverse().find((snapshot) => snapshot.note);
        setNoteFor({ id, note: noted?.note ?? null });
      })
      .catch(() => {
        // History is supporting context: a failure leaves the line absent
        // rather than blocking the card.
        if (!cancelled) setNoteFor({ id, note: null });
      });
    return () => {
      cancelled = true;
    };
  }, [detail, outcome.id, sample, settings.mcp_url]);

  useEffect(() => {
    const id = outcome.id;
    if (!detail || !id || sample) return;
    let cancelled = false;
    void fetchOutcomeInterval(id, settings.mcp_url)
      .then((interval) => {
        if (!cancelled) setIntervalFor({ id, interval });
      })
      .catch(() => {
        // A failed read leaves the line absent: rendering "no band" would claim
        // the score carries none, which is a different fact from an unread one.
      });
    return () => {
      cancelled = true;
    };
  }, [detail, outcome.id, sample, settings.mcp_url]);

  useEffect(() => {
    const id = outcome.id;
    if (!detail || !id || sample) return;
    let cancelled = false;
    void Promise.all([
      fetchOutcomeAlternatives(id, settings.mcp_url),
      fetchExistingSolution(id, settings.mcp_url),
    ])
      .then(([pairs, state]) => {
        if (!cancelled) setAlternativesFor({ id, pairs, state });
      })
      .catch(() => {
        // A failed read leaves the row absent: rendering "not yet inventoried"
        // would claim we asked and found nothing, which we did not.
      });
    return () => {
      cancelled = true;
    };
  }, [detail, outcome.id, sample, settings.mcp_url]);

  const latestNote =
    detail && !sample && noteFor && noteFor.id === outcome.id ? noteFor.note : null;
  const interval =
    detail && !sample && intervalFor && intervalFor.id === outcome.id
      ? intervalFor.interval
      : null;
  const alternatives =
    detail && !sample && alternativesFor && alternativesFor.id === outcome.id
      ? alternativesFor
      : null;

  const opp = outcome.opportunity_score;
  // The finding this card is about, read through the #741 interfaces rather
  // than inline literals; a real backend fills both without a UI change.
  const findings = useMemo(() => ({ kind: "outcome", id: outcomeId }), [outcomeId]);
  const remedies = useMemo(() => getRemedies(findings), [findings]);
  const provenance = canvasState.data?.provenance ?? null;
  const sessionEvidence = useMemo(
    () => getSessionEvidence(findings, provenance),
    [findings, provenance],
  );
  const scored = hasScore(opp);
  const underserved = scored && isUnderserved(opp);
  const advisory = scored ? nAdvisory(outcome) : null;
  const pill = scored
    ? opportunityPill(opp)
    : { label: "Not scored — no ratings recorded", variant: "blue" };

  // The interview behind the number, and what stands behind it. A score the
  // reader cannot interrogate is the one thing this card must not present as
  // settled, so the level is derived (verified / partly verified / hypothesis)
  // and the indicator itself is the control that reveals the linked quotes.
  const check = outcome.claim_check ?? null;
  const confidence = scoreConfidence(outcome, linkedEvidence);
  const confidenceBadge = confidencePill(confidence);
  const ladder = confidenceLadder(confidence);
  // The ladder animates once when the level rises while the card is mounted;
  // a fresh mount at the same level, and any fall, stay still.
  const [rising, setRising] = useState(false);
  const previousLevel = useRef<{ id: string | null; filled: number }>({
    id: null,
    filled: 0,
  });

  useEffect(() => {
    const previous = previousLevel.current;
    const currentId = outcome.id ?? null;
    if (previous.id !== currentId) {
      previousLevel.current = { id: currentId, filled: ladder.filled };
      setRising(false);
      return;
    }
    if (ladder.filled > previous.filled) {
      setRising(true);
    }
    previousLevel.current = { id: currentId, filled: ladder.filled };
  }, [outcome.id, ladder.filled]);

  useEffect(() => {
    if (!rising) return;
    const timer = window.setTimeout(() => setRising(false), 240);
    return () => window.clearTimeout(timer);
  }, [rising]);
  // Sample rows are already badged as not the reader's work; a backing notice
  // belongs to the numbers they are being asked to trust.
  const showConfidence = scored && !sample;

  const toggleEvidence = () => {
    const next = !showEvidence;
    setShowEvidence(next);
    if (!next || !outcome.id || evidence !== null) {
      return;
    }
    // Read the count from the store on open, never from a stored counter, so
    // it cannot drift from the records it claims to summarise.
    void fetchOutcomeEvidence(outcome.id)
      .then((items) => setEvidence(items))
      .catch(() => setEvidenceError(true));
  };

  return (
    <article
      className={`card${underserved ? " card--hot" : ""}`}
      aria-label={`Outcome ${outcomeId}`}
      title={detail ? undefined : outcome.id}
    >
      <header className="card__head">
        {detail ? (
          <span className="card__id" title={outcomeId}>
            {outcomeId}
          </span>
        ) : null}
        {outcome.id && !sample && scored ? (
          <button
            type="button"
            className={`badge badge--${pill.variant} badge--button`}
            aria-haspopup="dialog"
            aria-expanded={explainOpen}
            aria-controls="score-popover"
            aria-label={`Explain score ${formatOpportunityScore(outcome.opportunity_score)} for ${statement}`}
            onClick={() => setExplainOpen((prev) => !prev)}
          >
            {pill.label}
          </button>
        ) : (
          <span className={`badge badge--${pill.variant}`}>{pill.label}</span>
        )}
        {showConfidence && (
          <button
            type="button"
            className={`badge badge--${confidenceBadge.variant} badge--button confidence-badge__button`}
            aria-expanded={showEvidence}
            aria-label={`Evidence level: ${confidence.label}. ${ladder.filled} of 3 steps.`}
            title={`${confidence.label} — ${confidence.basis}. Show the evidence behind this score.`}
            onClick={toggleEvidence}
            data-rising={rising ? "true" : null}
          >
            <span
              className="confidence-pips"
              aria-hidden="true"
              onAnimationEnd={() => setRising(false)}
            >
              {[0, 1, 2].map((index) => (
                <span
                  key={index}
                  className={
                    "confidence-pip" +
                    (index < ladder.filled ? " is-filled" : "") +
                    (index === ladder.filled - 1 ? " is-current" : "")
                  }
                />
              ))}
            </span>
            {confidence.label}
          </button>
        )}
        {sample ? (
          <span
            className="badge badge--amber"
            title="This is bundled sample data, not yours."
          >
            Sample
          </span>
        ) : null}
        {onSelect && (
          <button
            type="button"
            className="quiet-action"
            aria-label={`Select ${statement}`}
            onClick={() => onSelect(outcomeId)}
          >
            Select
          </button>
        )}
      </header>

      {showConfidence && ladder.nextStep ? (
        <p className="confidence-next" role="status">
          {ladder.nextStep}
        </p>
      ) : null}

      <DetailBlock eyebrow="What's happening">
        <p className="card__statement">{statement}</p>
      </DetailBlock>

      <p className="card__meta">
        Importance <b>{outcome.importance ?? "—"}</b>
        <span aria-hidden="true"> · </span>
        Satisfaction <b>{outcome.satisfaction ?? "—"}</b>
        <span aria-hidden="true"> · </span>
        Opportunity <b>{formatOpportunityScore(opp)}</b>
        {scored ? (
          <>
            <span aria-hidden="true"> · </span>
            Sample: <b>{formatSample(outcome)}</b>
          </>
        ) : null}
      </p>

      {advisory ? (
        <p className="card__meta card__advisory" data-testid="outcome-advisory">
          <span className="landscape-table__advisory">n&lt;{advisory.threshold}</span>{" "}
          <span>{advisory.message}</span>
        </p>
      ) : null}

      <p className="card__advances">{formatAdvances(outcome)}</p>

      {latestNote ? (
        <p className="card__meta" data-testid="outcome-note">
          <span title="The reason recorded with the most recent accepted score change">
            Note <b>{latestNote}</b>
          </span>
        </p>
      ) : null}

      {detail && !sample && intervalFor?.id === outcome.id ? (
        <p className="card__meta" data-testid="outcome-band-provenance">
          <span title="The stored band and the provenance it was recorded with">
            Band <b>{formatBandProvenance(interval)}</b>
          </span>
        </p>
      ) : null}

      {alternatives ? (
        <div className="card__meta" data-testid="outcome-alternatives">
          <span title="What customers use today, and how well it serves them">
            {existingSolutionLabel(alternatives.state)}
          </span>
          {alternatives.pairs.length > 0 ? (
            <ul className="card__alternatives">
              {alternatives.pairs.map(({ alternative, link }) => (
                <li key={alternative.id ?? `${link.outcome_id}-${link.alternative_id}`}>
                  {alternative.name} ({alternative.kind}, adequacy {link.adequacy})
                  {link.usage_n != null ? `, n=${link.usage_n}` : ""}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {detail ? (
        <>
          <WaysToFix remedies={remedies} />
          <CustomerWords evidence={sessionEvidence} />
        </>
      ) : null}

      {showConfidence && (
        <div className={`claim-check claim-check--${confidence.level}`}>
          <p className="claim-check__head">{confidence.basis}</p>
          {check ? (
            <ul className="claim-check__list">
              <li className="claim-check__group">Asked</li>
              {(check.asked ?? []).map((question) => (
                <li key={question} className="claim-check__item">
                  {question}
                </li>
              ))}
              <li className="claim-check__group">Answered</li>
              {(check.answers ?? []).map((answer) => (
                <li key={answer} className="claim-check__item">
                  {answer}
                </li>
              ))}
              <li className="claim-check__group">Skipped</li>
              {(check.skips ?? []).map((skip) => (
                <li key={skip.question} className="claim-check__item">
                  {skip.question}
                  <em>{skip.reason}</em>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )}

      {showEvidence && (
        <div className="card__evidence">
          {evidenceError ? (
            <p>Could not load the evidence behind this outcome.</p>
          ) : evidence === null ? (
            <p>Loading evidence…</p>
          ) : evidence.length === 0 ? (
            <p>No transcript is linked to this outcome yet.</p>
          ) : (
            <>
              <p>
                {evidence.length} source{evidence.length === 1 ? "" : "s"} behind this number
              </p>
              <ul className="card__evidence-list">
                {evidence.map((item) => (
                  <li key={item.id}>
                    <span className="card__evidence-source">
                      {item.source_name ?? item.source_kind ?? "Source"}
                    </span>
                    <blockquote>{item.content ?? ""}</blockquote>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {explainOpen && outcome.id ? (
        <ScorePopover
          outcome={outcome}
          evidenceCount={linkedEvidence.length}
          readOnly
          onClose={() => setExplainOpen(false)}
        />
      ) : null}

      {scorePopoverOpen && outcome.id ? (
        <ScorePopover
          outcome={outcome}
          evidenceCount={linkedEvidence.length}
          onClose={() => setScorePopoverOpen(false)}
        />
      ) : null}

      <div className="card__actions">
        <button
          type="button"
          className="quiet-action"
          aria-label="Copy outcome statement"
          title="Copy the statement"
          data-copied={copied ? "true" : undefined}
          onClick={() => {
            if (!navigator.clipboard) {
              pushToast("error", "Could not copy the statement.");
              return;
            }
            const targetStatement = statement;
            void navigator.clipboard
              .writeText(targetStatement)
              .then(() => {
                pushToast("success", "Copied");
                if (statementRef.current !== targetStatement) {
                  return;
                }
                setCopiedStatement(targetStatement);
                if (copiedTimer.current !== null) {
                  clearTimeout(copiedTimer.current);
                }
                copiedTimer.current = setTimeout(() => {
                  copiedTimer.current = null;
                  setCopiedStatement(null);
                }, 1800);
              })
              .catch(() => pushToast("error", "Could not copy the statement."));
          }}
        >
          {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />} Copy
        </button>
        <button
          type="button"
          className="quiet-action"
          aria-expanded={showEvidence}
          title="Inspect customer interview transcripts and evidence line"
          onClick={toggleEvidence}
        >
          {showEvidence ? "Hide evidence" : "Evidence"}
        </button>
        <button
          type="button"
          className="quiet-action"
          title="Ask the studio what a bet on this outcome would change"
          onClick={() =>
            ask(
              `Simulate the impact of a bet on ${outcomeId}: "${statement}". ` +
                "What has to be true, and what changes if we ship it?",
            )
          }
        >
          Simulate
        </button>
        {outcome.id && (
          <button
            type="button"
            className="quiet-action"
            aria-expanded={scorePopoverOpen}
            onClick={() => setScorePopoverOpen((prev) => !prev)}
          >
            {scorePopoverOpen ? "Stop editing" : "Adjust scores"}
          </button>
        )}
        <button
          type="button"
          className="quiet-action"
          aria-expanded={thesisOpen}
          onClick={() => setThesisOpen((prev) => !prev)}
        >
          Save as thesis
        </button>
        <button
          type="button"
          className="quiet-action"
          title="Consult the studio on strategic solutions for this outcome"
          onClick={() => ask(`How should we solve outcome ${outcomeId}: "${statement}"?`)}
        >
          Ask
        </button>
        {outcome.id && (
          <button
            type="button"
            className="quiet-action quiet-action--danger"
            disabled={!outcome.id}
            onClick={() => {
              if (!confirmDelete) {
                setConfirmDelete(true);
                return;
              }
              setConfirmDelete(false);
              void deleteOutcome(outcomeId);
            }}
          >
            {confirmDelete ? "Confirm remove" : "Remove"}
          </button>
        )}
      </div>

      {thesisOpen && (
        <form
          className="card__edit"
          aria-label={`Save ${outcomeId} as an opportunity thesis`}
          onSubmit={(event) => {
            event.preventDefault();
            saveThesis({
              outcome_id: outcomeId,
              job_id: outcome.job_id,
              statement,
              importance: outcome.importance ?? null,
              satisfaction: outcome.satisfaction ?? null,
              opportunity_score: opp ?? null,
              rationale: rationale.trim(),
            });
            setThesisOpen(false);
            setRationale("");
            pushToast("success", "Opportunity thesis saved");
          }}
        >
          <label className="card__slider" htmlFor={`rationale-${outcomeId}`}>
            Why this bet, and what has to be true?
            <textarea
              id={`rationale-${outcomeId}`}
              value={rationale}
              onChange={(event) => setRationale(event.target.value)}
              rows={3}
            />
          </label>
          <div className="card__edit-actions">
            <button type="submit" className="button button--ghost">
              Save thesis
            </button>
            <button
              type="button"
              className="quiet-action"
              onClick={() => setThesisOpen(false)}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </article>
  );
}
