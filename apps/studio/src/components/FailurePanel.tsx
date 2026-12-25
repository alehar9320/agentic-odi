import type { StudioError } from "../types";
import { AlertIcon } from "./icons";

/**
 * A failure shown in place of the thing that failed. It says what went wrong,
 * what would fix it, and — when there is something to retry — a button that
 * asks for it again instead of making the user retype the question.
 */
export function FailurePanel({
  error,
  onRetry,
  retryText,
  onResume,
  onDelete,
  id,
}: {
  error: StudioError;
  onRetry?: (text: string) => void;
  retryText?: string;
  /** Continue the same reply from its last event (#424), keeping its text. */
  onResume?: () => void;
  /** Put the failed thing down (#405). The caller decides what "forget" means. */
  onDelete?: () => void;
  id?: string;
}) {
  return (
    <div className="failure" role="alert" id={id}>
      <span className="failure__icon" aria-hidden="true">
        <AlertIcon size={16} />
      </span>
      <div className="failure__body">
        <p className="failure__message">{error.message}</p>
        {error.detail || error.request_id ? (
          <details className="failure__detail">
            <summary>Details</summary>
            {error.detail ? <pre>{error.detail}</pre> : null}
            {error.request_id ? (
              <p className="failure__request">
                Request id: <code>{error.request_id}</code>
              </p>
            ) : null}
          </details>
        ) : null}
        {error.suggestion ? <p className="failure__suggestion">{error.suggestion}</p> : null}
        {onResume ? (
          <button type="button" className="quiet-action failure__resume" onClick={onResume}>
            Resume
          </button>
        ) : null}
        {onRetry ? (
          <button
            type="button"
            className="quiet-action failure__retry"
            onClick={() => onRetry(retryText ?? "")}
          >
            Retry
          </button>
        ) : null}
        {onDelete ? (
          <button type="button" className="quiet-action failure__delete" onClick={onDelete}>
            Delete
          </button>
        ) : null}
      </div>
    </div>
  );
}
