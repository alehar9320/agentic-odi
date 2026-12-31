import { useEffect, useMemo, useRef, useState } from "react";

import { addEvidence, asStudioError } from "../../api/studioApi";
import { createDictationAdapter, dictationSupported } from "../../assistant/dictation";
import { useFocusTrap } from "../../lib/useFocusTrap";
import { useCanvasActions, useCanvasState } from "../../state/canvas/CanvasContext";
import { useStudio, writeReceipt } from "../../state/StudioContext";
import type { StudioError } from "../../types";
import { FailurePanel } from "../FailurePanel";
import { CloseIcon, MicIcon } from "../icons";

/**
 * Capture a quote on a phone (#579).
 *
 * Two steps in one surface: say or type the quote, then review it and file it
 * as evidence against an outcome — or unattached. The words come from the
 * browser's own speech recognition where the shell supports it (reusing the
 * composer's `dictation` gate); where it does not, the sheet offers typing
 * instead of a dead microphone. No audio is ever created or stored: the
 * recognition adapter yields text only, so the filed evidence carries the
 * quote and its source, never a recording.
 */

const SOURCE_NAME = "spoken capture";
const ITEM_TYPE = "manual";

type Step = "capture" | "review";

interface ActiveSession {
  stop: () => Promise<void>;
  cancel: () => void;
}

