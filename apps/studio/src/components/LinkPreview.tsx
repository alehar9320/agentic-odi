import type { ExternalSystem, Link, RelationshipType } from "../types";

/**
 * The prose for each relationship kind. A new value never renders as raw
 * snake_case: the fallback de-snake-cases whatever the server sent, so a
 * future relationship lands as readable words instead of ``some_new_kind``.
 */
export const RELATIONSHIP_LABELS: Record<string, string> = {
  evidence_for: "evidence for",
  outcome_of: "outcome of",
  blocked_by: "blocked by",
  duplicates: "duplicates",
  relates_to: "relates to",
};

/** A short prefix of an id is enough to tell two records apart. */
const ID_PREFIX_LENGTH = 8;

function relationshipLabel(type: RelationshipType): string {
  return RELATIONSHIP_LABELS[type] ?? type.replace(/_/g, " ");
}

function shortId(id: string): string {
  return id.length > ID_PREFIX_LENGTH ? `${id.slice(0, ID_PREFIX_LENGTH)}…` : id;
}

function externalBadge(system: ExternalSystem, externalId: string): string {
  return `${system} · ${externalId}`;
}

/**
 * One chip that makes a stored link readable: "evidence for → outcome · 3f2a…",
 * with a "jira · PROJ-456" badge when the link points at an external system.
 *
 * This is a presentation leaf: it takes a link and returns markup. It does not
 * fetch, it does not read app state, and it adds no dependency. A screen that
 * has link data can render it; until then nothing calls this component.
 */
export function LinkPreview({ link }: { link: Link }) {
  const label = relationshipLabel(link.relationship_type);
  const target = link.preview?.title ?? shortId(link.target_id);
  const external =
    link.external_system && link.external_id
      ? externalBadge(link.external_system, link.external_id)
      : null;

  return (
    <span className="link-preview" role="note">
      <span className="link-preview__relation">
        {label} → {link.target_type}{" "}
        <span className="link-preview__id">{target}</span>
      </span>
      {external ? (
        link.preview?.url ? (
          <a
            className="link-preview__external"
            href={link.preview.url}
            target="_blank"
            rel="noopener noreferrer"
          >
            {external}
          </a>
        ) : (
          <span className="link-preview__external">{external}</span>
        )
      ) : null}
    </span>
  );
}
