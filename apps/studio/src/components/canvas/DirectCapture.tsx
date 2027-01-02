import { useEffect, useMemo, useRef, useState } from "react";

import { asStudioError } from "../../api/studioApi";
import { newId } from "../../bff/id";
import { formatOpportunityScore, isUnderserved, opportunityScore } from "../../lib/odi";
import { useCanvasState, useCanvasActions } from "../../state/canvas/CanvasContext";
import { useStudio } from "../../state/StudioContext";
import type { Outcome, StudioError } from "../../types";
import { FailurePanel } from "../FailurePanel";

/** Which field the failure belongs to, so the message lands next to it. */
type FailureField = "statement" | "range" | "form";

export function DirectCapture() {
  const { canvas } = useCanvasState();
  const { createJob } = useCanvasActions();
  const { queueCapture, queuedCaptures, failedCaptures, discardQueuedCapture } = useStudio();
  const jobs = canvas?.jobs ?? [];

  const [jobId, setJobId] = useState<string | null>(null);
  const [jobName, setJobName] = useState("");
  const [jobDescription, setJobDescription] = useState("");
  const [creatingJob, setCreatingJob] = useState(false);
  const [statement, setStatement] = useState("");
  const [importance, setImportance] = useState(8.5);
  const [satisfaction, setSatisfaction] = useState(3.5);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ error: StudioError; field: FailureField } | null>(null);
  const [touched, setTouched] = useState(false);
  const focusStatementAfterJob = useRef(false);
  const statementRef = useRef<HTMLInputElement>(null);
  // One idempotency key per unsent capture, created before the first POST and
  // kept across retries/resubmits until the capture succeeds or is edited.
  const captureKeyRef = useRef<string | null>(null);
  // When editing a refused capture, keep the original failed record in the
  // outbox until the replacement is durably saved so a reload never loses it.
  const editingFailedIdRef = useRef<string | null>(null);

  const noJobs = jobs.length === 0;
  const activeJobId = jobId ?? jobs[0]?.id ?? "";

  const blockedNote = !activeJobId
    ? "Add a job first - every outcome is measured for a job."
    : !statement.trim()
      ? "Describe the outcome first."
      : null;

  const calcOpp = useMemo(
    () => opportunityScore(importance, satisfaction),
    [importance, satisfaction],
  );

  async function createNewJob(event: React.FormEvent) {
    event.preventDefault();
    if (!jobName.trim() || creatingJob) {
      return;
    }
    setCreatingJob(true);
    setFailure(null);
    try {
      const id = await createJob({
        name: jobName.trim(),
        description: jobDescription.trim() || undefined,
      });
      if (id) {
        setJobId(id);
        focusStatementAfterJob.current = true;
      }
      setJobName("");
      setJobDescription("");
    } catch (error) {
      setFailure({ error: asStudioError(error), field: "form" });
    } finally {
      setCreatingJob(false);
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!statement.trim() || !activeJobId || busy) {
      return;
    }
    setBusy(true);
    setFailure(null);
    const idempotencyKey = captureKeyRef.current ?? newId();
    captureKeyRef.current = idempotencyKey;
    try {
      // The queue-aware path: it tries the sidecar with the capture's
      // idempotency key and, when the network is the only thing missing, saves
      // the capture on this device under that same key. A real refusal still
      // throws and lands on the field.
      await queueCapture({
        job_id: activeJobId,
        statement: statement.trim(),
        importance,
        satisfaction,
        idempotency_key: idempotencyKey,
      });
      const replacedFailedId = editingFailedIdRef.current;
      editingFailedIdRef.current = null;
      captureKeyRef.current = null;
      setStatement("");
      if (replacedFailedId && discardQueuedCapture) {
        await discardQueuedCapture(replacedFailedId).catch(() => undefined);
      }
    } catch (error) {
      const problem = asStudioError(error);
      // A fielded error lands beside the input it names; an out-of-range score
      // keeps today's behaviour and lands on the score fields; anything else
      // goes to form level.
      const field: FailureField =
        problem.field === "statement"
          ? "statement"
          : problem.field === "importance" || problem.field === "satisfaction"
            ? "range"
            : problem.code === "out_of_range"
              ? "range"
              : "form";
      setFailure({ error: problem, field });
    } finally {
      setBusy(false);
    }
  }

  function restoreFailedCapture(item: Outcome) {
    if (item.job_id) {
      setJobId(item.job_id);
    }
    setStatement(item.statement ?? "");
    if (typeof item.importance === "number") {
      setImportance(item.importance);
      setTouched(true);
    }
    if (typeof item.satisfaction === "number") {
      setSatisfaction(item.satisfaction);
      setTouched(true);
    }
    captureKeyRef.current = null;
    editingFailedIdRef.current = item.id ?? null;
    statementRef.current?.focus();
  }

  useEffect(() => {
    if (!focusStatementAfterJob.current) {
      return;
    }
    statementRef.current?.focus();
    focusStatementAfterJob.current = false;
  }, [jobId]);

  const jobForm = (
    <form onSubmit={createNewJob} className="form">
      <div className="field">
        <label htmlFor="dc-new-job">Job name</label>
        <input
          id="dc-new-job"
          className="input"
          placeholder="Get a service from commit to production"
          value={jobName}
          onChange={(event) => setJobName(event.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="dc-new-job-desc">
          Who is doing it? <span className="field__hint">optional</span>
        </label>
        <input
          id="dc-new-job-desc"
          className="input"
          placeholder="Platform engineers shipping services"
          value={jobDescription}
          onChange={(event) => setJobDescription(event.target.value)}
        />
      </div>
      <button
        type="submit"
        className="button button--ghost"
        disabled={creatingJob || !jobName.trim()}
      >
        {creatingJob ? "Adding…" : "Add job"}
      </button>
      {failure?.field === "form" ? <FailurePanel error={failure.error} /> : null}
    </form>
  );

  return (
    <div className="stack">
      {queuedCaptures > 0 ? (
        <p className="queue-badge" role="status">
          {queuedCaptures === 1
            ? "1 capture waiting to sync."
            : `${queuedCaptures} captures waiting to sync.`}{" "}
          They arrive once when the sidecar is back.
        </p>
      ) : null}
      {failedCaptures.length > 0 ? (
        <div className="queue-badge queue-badge--failed" role="alert">
          <p className="queue-badge__summary">
            {failedCaptures.length === 1
              ? "1 capture was refused by the sidecar and is kept on this device."
              : `${failedCaptures.length} captures were refused by the sidecar and are kept on this device.`}
          </p>
          <ul className="queue-badge__list">
            {failedCaptures.map((item) => (
              <li key={item.id} className="queue-badge__item">
                <span className="queue-badge__statement">
                  {item.statement || "Untitled capture"}
                </span>
                <span className="queue-badge__actions">
                  <button
                    type="button"
                    className="button button--ghost"
                    onClick={() => {
                      void restoreFailedCapture(item);
                    }}
                  >
                    Edit &amp; retry
                  </button>
                  <button
                    type="button"
                    className="button button--ghost"
                    onClick={() => {
                      if (item.id && discardQueuedCapture) {
                        void discardQueuedCapture(item.id);
                      }
                    }}
                  >
                    Discard
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {noJobs ? jobForm : null}
      <form onSubmit={submit} className="form">
        <div className="field">
          <label htmlFor="dc-job">Job</label>
          <select
            id="dc-job"
            className="select"
            aria-describedby="dc-job-hint"
            value={activeJobId}
            disabled={noJobs}
            onChange={(event) => {
              captureKeyRef.current = null;
              setJobId(event.target.value);
            }}
          >
            {jobs.length ? (
              jobs.map((job) => (
                <option key={job.id} value={job.id}>
                  {job.id}: {job.name ?? ""}
                </option>
              ))
            ) : (
              <option value="">No job yet</option>
            )}
          </select>
          <p className="field__hint" id="dc-job-hint">
            The job is what the customer is trying to get done. Every outcome measures how
            well they get it done.
          </p>
        </div>

        <div className="field">
          <label htmlFor="dc-statement">Desired outcome</label>
          <input
            id="dc-statement"
            className="input"
            ref={statementRef}
            placeholder="Minimize the time it takes to…"
            aria-describedby={
              failure?.field === "statement"
                ? "dc-statement-hint dc-statement-error"
                : !activeJobId
                  ? "dc-statement-hint dc-submit-reason"
                  : "dc-statement-hint"
            }
            disabled={noJobs}
            value={statement}
            onChange={(event) => {
              captureKeyRef.current = null;
              setStatement(event.target.value);
            }}
          />
          <p className="field__hint" id="dc-statement-hint">
            What the customer measures success by: a direction, a unit of measure, the object
            it acts on, and the context. For example: “Minimize the time it takes to …”
          </p>
          {failure?.field === "statement" ? (
            <FailurePanel id="dc-statement-error" error={failure.error} />
          ) : null}
        </div>

        <div className="field">
          <label htmlFor="dc-importance">Importance · {importance.toFixed(1)}</label>
          <input
            id="dc-importance"
            type="range"
            min={1}
            max={10}
            step={0.1}
            value={importance}
            aria-describedby="dc-importance-hint"
            disabled={noJobs}
            onChange={(event) => {
              captureKeyRef.current = null;
              setTouched(true);
              setImportance(Number(event.target.value));
            }}
          />
          <p className="field__hint" id="dc-importance-hint">
            How much this outcome matters, from 1 (not at all) to 10 (extremely), in steps of
            0.1.
          </p>
        </div>

        <div className="field">
          <label htmlFor="dc-satisfaction">Current satisfaction · {satisfaction.toFixed(1)}</label>
          <input
            id="dc-satisfaction"
            type="range"
            min={1}
            max={10}
            step={0.1}
            value={satisfaction}
            aria-describedby={
              failure?.field === "range" ? "dc-satisfaction-hint dc-range-error" : "dc-satisfaction-hint"
            }
            disabled={noJobs}
            onChange={(event) => {
              captureKeyRef.current = null;
              setTouched(true);
              setSatisfaction(Number(event.target.value));
            }}
          />
          <p className="field__hint" id="dc-satisfaction-hint">
            How well it is met today, from 1 (not at all) to 10 (completely), in steps of 0.1.
          </p>
          {failure?.field === "range" ? (
            <FailurePanel id="dc-range-error" error={failure.error} />
          ) : null}
        </div>

        {!touched ? (
          <p className="field__hint">Score appears when you set importance and satisfaction.</p>
        ) : (
          <>
            <p className="score-preview" aria-describedby="dc-score-hint">
              Opportunity <b>{formatOpportunityScore(calcOpp)}</b>
              <span>{isUnderserved(calcOpp) ? "underserved" : "appropriately served"}</span>
            </p>
            <p className="field__hint" id="dc-score-hint">
              A preview calculated from the two numbers you set above — not customer evidence,
              and not independently verified.
            </p>
          </>
        )}

        {blockedNote && !busy ? (
          <p className="blocked-reason" id="dc-submit-reason">{blockedNote}</p>
        ) : null}
        <button
          type="submit"
          className="button button--block"
          disabled={busy || !statement.trim() || !activeJobId}
          aria-describedby={blockedNote && !busy ? "dc-submit-reason" : undefined}
        >
          Record outcome
        </button>
      </form>

      {!noJobs ? (
        <details className="disclosure" open={!jobs.length}>
          <summary>Add a job</summary>
          {jobForm}
        </details>
      ) : null}
    </div>
  );
}