export function CaptureSheet({
  open,
  onClose,
  onFiled,
}: {
  open: boolean;
  onClose: () => void;
  onFiled?: () => void;
}) {
  const { canvas } = useCanvasState();
  const { refreshCanvas } = useCanvasActions();
  const studio = useStudio();
  const mcpUrl = studio.settings?.mcp_url ?? "";
  const speaker = studio.displayName?.trim() ?? "";
  const sessionOnly = (studio.capabilities ?? []).some(
    (capability) => capability.id === "local-data" && capability.status === "unknown",
  );
  const outcomes = useMemo(
    () =>
      (canvas?.outcomes ?? []).filter(
        (outcome): outcome is { id: string; job_id?: string; statement?: string } =>
          Boolean(outcome.id),
      ),
    [canvas],
  );
  const jobIds = useMemo(
    () => new Set((canvas?.jobs ?? []).map((job) => job.id).filter(Boolean)),
    [canvas],
  );

  const supported = useMemo(() => dictationSupported(), []);
  const [step, setStep] = useState<Step>("capture");
  const [transcript, setTranscript] = useState("");
  const [target, setTarget] = useState("");
  const [listening, setListening] = useState(false);
  const [micRefused, setMicRefused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<StudioError | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<ActiveSession | null>(null);
  const unsubscribesRef = useRef<(() => void)[]>([]);

  useFocusTrap(dialogRef, open);

  const hasText = transcript.trim().length > 0;

  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (!open) {
      setListening(false);
    }
  }

  function clearSessionListeners() {
    for (const unsub of unsubscribesRef.current) {
      unsub();
    }
    unsubscribesRef.current = [];
  }

  function cancelActiveSession() {
    clearSessionListeners();
    const session = sessionRef.current;
    sessionRef.current = null;
    if (session) {
      session.cancel();
    }
    setListening(false);
  }

  useEffect(() => {
    if (!open) {
      return;
    }
    return () => {
      for (const unsub of unsubscribesRef.current) {
        unsub();
      }
      unsubscribesRef.current = [];
      const session = sessionRef.current;
      sessionRef.current = null;
      session?.cancel();
    };
  }, [open]);

  function startListening() {
    const adapter = createDictationAdapter();
    if (!adapter) {
      setMicRefused(true);
      setStep("review");
      return;
    }
    setFailure(null);
    setMicRefused(false);
    const session = adapter.listen();
    if (session.status.type === "ended") {
      setListening(false);
      setMicRefused(true);
      setStep("review");
      return;
    }
    clearSessionListeners();
    sessionRef.current = session;
    setListening(true);
    const unsubSpeech = session.onSpeech((result) => {
      setTranscript(result.transcript);
    });
    const unsubEnd = session.onSpeechEnd((result) => {
      clearSessionListeners();
      setTranscript(result.transcript);
      setListening(false);
      sessionRef.current = null;
      setStep("review");
    });
    unsubscribesRef.current = [unsubSpeech, unsubEnd];
  }

  function stopListening() {
    const session = sessionRef.current;
    sessionRef.current = null;
    clearSessionListeners();
    void session?.stop();
    setListening(false);
    if (transcript.trim()) {
      setStep("review");
    }
  }

  function closeAndCleanup() {
    cancelActiveSession();
    onClose();
  }

  function requestClose() {
    if (hasText) {
      setConfirmDiscard(true);
      return;
    }
    closeAndCleanup();
  }

  async function file() {
    const content = transcript.trim();
    if (!content || busy) {
      return;
    }
    setBusy(true);
    setFailure(null);
    const selectedOutcome = target ? outcomes.find((outcome) => outcome.id === target) : undefined;
    const linkedJobId =
      selectedOutcome?.job_id && jobIds.has(selectedOutcome.job_id)
        ? selectedOutcome.job_id
        : undefined;
    try {
      const result = await addEvidence({
        source_name: speaker ? `${SOURCE_NAME} (${speaker})` : SOURCE_NAME,
        source_kind: SOURCE_NAME,
        item_type: ITEM_TYPE,
        name: "Spoken quote",
        content,
        job_id: linkedJobId,
        outcome_id: target || undefined,
        mcp_url: mcpUrl,
      });
      studio.pushToast?.(
        "success",
        writeReceipt(result, "Evidence captured.", sessionOnly),
      );
      await refreshCanvas();
      onFiled?.();
      closeAndCleanup();
    } catch (error) {
      setFailure(asStudioError(error));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return null;
  }

  return (
    <div className="search-overlay">
      <button
        type="button"
        className="search-scrim"
        aria-label="Close capture"
        onClick={requestClose}
      />
      <div
        ref={dialogRef}
        className="capture-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="capture-heading"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            if (confirmDiscard) {
              setConfirmDiscard(false);
              return;
            }
            requestClose();
          }
        }}
      >
        <header className="capture-sheet__head">
          <h2 id="capture-heading">Capture a quote</h2>
          <button
            type="button"
            className="quiet-action"
            aria-label="Close"
            onClick={requestClose}
          >
            <CloseIcon size={16} />
          </button>
        </header>

        {confirmDiscard ? (
          <div className="capture-sheet__confirm" role="alertdialog" aria-label="Discard this quote?">
            <p>Discard this quote?</p>
            <div className="capture-sheet__actions">
              <button
                type="button"
                className="button button--ghost"
                onClick={() => setConfirmDiscard(false)}
              >
                Keep editing
              </button>
              <button type="button" className="button" onClick={closeAndCleanup}>
                Discard
              </button>
            </div>
          </div>
        ) : step === "capture" && supported ? (
          <div className="capture-sheet__record">
            <p className="field__hint">
              Say the quote out loud. No audio is kept — only the words you see here.
            </p>
            <button
              type="button"
              className={`button button--block${listening ? " is-listening" : ""}`}
              onClick={listening ? stopListening : startListening}
            >
              <MicIcon size={18} /> {listening ? "Stop and review" : "Record"}
            </button>
            {hasText ? (
              <p className="capture-sheet__live" aria-live="polite">
                {transcript}
              </p>
            ) : null}
            <button
              type="button"
              className="quiet-action"
              onClick={() => {
                cancelActiveSession();
                setStep("review");
              }}
            >
              Type instead
            </button>
          </div>
        ) : (
          <div className="capture-sheet__review">
            {!supported ? (
              <p className="field__hint">
                Spoken capture isn’t available in this browser — type the quote instead.
              </p>
            ) : micRefused ? (
              <p className="field__hint">
                Microphone isn’t available — type the quote instead.
              </p>
            ) : null}
            <label className="field" htmlFor="capture-transcript">
              <span>Quote</span>
              <textarea
                id="capture-transcript"
                className="input input--area"
                rows={4}
                value={transcript}
                onChange={(event) => setTranscript(event.target.value)}
              />
            </label>
            <label className="field" htmlFor="capture-target">
              <span>Attach to</span>
              <select
                id="capture-target"
                className="select"
                value={target}
                onChange={(event) => setTarget(event.target.value)}
              >
                <option value="">File unattached</option>
                {outcomes.map((outcome) => (
                  <option key={outcome.id} value={outcome.id}>
                    {outcome.statement || outcome.id}
                  </option>
                ))}
              </select>
            </label>
            {failure ? <FailurePanel error={failure} /> : null}
            <button
              type="button"
              className="button button--block"
              disabled={busy || !hasText}
              onClick={file}
            >
              {busy ? "Filing…" : "File quote"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
