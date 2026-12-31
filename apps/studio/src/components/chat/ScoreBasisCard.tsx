/**
 * The score plan card: the questions a person answers or skips before a scored
 * outcome is written.
 *
 * The sidecar streams an open plan as `score_plan` and refuses a scored write
 * until it resolves. This card is the visible way forward: labelled fields for
 * each question, a reason required to skip, and the expiry shown before the
 * person answers. It posts to `POST /api/score-plans/{id}` and leaves the
 * score itself to the next conversation turn.
 */

import { useEffect, useState } from "react";

import { formatExactTime, formatRelativeTime } from "../../lib/relativeTime";
import { useStudio } from "../../state/StudioContext";
import type { ScorePlan } from "../../types";

function ScorePlanCard({ plan }: { plan: ScorePlan }) {
  const { resolveScorePlan } = useStudio();
  const [answers, setAnswers] = useState(() => plan.questions.map(() => ""));
  const [skipping, setSkipping] = useState(false);
  const [skipReason, setSkipReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [expired, setExpired] = useState(false);
  useEffect(() => {
    if (!plan.expires_at) {
      return;
    }
    const deadline = Date.parse(plan.expires_at);
    if (Number.isNaN(deadline)) {
      return;
    }
    const check = () => setExpired(deadline <= Date.now());
    check();
    const timer = window.setInterval(check, 60_000);
    return () => window.clearInterval(timer);
  }, [plan.expires_at]);
  const resolved = plan.status !== "open";
  const headingId = `score-plan-${plan.id}-heading`;

  async function submitAnswers() {
    const cleaned = answers.map((answer) => answer.trim());
    if (cleaned.length !== plan.questions.length || cleaned.some((answer) => !answer)) {
      setError("Answer every question, or skip with a reason.");
      return;
    }
    setBusy(true);
    setError(null);
    const resolvedPlan = await resolveScorePlan(plan.id, { answers: cleaned });
    setBusy(false);
    if (!resolvedPlan) {
      setError("The score plan could not be resolved. Try again.");
    }
  }

  async function submitSkip() {
    const cleaned = skipReason.trim();
    if (!cleaned) {
      setError("A skip needs a reason: what would you need to believe this instead?");
      return;
    }
    setBusy(true);
    setError(null);
    const resolvedPlan = await resolveScorePlan(plan.id, { skip_reason: cleaned });
    setBusy(false);
    if (!resolvedPlan) {
      setError("The score plan could not be resolved. Try again.");
    }
  }

  return (
    <section className="score-basis" aria-labelledby={headingId}>
      <div className="score-basis__head">
        <h3 id={headingId} className="score-basis__title">
          {plan.statement}
        </h3>
        <span className="score-basis__tag">
          {resolved ? (plan.status === "answered" ? "answered" : "skipped") : "not recorded"}
        </span>
      </div>
      <p className="score-basis__proposal">
        Proposed importance {plan.importance ?? "—"} · proposed satisfaction{" "}
        {plan.satisfaction ?? "—"}
      </p>
      {resolved ? (
        <p className="score-basis__status">
          {plan.status === "answered"
            ? "Answers recorded. Ask the Studio to record the score."
            : `Skipped: ${plan.skip_reason ?? "no reason recorded"}`}
        </p>
      ) : expired ? (
        <p className="score-basis__expiry">
          This plan expired {formatRelativeTime(plan.expires_at)}. Ask the Studio to prepare the
          score again.
        </p>
      ) : plan.expires_at ? (
        <p className="score-basis__expiry">
          Answers accepted until {formatExactTime(plan.expires_at)} (
          {formatRelativeTime(plan.expires_at)})
        </p>
      ) : null}

      {!resolved && !expired ? (
        <form
          className="score-basis__form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (skipping) {
              void submitSkip();
            } else {
              void submitAnswers();
            }
          }}
        >
          {skipping ? (
            <div className="score-basis__question">
              <label htmlFor={`score-plan-${plan.id}-skip`}>Why are you skipping?</label>
              <textarea
                id={`score-plan-${plan.id}-skip`}
                rows={2}
                value={skipReason}
                disabled={busy}
                aria-describedby={`score-plan-${plan.id}-skip-hint`}
                onChange={(event) => setSkipReason(event.target.value)}
              />
              <span id={`score-plan-${plan.id}-skip-hint`} className="score-basis__hint">
                What would you need to believe this instead?
              </span>
            </div>
          ) : (
            <div className="score-basis__questions">
              {plan.questions.map((question, index) => {
                const inputId = `score-plan-${plan.id}-question-${index}`;
                const hintId = `${inputId}-hint`;
                return (
                  <div className="score-basis__question" key={inputId}>
                    <label htmlFor={inputId}>{question}</label>
                    <textarea
                      id={inputId}
                      rows={2}
                      value={answers[index] ?? ""}
                      disabled={busy}
                      aria-describedby={hintId}
                      onChange={(event) =>
                        setAnswers((prev) =>
                          prev.map((answer, at) => (at === index ? event.target.value : answer)),
                        )
                      }
                    />
                    <span id={hintId} className="score-basis__hint">
                      Answer in your own words; required to record the score.
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {error ? (
            <p className="score-basis__error" role="alert">
              {error}
            </p>
          ) : null}

          <div className="score-basis__actions">
            {skipping ? (
              <>
                <button type="submit" className="score-basis__record" disabled={busy}>
                  {busy ? "Saving…" : "Skip"}
                </button>
                <button
                  type="button"
                  className="score-basis__skip"
                  disabled={busy}
                  onClick={() => {
                    setSkipping(false);
                    setError(null);
                  }}
                >
                  Back
                </button>
              </>
            ) : (
              <>
                <button type="submit" className="score-basis__record" disabled={busy}>
                  {busy ? "Saving…" : "Record score"}
                </button>
                <button
                  type="button"
                  className="score-basis__skip"
                  disabled={busy}
                  onClick={() => {
                    setSkipping(true);
                    setError(null);
                  }}
                >
                  Skip
                </button>
              </>
            )}
          </div>
        </form>
      ) : null}
    </section>
  );
}

export function ScoreBasisCard() {
  const { scorePlans } = useStudio();
  const plans = scorePlans ?? [];
  if (plans.length === 0) {
    return null;
  }
  return (
    <div className="score-basis__list">
      {plans.map((plan) => (
        <ScorePlanCard key={plan.id} plan={plan} />
      ))}
    </div>
  );
}
