import { useMemo, useRef, useState } from "react";

import { addEvidence, asStudioError } from "../../api/studioApi";
import { createDictationAdapter, dictationSupported } from "../../assistant/dictation";
import { useCanvasState } from "../../state/canvas/CanvasContext";
import { useStudio } from "../../state/StudioContext";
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
const ITEM_TYPE = "quote";

type Step = "capture" | "review";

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
  const studio = useStudio();
  const mcpUrl = studio.settings?.mcp_url ?? "";
  const outcomes = useMemo(
    () => (canvas?.outcomes ?? []).filter((outcome): outcome is { id: string; statement?: string } =>
      Boolean(outcome.id),
    ),
    [canvas],
  );

  const supported = useMemo(() => dictationSupported(), []);
  const [step, setStep] = useState<Step>("capture");
  const [transcript, setTranscript] = useState("");
  const [target, setTarget] = useState("");
  const [listening, setListening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<StudioError | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const sessionRef = useRef<{ stop: () => Promise<void> } | null>(null);

  const hasText = transcript.trim().length > 0;

  function startListening() {
    const adapter = createDictationAdapter();
    if (!adapter) {
      return;
    }
    setFailure(null);
    const session = adapter.listen();
    sessionRef.current = session;
    setListening(true);
    session.onSpeech((result) => {
      setTranscript(result.transcript);
    });
    session.onSpeechEnd((result) => {
      setTranscript(result.transcript);
      setListening(false);
      sessionRef.current = null;
      setStep("review");
    });
  }

  function stopListening() {
    sessionRef.current?.stop();
    sessionRef.current = null;
    setListening(false);
    if (transcript.trim()) {
      setStep("review");
    }
  }

  function requestClose() {
    if (hasText) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  }

  async function file() {
    const content = transcript.trim();
    if (!content || busy) {
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      await addEvidence({
        source_name: SOURCE_NAME,
        source_kind: SOURCE_NAME,
        item_type: ITEM_TYPE,
        name: "Spoken quote",
        content,
        outcome_id: target || undefined,
        mcp_url: mcpUrl,
      });
      onFiled?.();
      onClose();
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
        className="capture-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="capture-heading"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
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
              <button type="button" className="button" onClick={onClose}>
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
            <button type="button" className="quiet-action" onClick={() => setStep("review")}>
              Type instead
            </button>
          </div>
        ) : (
          <div className="capture-sheet__review">
            {!supported ? (
              <p className="field__hint">
                Spoken capture isn’t available in this browser — type the quote instead.
              </p>
            ) : null}
            <label className="field" htmlFor="capture-transcript">
              <span>Quote</span>
              <textarea
                id="capture-transcript"
                className="input"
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
