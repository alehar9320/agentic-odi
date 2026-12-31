/**
 * A failed tool call, with the error the tool actually returned.
 *
 * The failure is the one moment a person needs the tool's own words, so this
 * renders them whole and selectable instead of a truncated trace. It reuses the
 * transcript's copy control (`CopyableCode`) and the trace's dot, rather than
 * vendoring a second terminal: the block is a composition of pieces the Studio
 * already has, not a new behaviour.
 */

import { CopyableCode } from "../components/chat/Markdown";

export function ToolErrorBlock({
  label,
  message,
  durationMs,
}: {
  label: string;
  message: string;
  durationMs?: number;
}) {
  const seconds =
    durationMs === undefined ? null : Math.max(1, Math.round(durationMs / 1000));

  return (
    <div className="tool-error" role="group" aria-label={`${label} failed`}>
      <p className="tool-error__head">
        <span className="tool-trace__dot" aria-hidden="true" />
        <span className="tool-error__name">{label}</span>
        <span className="tool-error__state">
          Failed{seconds === null ? "" : ` after ${seconds}s`}
        </span>
      </p>
      <CopyableCode code={message} className="tool-error__message">
        {message}
      </CopyableCode>
    </div>
  );
}