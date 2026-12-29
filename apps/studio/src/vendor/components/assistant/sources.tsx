// vendored: https://r.assistant-ui.com/sources.json — MIT — retrieved 2026-11-26 — local edits: dropped duckDuckGoFaviconUrl and the unused opt-in favicon image/ref path for local-first domain-initial icons, replaced shadcn Badge and upstream color/variant classes with Studio source-chip classes, dropped lucide-react FileTextIcon dependency, preserved filename/title tooltip support, and removed unused static subcomponent exports
import { memo } from "react";
import type { SourceMessagePartComponent } from "@assistant-ui/react";

import { hostOf, safeHref } from "@/utils/href";

function SourceIcon({ url }: { url: string }) {
  const domain = hostOf(url);
  return (
    <span aria-hidden data-slot="source-icon-fallback" className="source-chip__icon">
      {domain?.charAt(0).toUpperCase() || "?"}
    </span>
  );
}

function SourceTitle({ children }: { children: string }) {
  return (
    <span data-slot="source-title" className="source-chip__title">
      {children}
    </span>
  );
}

const SourcesImpl: SourceMessagePartComponent = (part) => {
  const title = typeof part.title === "string" && part.title ? part.title : undefined;
  if (part.sourceType === "url" && typeof part.url === "string" && part.url) {
    const href = safeHref(part.url);
    const domain = hostOf(part.url);
    const displayTitle = title || domain || part.url;
    const content = (
      <>
        <SourceIcon url={part.url} />
        <SourceTitle>{displayTitle}</SourceTitle>
      </>
    );

    if (href) {
      return (
        <a
          data-slot="source"
          className="source-chip source-chip--link"
          href={href}
          title={part.url}
          target="_blank"
          rel="noopener noreferrer"
        >
          {content}
        </a>
      );
    }

    return (
      <span
        data-slot="source"
        className="source-chip source-chip--blocked"
        title={displayTitle}
      >
        {content}
      </span>
    );
  }

  if (part.sourceType === "document") {
    const filename =
      "filename" in part && typeof part.filename === "string" ? part.filename : undefined;
    const displayTitle = title || filename || "Source";
    return (
      <span data-slot="source" className="source-chip" title={filename ?? displayTitle}>
        <span className="source-chip__label">Source</span>
        <SourceTitle>{displayTitle}</SourceTitle>
      </span>
    );
  }

  return null;
};

const Sources = memo(SourcesImpl);
Sources.displayName = "Sources";

export { Sources };
