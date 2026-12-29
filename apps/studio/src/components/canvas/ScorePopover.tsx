import { useMemo, useState } from "react";

import { SparkIcon } from "../icons";

import { emitOdiReaction, reactionForScoreSave } from "../../lib/odiReactions";
import {
  confidenceClass,
  crossedThreshold,
  explainOpportunityScore,
  formatOpportunityScore,
  importanceForThreshold,
  isUnderserved,
  opportunityScore,
  satisfactionAtThreshold,
  scoreMismatch,
} from "../../lib/odi";
import { useStudio } from "../../state/StudioContext";
import type { Outcome } from "../../types";
import { Dialog } from "@/components/ui/dialog";

const MIN_SCORE = 1;
const MAX_SCORE = 10;

function clampScore(value: number): number {
  return Math.min(Math.max(value, MIN_SCORE), MAX_SCORE);
}

/** A crossing point at the precision the arithmetic carries, trimmed: 7.2
 * stays "7.2" while a true 7.45 is not rounded into a false 7.5. */
function fmtCrossing(value: number): string {
  return String(Math.round(value * 10000) / 10000);
}

/** The one "what moves it" sentence, true in both regimes and at the edges:
 * a served score must not be told it "stays above" the line, and a crossing
 * outside the 1–10 input range must not be named as if it were reachable. */
function movesText(importance: number, satisfaction: number, threshold: number): string {
  if (importance > satisfaction) {
    const crossing = satisfactionAtThreshold(importance);
    if (crossing <= MIN_SCORE) {
      return `+2 per importance point, −1 per satisfaction point. At this importance the score cannot cross ${threshold} for satisfaction between 1 and 10.`;
    }
    if (crossing > MAX_SCORE) {
      return `+2 per importance point, −1 per satisfaction point. At this importance the score stays above ${threshold} across satisfaction 1 to 10.`;
    }
    const score = opportunityScore(importance, satisfaction);
    return score > threshold
      ? `+2 per importance point, −1 per satisfaction point. It stays above ${threshold} until satisfaction reaches ${fmtCrossing(crossing)}.`
      : `+2 per importance point, −1 per satisfaction point. It crosses ${threshold} if satisfaction falls below ${fmtCrossing(crossing)}.`;
  }
  if (satisfaction >= threshold) {
    return `+1 per importance point; satisfaction does not move it while satisfaction stays above importance. Importance alone reaches at most ${threshold} here, so the score cannot cross ${threshold}.`;
  }
  return `+1 per importance point; satisfaction does not move it while satisfaction stays above importance. It crosses ${threshold} when importance rises above ${fmtCrossing(importanceForThreshold(satisfaction))}.`;
}

/** The stored score and the two inputs it was made from — what the record says,
 * kept apart from the live draft so the mismatch notice describes the record and
 * not the person's in-flight edit. */
interface StoredScore {
  importance: number;
  satisfaction: number;
  score: number | null;
}

/**
 * The panel that shows a score, and changes the two facts it is made of.
 *
 * Editing happens where the arithmetic is visible: drag a slider and watch
 * `importance + gap = opportunity` move and cross the underserved line, then
 * save through the same `updateOutcome` the card uses and read back the value
 * the server returned. A stored score that no longer matches its own inputs is
 * reported, never silently repaired.
 */
