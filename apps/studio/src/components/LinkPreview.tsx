import { ClusterIcon } from "./icons";

/**
 * A typed edge between two ODI entities, mirrored from the core domain model
 * (`packages/core/src/agentic_odi_core/models.py:Link`). The Studio has no
 * domain module of its own, so the shape lives here in `types.ts` and this
 * component consumes it. It is a pure function of its props: it never fetches,
 * never opens a socket, and never reads the canvas — it is a chip.
 */
export interface LinkPreviewProps {
  sourceLabel: string;
  targetLabel: string;
  relationshipLabel: string;
  /** External system name (e.g. "jira") when the link points outside ODI. */
  externalSystem?: string | null;
  /** Target ID inside that external system (e.g. "PROJ-456"). */
  externalId?: string | null;
  className?: string;
}

/**
 * One chip that makes a stored link readable. It reads "evidence for →
 * outcome · 3f2a…", with a "jira · PROJ-456" badge when the link points at an
 * external system. The truncated id is the target's; there is no source id
 * shown because the source is named in full — a chip has room for one full
 * label and the relationship says what the source is.
 */
export function LinkPreview({
  sourceLabel,
  targetLabel,
  relationshipLabel,
  externalSystem = null,
  externalId = null,
  className,
}: LinkPreviewProps) {
  const hasExternal = externalSystem !== null && externalId !== null;
  const externalBadge = hasExternal
    ? `${externalSystem} · ${externalId}`
    : null;

  return (
    <span className={`link-preview${className ? ` ${className}` : ""}`} role="note">
      <span className="link-preview__edge">
        <span className="link-preview__source">{sourceLabel}</span>
        <span className="link-preview__arrow" aria-hidden="true">
          <ClusterIcon />
        </span>
        <span className="link-preview__relationship">{relationshipLabel}</span>
      </span>
      <span className="link-preview__target">{targetLabel}</span>
      {externalBadge ? (
        <span className="link-preview__external" title={`External: ${externalBadge}`}>
          {externalBadge}
        </span>
      ) : null}
    </span>
  );
}