// vendored: https://r.assistant-ui.com/elements-directive-text.json — MIT — retrieved 2026-11-27 — local edits: kept only DirectiveTextPart with explicit formatter, renderText and isMention props; uses the Studio .aui-directive-chip badge and drops unused icon, factory and default formatter code
import { Fragment, type FC, type ReactNode } from "react";
import type { DirectiveFormatter, DirectiveSegment } from "@assistant-ui/react";
import { Badge } from "@/components/ui/badge";

type MentionSegment = Extract<DirectiveSegment, { kind: "mention" }>;

export function DirectiveTextPart({
  text,
  formatter,
  renderText: RenderedText,
  isMention,
}: {
  text: string;
  formatter: DirectiveFormatter;
  renderText: FC<{ text: string }>;
  isMention: (segment: MentionSegment) => boolean;
}): ReactNode {
  return (
    <>
      {formatter.parse(text).map((segment, index) => {
        if (segment.kind === "text" || !isMention(segment)) {
          const value = segment.kind === "text" ? segment.text : segment.label;
          return (
            <Fragment key={index}>
              <RenderedText text={value} />
            </Fragment>
          );
        }
        return (
          <Badge
            key={index}
            data-slot="directive-text-chip"
            data-directive-type={segment.type}
            data-directive-id={segment.id}
            aria-label={`Mention ${segment.label}`}
            className="aui-directive-chip"
          >
            {segment.label}
          </Badge>
        );
      })}
    </>
  );
}
