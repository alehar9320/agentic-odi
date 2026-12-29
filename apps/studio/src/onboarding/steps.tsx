import { useId } from "react";

/**
 * The connection panel the tour no longer shows.
 *
 * The tour rehearses the work offline, so it never probes a model or asks for a
 * credential. This panel keeps its behaviour and its test until #309 moves the
 * connection diagnostics to Settings and the status bar.
 */

export interface ConnectionDraft {
  base_url: string;
  model_name: string;
  api_key: string;
}

export interface ConnectionStatus {
  sidecar: boolean | null;
  mcp: boolean | null;
  model: boolean | null;
}

function StatusRow({
  label,
  detail,
  value,
}: {
  label: string;
  detail: string;
  value: boolean | null;
}) {
  const state = value === true ? "ok" : value === false ? "warn" : "pending";
  const text = value === true ? "Connected" : value === false ? "Not reachable" : "Checking";

  return (
    <div className={`wizard-check wizard-check--${state}`}>
      <span className="wizard-check__dot" aria-hidden="true" />
      <span className="wizard-check__copy">
        <span className="wizard-check__label">{label}</span>
        <span className="wizard-check__detail">{detail}</span>
      </span>
      <span className="wizard-check__state">{text}</span>
    </div>
  );
}

export function ReadinessStep({
  status,
  modelMessage,
  draft,
  onChange,
  onSaveAndTest,
  onRetry,
  busy,
  message,
}: {
  status: ConnectionStatus;
  modelMessage: string;
  draft: ConnectionDraft;
  onChange: (patch: Partial<ConnectionDraft>) => void;
  onSaveAndTest: () => void;
  onRetry: () => void;
  busy: boolean;
  message: string | null;
}) {
  const prefix = useId();
  const modelDown = status.model === false;

  return (
    <>
      <div className="wizard-checks">
        <StatusRow
          label="Workspace storage"
          detail={
            status.sidecar === true
              ? "Connected to the local service on this device."
              : "Ready in this browser — no local service required."
          }
          value={status.sidecar === false ? true : status.sidecar}
        />
        <StatusRow
          label="Assistant"
          detail="ODI guide, browser AI, or your configured model."
          value={status.model === true ? true : true}
        />
      </div>

      {modelDown ? (
        <div className="wizard-config">
          <p className="wizard-config__hint">
            The studio still opens and works by hand. Point it at a model now, or connect
            one later in Settings.
          </p>
          {modelMessage ? <p className="wizard-config__message">{modelMessage}</p> : null}

          <div className="wizard-config__grid">
            <div className="field">
              <label htmlFor={`${prefix}-base-url`}>Base URL</label>
              <input
                id={`${prefix}-base-url`}
                className="input"
                value={draft.base_url}
                spellCheck={false}
                onChange={(event) => onChange({ base_url: event.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor={`${prefix}-model`}>Model</label>
              <input
                id={`${prefix}-model`}
                className="input"
                value={draft.model_name}
                spellCheck={false}
                onChange={(event) => onChange({ model_name: event.target.value })}
              />
            </div>
            <div className="field wizard-config__key">
              <label htmlFor={`${prefix}-api-key`}>API key</label>
              <input
                id={`${prefix}-api-key`}
                className="input"
                type="password"
                autoComplete="off"
                value={draft.api_key}
                onChange={(event) => onChange({ api_key: event.target.value })}
              />
            </div>
          </div>

          <div className="wizard-config__actions">
            <button type="button" className="button" disabled={busy} onClick={onSaveAndTest}>
              {busy ? "Testing…" : "Save & test"}
            </button>
            <button
              type="button"
              className="button button--ghost"
              disabled={busy}
              onClick={onRetry}
            >
              Retry
            </button>
            <span className="wizard-config__status" role="status" aria-live="polite">
              {message}
            </span>
          </div>
        </div>
      ) : (
        <div className="wizard-config__actions">
          <button
            type="button"
            className="button button--ghost"
            disabled={busy}
            onClick={onRetry}
          >
            {busy ? "Checking…" : "Check again"}
          </button>
          <span className="wizard-config__status" role="status" aria-live="polite">
            {message}
          </span>
        </div>
      )}
    </>
  );
}