export function ScorePopover({
  outcome,
  onClose,
  evidenceCount,
  readOnly = false,
}: {
  outcome: Outcome;
  onClose: () => void;
  evidenceCount?: number;
  /** #499: the explain trigger (card badge, table cell) opens a read-only
   * panel — no sliders, no save, no PATCH. Editing stays behind the #500
   * entry points (Adjust scores, Score me). */
  readOnly?: boolean;
}) {
  const { updateOutcome } = useStudio();

  const [stored, setStored] = useState<StoredScore>({
    importance: outcome.importance ?? 5,
    satisfaction: outcome.satisfaction ?? 5,
    score: outcome.opportunity_score ?? null,
  });
  const [importance, setImportance] = useState(stored.importance);
  const [satisfaction, setSatisfaction] = useState(stored.satisfaction);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // Bumped on each landed save so the stored value replays its confirmation
  // pop even when the same score is saved twice in one session.
  const [savedCount, setSavedCount] = useState(0);
  // Flipped once when a save carries the stored score across the underserved
  // line, and held for the rest of this dialog's open time. A save that does
  // not cross never sets it, so the moment is not replayed.
  const [crossed, setCrossed] = useState(false);

  const explanation = useMemo(
    () => explainOpportunityScore(importance, satisfaction),
    [importance, satisfaction],
  );
  // The record's own consistency, evaluated from the record's inputs — so the
  // notice is stable while the person drags, and clears only when a save lands.
  const mismatch = scoreMismatch(stored.score, stored.importance, stored.satisfaction);

  // Read-only display reads the record itself: absent inputs stay absent
  // (never the editor's default 5), and the verdict is the stored score's,
  // so the panel cannot disagree with the badge that opened it.
  const displayImportance = readOnly ? (outcome.importance ?? null) : importance;
  const displaySatisfaction = readOnly ? (outcome.satisfaction ?? null) : satisfaction;
  const displayExplanation = useMemo(
    () => explainOpportunityScore(displayImportance, displaySatisfaction),
    [displayImportance, displaySatisfaction],
  );
  const displayUnderserved = readOnly
    ? isUnderserved(stored.score)
    : displayExplanation.underserved;
  // The crossed verdict and sentence are alive while a crossing has landed and
  // the panel is still showing an underserved score; lowering back below the
  // line falls through to the plain served verdict with no motion.
  const showingCrossed = crossed && displayUnderserved;

  const outcomeId = outcome.id ?? "";
  const changed = importance !== stored.importance || satisfaction !== stored.satisfaction;
  const canSave = Boolean(outcomeId) && changed && !saving;

  async function save() {
    if (readOnly || !outcomeId || saving) {
      return;
    }
    setSaving(true);
    setSaveError(null);
    const previousScore = stored.score;
    try {
      const result = await updateOutcome(outcomeId, { importance, satisfaction });
      if (result === null) {
        // The panel stays open with what was typed; the message is the reason.
        setSaveError("Could not save scores");
        return;
      }
      // Capture the crossing before the store is overwritten: the stored score
      // is the "before", the server's result is the "after".
      if (crossedThreshold(stored.score, result.opportunity_score ?? null)) {
        setCrossed(true);
      }
      setStored({
        importance,
        satisfaction,
        score: result.opportunity_score ?? null,
      });
      const reaction = reactionForScoreSave(previousScore, result.opportunity_score);
      if (reaction) emitOdiReaction(reaction);
      setSavedCount((count) => count + 1);
    } catch (error) {
      setSaveError((error as Error).message || "Could not save scores");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) {
          onClose();
        }
      }}
      title={outcome.statement ?? "Untitled outcome"}
      footer={
        readOnly ? (
          <button type="button" className="quiet-action" onClick={onClose}>
            Close
          </button>
        ) : (
          <>
            <button type="button" className="quiet-action" onClick={onClose} disabled={saving}>
              Cancel
            </button>
            <button type="button" className="button button--ghost" onClick={save} disabled={!canSave}>
              {saving ? "Saving…" : "Save scores"}
            </button>
          </>
        )
      }
    >
      <div className="score-popover" id="score-popover">
        <p className="score-popover__id">{outcomeId}</p>

        {readOnly ? (
          <div className="score-popover__assumptions">
            <p className="score-popover__assumption">
              <span className="score-popover__assumption-label">
                Importance (your estimate) ·{" "}
                {displayImportance != null ? displayImportance.toFixed(1) : "Not recorded"}
              </span>
            </p>
            <p className="score-popover__assumption">
              <span className="score-popover__assumption-label">
                Satisfaction (your estimate) ·{" "}
                {displaySatisfaction != null ? displaySatisfaction.toFixed(1) : "Not recorded"}
              </span>
            </p>
          </div>
        ) : (
          <div className="score-popover__assumptions">
            <div className="score-popover__assumption">
              <span className="score-popover__assumption-label">
                Importance (your estimate) · {importance.toFixed(1)}
              </span>
              <input
                type="range"
                aria-label="Importance slider"
                min={MIN_SCORE}
                max={MAX_SCORE}
                step={0.1}
                value={importance}
                onChange={(event) => setImportance(clampScore(Number(event.target.value)))}
              />
              <input
                type="number"
                aria-label="Importance"
                min={MIN_SCORE}
                max={MAX_SCORE}
                step={0.1}
                value={importance}
                onChange={(event) => setImportance(clampScore(Number(event.target.value)))}
              />
            </div>

            <div className="score-popover__assumption">
              <span className="score-popover__assumption-label">
                Satisfaction (your estimate) · {satisfaction.toFixed(1)}
              </span>
              <input
                type="range"
                aria-label="Satisfaction slider"
                min={MIN_SCORE}
                max={MAX_SCORE}
                step={0.1}
                value={satisfaction}
                onChange={(event) => setSatisfaction(clampScore(Number(event.target.value)))}
              />
              <input
                type="number"
                aria-label="Satisfaction"
                min={MIN_SCORE}
                max={MAX_SCORE}
                step={0.1}
                value={satisfaction}
                onChange={(event) => setSatisfaction(clampScore(Number(event.target.value)))}
              />
            </div>
          </div>
        )}

        <p
          className={`score-popover__formula${displayUnderserved ? " is-underserved" : ""}`}
          data-testid="score-formula"
        >
          {displayImportance != null && displaySatisfaction != null ? (
            <>
              {displayImportance.toFixed(1)} + {(displayExplanation.gap ?? 0).toFixed(1)} ={" "}
              <b>
                {formatOpportunityScore(
                  displayExplanation.score ??
                    opportunityScore(displayImportance, displaySatisfaction),
                )}
              </b>
            </>
          ) : (
            <>
              Stored score <b>{formatOpportunityScore(stored.score)}</b> · Inputs not recorded
            </>
          )}
        </p>
        <p
          className={`score-popover__verdict${displayUnderserved ? " is-underserved" : ""}${showingCrossed ? " is-crossed" : ""}`}
          data-crossed={showingCrossed ? "true" : undefined}
        >
          {displayUnderserved ? <SparkIcon size={12} className="score-popover__spark" /> : null}
          <span>
            {showingCrossed
              ? "Crossed 10 — underserved"
              : displayUnderserved
                ? `Underserved — above ${displayExplanation.threshold}`
                : `Served — ${displayExplanation.threshold} or below`}
          </span>
        </p>
        {showingCrossed && (
          <p role="status" className="score-popover__crossed-sentence">
            This outcome now scores above 10 on the importance and satisfaction you recorded.
          </p>
        )}

        <p className="score-popover__stored">
          Stored score{" "}
          <b key={savedCount} className={savedCount > 0 ? "is-fresh" : undefined}>
            {formatOpportunityScore(stored.score)}
          </b>
        </p>

        {mismatch && (
          <div className="score-popover__mismatch" role="status">
            <p>Stored score differs from its inputs</p>
            {!readOnly && (
              <button type="button" className="quiet-action" onClick={save} disabled={saving}>
                Recompute
              </button>
            )}
          </div>
        )}

        <p className="score-popover__range">
          ODI index {explanation.min_score}–{explanation.max_score}, not a probability.
        </p>
        {displayImportance != null && displaySatisfaction != null && (
          <p className="score-popover__moves">
            What moves it:{" "}
            {movesText(displayImportance, displaySatisfaction, displayExplanation.threshold)}
          </p>
        )}
        {evidenceCount !== undefined ? (
          <p className="score-popover__evidence">
            {evidenceCount > 0
              ? `Evidence behind it: ${evidenceCount} linked evidence record${evidenceCount === 1 ? "" : "s"}.`
              : "No evidence is linked; these are your estimates."}
          </p>
        ) : null}
        <p className="score-popover__provenance">
          Confidence: {confidenceClass(outcome) === "none" ? "Not recorded" : confidenceClass(outcome)}
          {" · "}
          Method: {outcome.score_method ?? "Not recorded"}
        </p>

        {saveError && (
          <p className="score-popover__error" role="alert">
            {saveError}
          </p>
        )}
      </div>
    </Dialog>
  );
}
