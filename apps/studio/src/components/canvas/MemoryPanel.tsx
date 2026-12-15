import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import { useStudio } from "../../state/StudioContext";
import { GhostMemory } from "../Skeletons";
import { buildRecords, recordTitle } from "../../lib/records";
import type {
  CanvasData,
  Observation,
  ObservationCategory,
  ObservationStatus,
  ObservationSubjectType,
} from "../../types";

const CATEGORY_LABELS: Record<ObservationCategory, string> = {
  career: "Your role",
  opportunity: "The opportunity",
  business: "The business",
  customer: "Your customer",
  constraint: "A constraint",
  decision: "A decision",
  stakeholder: "A stakeholder",
  evidence: "Evidence",
  preference: "How you work",
  other: "A note",
};

function SourceLine({
  observation,
  lines,
}: {
  observation: Observation;
  lines: Map<string, string>;
}) {
  const said = observation.source_message_id
    ? lines.get(observation.source_message_id)
    : undefined;
  if (!said) {
    return null;
  }
  return <p className="memory-item__source">You said: {said.slice(0, 140)}</p>;
}

const SUBJECT_KIND_LABELS: Record<ObservationSubjectType, string> = {
  job: "job",
  step: "step",
  outcome: "outcome",
  evidence: "evidence",
};

/**
 * What a note is about, in the store's own words: the parent job, the record's
 * id, and its title. A subject that cannot be named is said to be missing
 * rather than reduced to a bare id the person cannot place.
 */
export function subjectLabel(canvas: CanvasData | null, observation: Observation): string {
  const kind = observation.subject_type;
  const id = observation.subject_id;
  if (!kind || !id) {
    return "Not attached";
  }
  const rows = buildRecords(canvas);
  const row = rows.find((candidate) => candidate.kind === kind && candidate.id === id);
  if (!row) {
    return `About a ${SUBJECT_KIND_LABELS[kind]} that is no longer on this canvas · ${id}`;
  }
  const parent = row.parentId
    ? rows.find((candidate) => candidate.kind === "job" && candidate.id === row.parentId)
    : undefined;
  const segments: string[] = [];
  if (parent) {
    segments.push(recordTitle(parent));
  }
  segments.push(id);
  const title = recordTitle(row);
  if (title && title !== "—") {
    segments.push(title);
  }
  return `About ${segments.join(" · ")}`;
}

/** An unconfirmed fact: the sidecar says ``proposed``, the local store ``suggested``. */
function isProposed(status: ObservationStatus): boolean {
  return status === "proposed" || status === "suggested";
}

function byStatus(a: Observation, b: Observation): number {
  if (isProposed(a.status) !== isProposed(b.status)) {
    return isProposed(a.status) ? -1 : 1;
  }
  return a.created_at.localeCompare(b.created_at);
}

/**
 * What the agent believes about the person and the work, in plain sentences.
 *
 * Every line is either confirmed or explicitly a guess, so trust is earned by
 * correction rather than by a settings screen.
 */
