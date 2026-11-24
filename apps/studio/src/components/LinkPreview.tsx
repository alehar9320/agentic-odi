import { ClusterIcon } from "./icons";
import type { Link } from "../types";

/** Maximum characters of a raw id shown when the link carries no preview title. */
const SHORT_ID_LENGTH = 8;

/**
 * The prose a person reads for each stored relationship. Unknown values fall
 * through to `relationshipProse`, so a relationship added to the core model
 * never renders as raw snake_case in the Studio.
 */
const RELATIONSHIP_LABELS: Record<string, string> = {
  evidence_for: "evidence for",
  outcome_of: "outcome of",
  blocked_by: "blocked by",
  duplicates: "duplicates",
  relates_to: "relates to",
};

function relationshipProse(value: string): string {
  return RELATIONSHIP_LABELS[value] ?? value.replace(/_/g, " ");
}

function shortId(link: Link): string {
  const id = link.target_id ?? "";
  return id.length > SHORT_ID_LENGTH ? `${id.slice(0, SHORT_ID_LENGTH)}…` : id;
}

/** The target's preview title when cached, else its short id, else its type. */
function targetText(link: Link): string {
  const title = link.preview?.title;
  if (typeof title === "string" && title.length > 0) return title;
  return shortId(link) || link.target_type;
}

export interface LinkPreviewProps {
  link: Link;
  className?: string;
}

/**
 * One chip that makes a stored link readable: the relationship, the target it
 * points at, and a `system · id` badge when the target lives outside ODI.
 *
 * It is a pure function of its props — it never fetches, opens a socket, or
 * reads the canvas, because no Studio API returns links yet.
 */
export function LinkPreview({ link, className }: LinkPreviewProps) {
  const externalSystem = link.external_system ?? "";
  const externalId = link.external_id ?? "";
  const hasExternal = externalSystem !== "" && externalId !== "";
  const externalBadge = hasExternal ? `${externalSystem} · ${externalId}` : null;
  const previewUrl = link.preview?.url;

  return (
    <span className={`link-preview${className ? ` ${className}` : ""}`} role="note">
      <span className="link-preview__relationship">
        {relationshipProse(link.relationship_type)}
      </span>
      <span className="link-preview__arrow" aria-hidden="true">
        <ClusterIcon />
      </span>
      <span className="link-preview__type">{link.target_type}</span>
      <span className="link-preview__target">{targetText(link)}</span>
      {externalBadge ? (
        typeof previewUrl === "string" && previewUrl !== "" ? (
          <a
            className="link-preview__external"
            href={previewUrl}
            title={`External: ${externalBadge}`}
            rel="noreferrer"
            target="_blank"
          >
            {externalBadge}
          </a>
        ) : (
          <span className="link-preview__external" title={`External: ${externalBadge}`}>
            {externalBadge}
          </span>
        )
      ) : null}
    </span>
  );
}
