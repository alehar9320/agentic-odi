// vendored: https://r.assistant-ui.com/elements-directive-text.json — MIT — retrieved 2026-11-27 — local edits: inlined a DirectiveTextPart component alongside the createDirectiveText factory, adapted chip Tailwind classes to .aui-directive-chip, and added renderText/isMention options so a caller can keep its own markdown around the chips and leave an unknown id as text
import { Fragment, memo, type FC, type ReactNode } from "react";
import { defaultDirectiveFormatter } from "@assistant-ui/react";
import { Badge } from "@/components/ui/badge";

type IconComponent = FC<{ className?: string }>;

export type DirectiveTextSegment =
  | { readonly kind: "text"; readonly text: string }
  | {
      readonly kind: "mention";
      readonly type: string;
      readonly label: string;
      readonly id: string;
    };

export type DirectiveTextFormatter = {
  parse(text: string): readonly DirectiveTextSegment[];
};

export type CreateDirectiveTextOptions = {
  iconMap?: Record<string, IconComponent>;
  fallbackIcon?: IconComponent;
  /** Renders a text segment, so a caller keeps its own markdown and styling. */
  renderText?: FC<{ text: string }>;
  /** Whether a parsed id names something real; an unknown id stays text. */
  isMention?: (segment: { type: string; id: string; label: string }) => boolean;
};

function renderSegments(
  segments: readonly DirectiveTextSegment[],
  options?: CreateDirectiveTextOptions,
): ReactNode {
  const { iconMap, fallbackIcon, renderText: RenderedText, isMention } = options ?? {};

  return (
    <>
      {segments.map((seg, i) => {
        const known = seg.kind === "text" || isMention === undefined || isMention(seg);
        if (seg.kind === "text" || !known) {
          const text = seg.kind === "text" ? seg.text : seg.label;
          return RenderedText ? (
            <Fragment key={i}>
              <RenderedText text={text} />
            </Fragment>
          ) : (
            <span key={i} className="aui-directive-text">
              {text}
            </span>
          );
        }

        const Icon = iconMap?.[seg.type] ?? fallbackIcon;
        return (
          <Badge
            key={i}
            variant="secondary"
            data-slot="directive-text-chip"
            data-directive-type={seg.type}
            data-directive-id={seg.id}
            aria-label={`${seg.type}: ${seg.label}`}
            className="aui-directive-chip"
          >
            {Icon && <Icon />}
            {seg.label}
          </Badge>
        );
      })}
    </>
  );
}

export type DirectiveTextPartProps = {
  text: string;
  formatter?: DirectiveTextFormatter;
  options?: CreateDirectiveTextOptions;
};

/** Parses one string of directive syntax and renders its chips inline. */
export function DirectiveTextPart({
  text,
  formatter = defaultDirectiveFormatter,
  options,
}: DirectiveTextPartProps): ReactNode {
  const segments = formatter.parse(text);

  if (segments.length === 1 && segments[0]!.kind === "text") {
    return <>{text}</>;
  }

  return renderSegments(segments, options);
}

/** Creates a text component that parses directive syntax and renders inline chips. */
export function createDirectiveText(
  formatter: DirectiveTextFormatter,
  options?: CreateDirectiveTextOptions,
): FC<{ text: string }> {
  const Component: FC<{ text: string }> = ({ text }) => (
    <DirectiveTextPart text={text} formatter={formatter} options={options} />
  );
  Component.displayName = "DirectiveText";
  return Component;
}

export const DirectiveText: FC<{ text: string }> = memo(
  createDirectiveText(defaultDirectiveFormatter),
);