export function MemoryPanel() {
  const {
    memory,
    memoryLoading,
    messages,
    addObservation,
    updateObservation,
    deleteObservation,
    clearMemory,
    canvas,
    focusSubject,
    focusedObservationId,
  } = useStudio();
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [addCategory, setAddCategory] = useState<ObservationCategory>("constraint");
  const [addText, setAddText] = useState("");
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const itemRefs = useRef(new Map<string, HTMLLIElement>());

  const items = useMemo(() => [...memory].sort(byStatus), [memory]);
  // A note is easier to judge next to the line it came from, when that line is
  // still on screen.
  const userLines = useMemo(() => {
    const lines = new Map<string, string>();
    for (const message of messages) {
      if (message.role === "user" && message.content.trim()) {
        lines.set(message.id, message.content.trim());
      }
    }
    return lines;
  }, [messages]);
  const proposed = items.filter((item) => isProposed(item.status));
  const confirmed = items.filter((item) => item.status === "confirmed");

  // The search box asked for this note: bring it into view, mark it briefly,
  // and put the keyboard there so the next Tab continues from the record.
  useEffect(() => {
    if (!focusedObservationId) {
      return;
    }
    const element = itemRefs.current.get(focusedObservationId);
    if (!element) {
      return;
    }
    element.scrollIntoView({ block: "center" });
    element.focus({ preventScroll: true });
    setHighlightedId(focusedObservationId);
    const timer = window.setTimeout(() => setHighlightedId(null), 1800);
    return () => window.clearTimeout(timer);
  }, [focusedObservationId, items]);

  function registerItem(id: string, element: HTMLLIElement | null) {
    if (element) {
      itemRefs.current.set(id, element);
    } else {
      itemRefs.current.delete(id);
    }
  }

  async function decide(observation: Observation, status: ObservationStatus) {
    setBusyId(observation.id);
    await updateObservation(observation.id, { status });
    setBusyId(null);
  }

  async function forget(observation: Observation) {
    setBusyId(observation.id);
    await deleteObservation(observation.id);
    setBusyId(null);
  }

  async function saveEdit(observation: Observation) {
    if (!editing || editing.id !== observation.id) {
      return;
    }
    const text = editing.text.trim();
    if (!text) {
      return;
    }
    setBusyId(observation.id);
    await updateObservation(observation.id, { text });
    setBusyId(null);
    setEditing(null);
  }

  async function submitNew(event: FormEvent) {
    event.preventDefault();
    const text = addText.trim();
    if (!text) {
      return;
    }
    await addObservation({ category: addCategory, text, confirmed: true });
    setAddText("");
    setAdding(false);
  }

  function body(observation: Observation) {
    if (editing?.id === observation.id) {
      return (
        <div className="memory-edit">
          <textarea
            className="memory-edit__input"
            aria-label="Edit this note"
            value={editing.text}
            rows={2}
            onChange={(event) => setEditing({ id: observation.id, text: event.target.value })}
          />
          <div className="memory-item__actions">
            <button
              type="button"
              className="button button--ghost memory-item__button"
              disabled={busyId === observation.id || !editing.text.trim()}
              onClick={() => void saveEdit(observation)}
            >
              Save
            </button>
            <button type="button" className="quiet-action" onClick={() => setEditing(null)}>
              Cancel
            </button>
          </div>
        </div>
      );
    }
    return <p className="memory-item__text">{observation.text}</p>;
  }

  function subjectRow(observation: Observation) {
    const kind = observation.subject_type;
    const id = observation.subject_id;
    const attached = Boolean(kind && id);
    const resolvable = attached
      ? buildRecords(canvas).some((row) => row.kind === kind && row.id === id)
      : false;
    const label = subjectLabel(canvas, observation);
    if (resolvable && kind && id) {
      return (
        <button
          type="button"
          className="memory-item__subject memory-item__subject--link"
          onClick={() => focusSubject(kind, id)}
        >
          {label}
        </button>
      );
    }
    return (
      <p className="memory-item__subject" title={attached ? id ?? undefined : undefined}>
        {label}
      </p>
    );
  }

  return (
    <div className="stack memory-panel">
      {memoryLoading && items.length === 0 && <GhostMemory />}

      {!memoryLoading && items.length === 0 && (
        <div className="memory-empty">
          <p className="memory-empty__title">Nothing yet.</p>
          <p>
            As we talk, I'll note what matters about you, the work, and what you've learned. You
            can correct any of it here.
          </p>
        </div>
      )}

      {proposed.length > 0 && (
        <section className="memory-group" aria-label="Not confirmed yet">
          <h3 className="memory-group__title">Did I get this right?</h3>
          <ul className="memory-list">
{proposed.map((observation) => (
              <li
                key={observation.id}
                ref={(element) => registerItem(observation.id, element)}
                tabIndex={-1}
                className={`memory-item memory-item--suggested${
                  highlightedId === observation.id ? " is-focused" : ""
                }`}
              >
                <p className="memory-item__kind">{CATEGORY_LABELS[observation.category]}</p>
                <SourceLine observation={observation} lines={userLines} />
                {subjectRow(observation)}
                {body(observation)}
                <div className="memory-item__actions">
                  <button
                    type="button"
                    className="button button--ghost memory-item__button"
                    disabled={busyId === observation.id}
                    onClick={() => void decide(observation, "confirmed")}
                  >
                    Yes, that's right
                  </button>
                  <button
                    type="button"
                    className="quiet-action quiet-action--danger"
                    disabled={busyId === observation.id}
                    onClick={() => void decide(observation, "dismissed")}
                  >
                    That's not it
                  </button>
                  <button
                    type="button"
                    className="quiet-action"
                    onClick={() => setEditing({ id: observation.id, text: observation.text })}
                  >
                    Edit
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {confirmed.length > 0 && (
        <section className="memory-group" aria-label="Confirmed">
          <h3 className="memory-group__title">What I'm working from</h3>
          <ul className="memory-list">
            {confirmed.map((observation) => (
              <li
                key={observation.id}
                ref={(element) => registerItem(observation.id, element)}
                tabIndex={-1}
                className={`memory-item${highlightedId === observation.id ? " is-focused" : ""}`}
              >
                <div className="memory-item__head">
                  <p className="memory-item__kind">{CATEGORY_LABELS[observation.category]}</p>
                  {subjectRow(observation)}
                  <div className="memory-item__actions">
                    <button
                      type="button"
                      className="quiet-action"
                      onClick={() => setEditing({ id: observation.id, text: observation.text })}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className="quiet-action"
                      aria-label={`Forget ${observation.text}`}
                      disabled={busyId === observation.id}
                      onClick={() => void forget(observation)}
                    >
                      Forget
                    </button>
                  </div>
                </div>
                {body(observation)}
              </li>
            ))}
          </ul>
        </section>
      )}

      {adding ? (
        <form className="memory-add" onSubmit={(event) => void submitNew(event)}>
          <label className="memory-add__field">
            <span>What kind of note?</span>
            <select
              value={addCategory}
              onChange={(event) => setAddCategory(event.target.value as ObservationCategory)}
            >
              {Object.entries(CATEGORY_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="memory-add__field">
            <span>What should I remember?</span>
            <textarea
              value={addText}
              rows={2}
              onChange={(event) => setAddText(event.target.value)}
              placeholder="For example: we can't change pricing this quarter."
            />
          </label>
          <div className="memory-item__actions">
            <button type="submit" className="button button--ghost memory-item__button" disabled={!addText.trim()}>
              Add
            </button>
            <button type="button" className="quiet-action" onClick={() => setAdding(false)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <button type="button" className="quiet-action" onClick={() => setAdding(true)}>
          Add something
        </button>
      )}

      <footer className="memory-foot">
        <p className="memory-foot__note">
          Wrong or missing something? Say so in the conversation and I'll fix it.
        </p>
        {items.length > 0 &&
          (confirmingClear ? (
            <div className="memory-foot__confirm">
              <p>Forget everything, including this thread?</p>
              <div className="memory-foot__actions">
                <button
                  type="button"
                  className="button button--danger"
                  onClick={() => {
                    setConfirmingClear(false);
                    void clearMemory();
                  }}
                >
                  Forget everything
                </button>
                <button
                  type="button"
                  className="button button--ghost"
                  onClick={() => setConfirmingClear(false)}
                >
                  Keep it
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              className="quiet-action quiet-action--danger"
              onClick={() => setConfirmingClear(true)}
            >
              Forget everything
            </button>
          ))}
      </footer>
    </div>
  );
}
